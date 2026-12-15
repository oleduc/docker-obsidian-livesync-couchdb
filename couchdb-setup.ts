import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Represents a single CouchDB setting.
 *
 * @property section - The section in the config file (e.g., "chttpd").
 * @property key - The specific config key (e.g., "require_valid_user").
 * @property value - The value to set (e.g., "true").
 */
interface Setting {
  section: string;
  key: string;
  value: string;
}

/**
 * The location of the CouchDB config file to update.
 */
const CONFIG_FILE = path.resolve("/opt/couchdb/etc/local.ini");

/**
 * The upstream TypeScript provisioning source containing the settings
 * used to configure CouchDB at runtime.
 */
const SCRIPT_FILE = path.resolve("./couchdb/provision.ts");

const REQUIRED_SETTINGS = [
  "chttpd/require_valid_user",
  "chttpd_auth/require_valid_user",
  "httpd/WWW-Authenticate",
  "httpd/enable_cors",
  "chttpd/enable_cors",
  "chttpd/max_http_request_size",
  "couchdb/max_document_size",
  "cors/credentials",
  "cors/origins",
];

/**
 * Parses the settings array from the upstream provisioning source.
 *
 * @param scriptContent - The upstream provisioning source.
 * @returns An array of `Setting` objects representing the configuration.
 * @throws If a setting value uses an unsupported expression.
 */
export function parseProvisionScript(scriptContent: string): Setting[] {
  const settings: Setting[] = [];
  const defaultOrigins = scriptContent.match(
    /const DEFAULT_ORIGINS\s*=\s*"([^"]+)"/,
  )?.[1];
  const settingsBody = scriptContent.match(
    /const settings:[^=\n]+=\s*\[([\s\S]*?)\n\s*\];/,
  )?.[1];
  if (settingsBody === undefined) {
    throw new Error("Settings array not found in provisioning source");
  }
  const tuplePattern =
    /\[\s*"[^"]+"\s*,\s*"([\w-]+)\/([\w-]+)"\s*,\s*(?:'((?:\\.|[^'])*)'|JSON\.stringify\(origins\))\s*,?\s*\]/g;

  const seenKeys = new Set<string>();
  for (const match of settingsBody.matchAll(tuplePattern)) {
    const [, section, key, literalBody] = match;
    const fullKey = `${section}/${key}`;
    if (seenKeys.has(fullKey)) {
      throw new Error(`Duplicate provisioning setting: ${fullKey}`);
    }
    seenKeys.add(fullKey);
    let value: string;

    if (literalBody !== undefined) {
      const jsonBody: string = JSON.parse(
        `"${literalBody.replaceAll('"', '\\"')}"`,
      );
      const parsedBody: unknown = JSON.parse(jsonBody);
      if (typeof parsedBody !== "string") {
        throw new Error(`Unsupported value for ${section}/${key}`);
      }
      value = parsedBody;
    } else if (defaultOrigins !== undefined) {
      value = defaultOrigins;
    } else {
      throw new Error("DEFAULT_ORIGINS not found in provisioning source");
    }

    settings.push({ section, key, value });
  }

  if (settingsBody.replace(tuplePattern, "").replace(/[\s,]/g, "")) {
    throw new Error("Unsupported entry in upstream provisioning settings");
  }
  const missingKeys = REQUIRED_SETTINGS.filter((key) => !seenKeys.has(key));
  if (missingKeys.length) {
    throw new Error(`Missing provisioning settings: ${missingKeys.join(", ")}`);
  }

  if (!/action:\s*"enable_single_node"/.test(scriptContent)) {
    throw new Error(
      "Single-node cluster setup not found in provisioning source",
    );
  }
  settings.push({ section: "couchdb", key: "single_node", value: "true" });

  return settings;
}

/**
 * Reads the CouchDB `local.ini` file, then updates or adds new settings
 * based on the parsed list from the provisioning source. It preserves existing
 * structure, handling commented lines and appending new keys at the end
 * of each relevant section (or creating a new section if none is found).
 *
 * @param filePath - The path to the CouchDB `local.ini` file.
 * @param settings - The list of settings to apply.
 * @throws If the `local.ini` file does not exist.
 */
export function updateConfig(filePath: string, settings: Setting[]) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Configuration file not found: ${filePath}`);
  }

  const fileLines = fs.readFileSync(filePath, "utf-8").split("\n");
  const updatedLines: string[] = [];

  // Group all incoming settings by their section for easier processing
  const sectionSettings: Record<string, Setting[]> = {};
  for (const { section, key, value } of settings) {
    if (!sectionSettings[section]) {
      sectionSettings[section] = [];
    }
    sectionSettings[section].push({ section, key, value });
  }

  let currentSection = ""; // Name of the section we're currently parsing
  let sectionLines: string[] = []; // Lines belonging to the current section

  // Iterate over each line in the original file
  for (const line of fileLines) {
    const trimmed = line.trim();

    // Detect a new section (e.g., "[chttpd]")
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      // If we were processing a previous section, finalize it
      if (currentSection) {
        finalizeSection(
          currentSection,
          sectionLines,
          updatedLines,
          sectionSettings[currentSection],
        );
        // Remove these settings from the dictionary once processed
        delete sectionSettings[currentSection];
      }

      // Begin a new section
      currentSection = trimmed.slice(1, -1);
      sectionLines = [];
      updatedLines.push(line);
    } else if (currentSection) {
      // Still within the same section, collect the line for later processing
      sectionLines.push(line);
    } else {
      // Outside any section (e.g., initial comments or blank lines)
      updatedLines.push(line);
    }
  }

  // Finalize the last section if present
  if (currentSection) {
    finalizeSection(
      currentSection,
      sectionLines,
      updatedLines,
      sectionSettings[currentSection],
    );
    delete sectionSettings[currentSection];
  }

  // Add any sections from the script that were not present in the file
  for (const section in sectionSettings) {
    if (sectionSettings[section].length > 0) {
      updatedLines.push(`[${section}]`);
      for (const { key, value } of sectionSettings[section]) {
        updatedLines.push(`${key} = ${value}`);
      }
    }
  }

  // Write back the updated configuration
  fs.writeFileSync(filePath, updatedLines.join("\n"));
}

/**
 * Finalizes a section by scanning through its lines, uncommenting/updating
 * keys that match the desired settings, and appending any remaining keys
 * that weren't found in the file.
 *
 * @param section        - The name of the current section (e.g., "chttpd").
 * @param sectionLines   - The lines (settings or comments) that belong to this section.
 * @param updatedLines   - Accumulator array for the fully updated file.
 * @param settings       - The list of settings to apply in this section, if any.
 */
function finalizeSection(
  section: string,
  sectionLines: string[],
  updatedLines: string[],
  settings?: Setting[],
): void {
  // If there are no settings for this section, just copy lines as they are
  if (!settings || settings.length === 0) {
    updatedLines.push(...sectionLines);
    return;
  }

  // Convert settings into a Map for quick lookups and removals
  const remainingSettings = new Map<string, Setting>(
    settings.map((s) => [s.key, s]),
  );

  // Process each line in the section
  for (const line of sectionLines) {
    const trimmed = line.trim();

    // Matches both commented and uncommented lines like:
    // max_document_size = 4294967296
    // ;max_document_size = 4294967296
    // Capture the key regardless of the value or trailing whitespace.
    const match = trimmed.match(/^;?\s*([\w-]+)\s*=/);

    if (match) {
      const [, key] = match;

      // If this key is one we're supposed to update, do so
      if (remainingSettings.has(key)) {
        const { value: newValue } = remainingSettings.get(key)!;
        updatedLines.push(`${key} = ${newValue}`);
        remainingSettings.delete(key);
        continue;
      }
    }

    // Otherwise, keep the original line
    updatedLines.push(line);
  }

  // For any keys that didn't exist in the file, add them now
  remainingSettings.forEach(({ key, value }) => {
    updatedLines.push(`${key} = ${value}`);
  });
}

// --- SCRIPT EXECUTION ---

if (import.meta.main) {
  try {
    if (!fs.existsSync(SCRIPT_FILE)) {
      throw new Error(`Provisioning source not found: ${SCRIPT_FILE}`);
    }

    console.log("Parsing settings from the provisioning source...");
    const settings = parseProvisionScript(
      fs.readFileSync(SCRIPT_FILE, "utf-8"),
    );
    console.log("Updating CouchDB configuration...");
    updateConfig(CONFIG_FILE, settings);

    console.log("Configuration update complete.");
  } catch (error) {
    console.error(`Error: ${(error as Error).message}`);
    Deno.exit(1);
  }
}
