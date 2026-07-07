#!/usr/bin/env bun
// corpus/verify.ts
// Verifies in-repo samples against manifest.json hashes.
// If a sample has no recorded SHA256, records it (first-use pinning).
// If a recorded hash mismatches, exits non-zero.
//
// Usage:
//   bun run corpus/verify.ts            # verify + record missing
//   bun run corpus/verify.ts --check    # verify only, never write

import { readFile, writeFile, readdir, stat } from "fs/promises";
import { createHash } from "crypto";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(HERE, "manifest.json");

interface Sample {
  name: string;
  path: string;
  category: string;
  size: number;
  sha256: string;
}

interface Manifest {
  version: number;
  pinned: string;
  description: string;
  samples: Sample[];
  external_corpora: Record<string, unknown>;
}

function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

async function listSampleFiles(): Promise<string[]> {
  const samplesDir = join(HERE, "samples");
  const entries = await readdir(samplesDir, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && !e.name.startsWith("."))
    .map((e) => "samples/" + e.name)
    .sort();
}

async function main(): Promise<number> {
  const checkOnly = process.argv.includes("--check");
  const raw = await readFile(MANIFEST_PATH, "utf8");
  const manifest = JSON.parse(raw) as Manifest;

  const recorded = new Map(manifest.samples.map((s) => [s.path, s]));
  const onDisk = await listSampleFiles();

  let failures = 0;
  let recorded_new = 0;
  const updates: Sample[] = [];

  // Verify every recorded sample exists and matches.
  for (const sample of manifest.samples) {
    const fullPath = join(HERE, sample.path);
    try {
      const data = await readFile(fullPath);
      const actual = sha256(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      if (actual !== sample.sha256) {
        console.error(`MISMATCH ${sample.path}`);
        console.error(`  manifest: ${sample.sha256}`);
        console.error(`  actual:   ${actual}`);
        failures++;
      } else if (data.length !== sample.size) {
        console.error(`SIZE MISMATCH ${sample.path}: manifest=${sample.size} actual=${data.length}`);
        failures++;
      } else {
        console.log(`OK   ${sample.path}  ${sample.size}B  ${sample.category}`);
      }
      updates.push(sample);
    } catch (e) {
      console.error(`MISSING ${sample.path}: ${(e as Error).message}`);
      failures++;
    }
  }

  // Detect on-disk samples not yet in manifest.
  for (const relPath of onDisk) {
    if (recorded.has(relPath)) continue;
    if (checkOnly) {
      console.error(`UNPINNED ${relPath} (run without --check to record)`);
      failures++;
      continue;
    }
    const fullPath = join(HERE, relPath);
    const data = await readFile(fullPath);
    const size = data.length;
    const hash = sha256(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    const name = relPath.replace(/^samples\//, "").replace(/\.[^.]+$/, "");
    const ext = relPath.split(".").pop() || "";
    let category = "unknown";
    if (ext === "txt") category = "text-prose";
    else if (ext === "log") category = "text-log";
    else if (ext === "ts" || ext === "js") category = "code-source";
    else if (ext === "json") category = "code-structured";
    else if (ext === "bin") category = "binary-mixed";
    const sample: Sample = { name, path: relPath, category, size, sha256: hash };
    updates.push(sample);
    recorded_new++;
    console.log(`PINNED ${relPath}  ${size}B  ${category}  ${hash}`);
  }

  // Re-sort and persist if anything changed.
  if (!checkOnly && (recorded_new > 0 || failures === 0)) {
    updates.sort((a, b) => a.path.localeCompare(b.path));
    manifest.samples = updates;
    await writeFile(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + "\n");
  }

  console.log("");
  console.log(`${updates.length} samples, ${recorded_new} newly pinned, ${failures} failures`);
  return failures === 0 ? 0 : 1;
}

const code = await main();
process.exit(code);
