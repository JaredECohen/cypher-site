#!/usr/bin/env node
/**
 * Submit Cypher GitHub Pages URLs to IndexNow.
 * Node 20+ (native fetch). No third-party dependencies.
 */

import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOST = "jaredecohen.github.io";
const SITE_BASE = "https://jaredecohen.github.io/cypher-site";
const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
const SITEMAP_PATH = join(ROOT, "sitemap.xml");
const KEY_FILE_RE = /^[a-f0-9]{32}\.txt$/;
const WAIT_ATTEMPTS = 18;
const WAIT_DELAY_MS = 10_000;

function usage() {
  return `Usage: node scripts/submit-indexnow.mjs [--dry-run] [--wait-for-key] [url...]

Reads sitemap.xml <loc> URLs unless explicit URLs are passed.
Reads the IndexNow key from INDEXNOW_KEY or the root 32-hex .txt file.`;
}

function parseArgs(argv) {
  const flags = { dryRun: false, waitForKey: false, help: false };
  const urls = [];
  for (const arg of argv) {
    if (arg === "--dry-run") flags.dryRun = true;
    else if (arg === "--wait-for-key") flags.waitForKey = true;
    else if (arg === "--help" || arg === "-h") flags.help = true;
    else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag: ${arg}\n${usage()}`);
    } else {
      urls.push(arg);
    }
  }
  return { flags, urls };
}

function extractSitemapLocs(xml) {
  const locs = [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/gi)].map((m) =>
    m[1].trim(),
  );
  if (locs.length === 0) {
    throw new Error("No <loc> URLs found in sitemap.xml");
  }
  return locs;
}

async function readIndexNowKey() {
  const fromEnv = process.env.INDEXNOW_KEY?.trim();
  if (fromEnv) {
    if (!/^[a-f0-9]{8,128}$/i.test(fromEnv)) {
      throw new Error("INDEXNOW_KEY must be 8-128 hexadecimal characters");
    }
    return fromEnv.toLowerCase();
  }

  const entries = await readdir(ROOT);
  const keyFiles = entries.filter((name) => KEY_FILE_RE.test(name));
  if (keyFiles.length === 0) {
    throw new Error(
      "No IndexNow key found. Set INDEXNOW_KEY or add a 32-hex .txt file at the repo root.",
    );
  }
  if (keyFiles.length > 1) {
    throw new Error(`Multiple IndexNow key files found: ${keyFiles.join(", ")}`);
  }

  const filename = keyFiles[0];
  const key = (await readFile(join(ROOT, filename), "utf8")).trim();
  const expected = filename.slice(0, -4);
  if (key !== expected) {
    throw new Error(
      `Key file ${filename} must contain only the matching key`,
    );
  }
  return key;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForKey(keyLocation, expectedKey) {
  let lastError = "key file not yet available";
  for (let attempt = 1; attempt <= WAIT_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(keyLocation, {
        headers: { Accept: "text/plain" },
        redirect: "follow",
      });
      const body = (await response.text()).trim();
      if (response.status === 200 && body === expectedKey) {
        console.error(
          `Key file ready at ${keyLocation} (attempt ${attempt}/${WAIT_ATTEMPTS})`,
        );
        return;
      }
      lastError = `HTTP ${response.status}, body ${JSON.stringify(body)}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    console.error(
      `Waiting for key file (${attempt}/${WAIT_ATTEMPTS}): ${lastError}`,
    );
    if (attempt < WAIT_ATTEMPTS) await sleep(WAIT_DELAY_MS);
  }
  throw new Error(
    `Timed out waiting for ${keyLocation} to return the IndexNow key: ${lastError}`,
  );
}

async function submit(payload) {
  const response = await fetch(INDEXNOW_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  if (response.status === 200 || response.status === 202) {
    console.error(`IndexNow accepted submission: HTTP ${response.status}`);
    if (text) console.error(text);
    return;
  }
  throw new Error(
    `IndexNow submission failed: HTTP ${response.status}${text ? ` ${text}` : ""}`,
  );
}

async function main() {
  const { flags, urls: cliUrls } = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log(usage());
    return;
  }

  const key = await readIndexNowKey();
  const urlList =
    cliUrls.length > 0
      ? cliUrls
      : extractSitemapLocs(await readFile(SITEMAP_PATH, "utf8"));

  for (const url of urlList) {
    if (!url.startsWith(`${SITE_BASE}/`) && url !== SITE_BASE && url !== `${SITE_BASE}/`) {
      throw new Error(`URL is outside ${SITE_BASE}/: ${url}`);
    }
  }

  const payload = {
    host: HOST,
    key,
    keyLocation: `${SITE_BASE}/${key}.txt`,
    urlList,
  };

  if (flags.dryRun) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  if (flags.waitForKey) {
    await waitForKey(payload.keyLocation, key);
  }

  await submit(payload);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
