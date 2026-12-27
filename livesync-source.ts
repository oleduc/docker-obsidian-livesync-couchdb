/**
 * Shared access to the pinned LiveSync version and its upstream sources.
 * The pin lives in the Dockerfile because `ADD` can only read it from an ARG.
 */

export const REPOSITORY = "vrtmrz/obsidian-livesync";

const dockerfile = new URL("./Dockerfile", import.meta.url);
const PIN_PATTERN = /^ARG LIVESYNC_VERSION=([0-9a-f]{40})$/m;

export async function readPinnedVersion(): Promise<string> {
  const version = (await Deno.readTextFile(dockerfile)).match(PIN_PATTERN)?.[1];
  if (!version) {
    throw new Error(
      "Dockerfile must set ARG LIVESYNC_VERSION to a full Git commit SHA",
    );
  }
  return version;
}

export async function writePinnedVersion(version: string): Promise<void> {
  const content = await Deno.readTextFile(dockerfile);
  await Deno.writeTextFile(
    dockerfile,
    content.replace(PIN_PATTERN, `ARG LIVESYNC_VERSION=${version}`),
  );
}

/** Downloads one upstream file, retrying network, 429 and 5xx errors. */
export async function fetchSource(
  ref: string,
  file: string,
  attempts = 5,
): Promise<string> {
  const url = `https://raw.githubusercontent.com/${REPOSITORY}/${ref}/${file}`;
  for (let attempt = 1;; attempt++) {
    let reason: string;
    let retryable = true;
    try {
      const response = await fetch(url);
      if (response.ok) return await response.text();
      await response.body?.cancel();
      reason = `HTTP ${response.status}`;
      retryable = response.status === 429 || response.status >= 500;
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
    if (!retryable || attempt >= attempts) {
      throw new Error(`Unable to fetch ${file} at ${ref}: ${reason}`);
    }
    const delay = 1000 * 2 ** (attempt - 1);
    console.warn(`Fetching ${file} failed (${reason}); retrying in ${delay}ms`);
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}
