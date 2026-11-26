#!/usr/bin/env -S deno run --allow-env --allow-net --allow-read --allow-write

import { parseProvisionScript } from "./couchdb-setup.ts";

const REPOSITORY = "vrtmrz/obsidian-livesync";
const TRACKED_FILES = [
  "utils/couchdb/provision.ts",
  "utils/couchdb/livesync-commonlib.ts",
  "utils/setup/generate_setup_uri.ts",
  "utils/setup/livesync-commonlib.ts",
  "utils/flyio/deno.jsonc",
  "utils/flyio/deno.lock",
] as const;

const versionFile = new URL("./LIVESYNC_VERSION", import.meta.url);
const pinnedVersion = (await Deno.readTextFile(versionFile)).trim();
if (!/^[0-9a-f]{40}$/.test(pinnedVersion)) {
  throw new Error("LIVESYNC_VERSION must contain a full Git commit SHA");
}

const headers: HeadersInit = {
  Accept: "application/vnd.github+json",
  "User-Agent": "docker-obsidian-livesync-couchdb",
};
const token = Deno.env.get("GITHUB_TOKEN");
if (token) headers.Authorization = `Bearer ${token}`;

const commitResponse = await fetch(
  `https://api.github.com/repos/${REPOSITORY}/commits/main`,
  { headers },
);
if (!commitResponse.ok) {
  throw new Error(
    `Unable to resolve upstream main: HTTP ${commitResponse.status}`,
  );
}
const latestVersion = String((await commitResponse.json()).sha);
if (!/^[0-9a-f]{40}$/.test(latestVersion)) {
  throw new Error("Upstream returned an invalid Git commit SHA");
}

async function fetchSource(ref: string, file: string): Promise<string> {
  const response = await fetch(
    `https://raw.githubusercontent.com/${REPOSITORY}/${ref}/${file}`,
  );
  if (!response.ok) {
    throw new Error(
      `Unable to fetch ${file} at ${ref}: HTTP ${response.status}`,
    );
  }
  return await response.text();
}

const changedFiles: string[] = [];
for (const file of TRACKED_FILES) {
  const [pinned, latest] = await Promise.all([
    fetchSource(pinnedVersion, file),
    fetchSource(latestVersion, file),
  ]);
  if (pinned !== latest) changedFiles.push(file);
}

// A compatible source must still parse before we offer its commit as an update.
const latestProvision = await fetchSource(
  latestVersion,
  "utils/couchdb/provision.ts",
);
parseProvisionScript(latestProvision);

if (changedFiles.length === 0) {
  console.log(
    `LiveSync setup tools are current at ${pinnedVersion.slice(0, 12)}.`,
  );
  Deno.exit(0);
}

console.error("LiveSync setup tools changed upstream:");
for (const file of changedFiles) console.error(`- ${file}`);
console.error(`Pinned commit: ${pinnedVersion}`);
console.error(`Latest commit: ${latestVersion}`);

if (Deno.args.includes("--update")) {
  await Deno.writeTextFile(versionFile, `${latestVersion}\n`);
  console.log(`Updated LIVESYNC_VERSION to ${latestVersion}.`);
  Deno.exit(0);
}

console.error(
  "Run `deno task update:upstream`, then rebuild and test the image.",
);
Deno.exit(1);
