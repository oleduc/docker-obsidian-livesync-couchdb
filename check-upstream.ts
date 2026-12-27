#!/usr/bin/env -S deno run --allow-env --allow-net --allow-read --allow-write

import { parseProvisionScript } from "./couchdb-setup.ts";
import {
  fetchSource,
  readPinnedVersion,
  REPOSITORY,
  writePinnedVersion,
} from "./livesync-source.ts";

const TRACKED_FILES = [
  "utils/couchdb/provision.ts",
  "utils/couchdb/livesync-commonlib.ts",
  "utils/setup/generate_setup_uri.ts",
  "utils/setup/livesync-commonlib.ts",
  "utils/flyio/deno.jsonc",
  "utils/flyio/deno.lock",
] as const;

const pinnedVersion = await readPinnedVersion();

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

const changedFiles: string[] = [];
for (const file of TRACKED_FILES) {
  const [pinned, latest] = await Promise.all([
    fetchSource(pinnedVersion, file),
    fetchSource(latestVersion, file),
  ]);
  if (pinned !== latest) changedFiles.push(file);
  if (file === "utils/couchdb/provision.ts") parseProvisionScript(latest);
}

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
  await writePinnedVersion(latestVersion);
  console.log(`Updated LIVESYNC_VERSION to ${latestVersion}.`);
  Deno.exit(0);
}

console.error(
  "Run `deno task update:upstream`, then rebuild and test the image.",
);
Deno.exit(1);
