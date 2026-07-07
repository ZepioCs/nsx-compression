# NSX Pinned Benchmark Corpus

This is the canonical benchmark corpus for NSX (Phase 0.6 deliverable). Every
performance claim must be measured against this corpus before it ships.

## Layout

```
corpus/
  manifest.json              # machine-readable pin: paths, sizes, SHA256s
  README.md                  # this file
  verify.ts                  # integrity check: re-hash samples vs manifest
  samples/                   # in-repo, always-available baseline (small)
    prose.txt                # English prose (text-prose)
    server.log               # log file (text-log)
    code.ts                  # TypeScript source (code-source)
    data.json                # structured JSON (code-structured)
    binary.bin               # mixed binary (binary-mixed)
  external/                  # populated on demand, gitignored
    silesia/                 # 12 Silesia files (~212MB total)
    enwik8                   # 100MB Wikipedia XML
    large.log                # generated 500MB log
```

## Quick run

```bash
bun run index.ts bench --corpus
```

Runs all NSX algorithms + ZIP / 7z / zstd CLI (if installed) against every
sample in `samples/`. Fast (seconds). Use this for regression checks.

## Full corpus (large-file validation)

For ratio claims and the Phase 0 exit gate (>=4x throughput on enwik8 +
Silesia + a 500MB log), populate `external/`:

```bash
# Silesia (~212MB): download the 12 files individually from
#   https://sun.aei.polsl.pl/~sdeor/index.php?page=silesia
# and place them in corpus/external/silesia/

# enwik8 (100MB):
curl -o corpus/external/enwik8.zip http://mattmahoney.net/dc/enwik8.zip
cd corpus/external && unzip enwik8.zip && rm enwik8.zip

# 500MB synthetic log:
mkdir -p corpus/external
bun run corpus/generate-log.ts 500 > corpus/external/large.log

# Then run with --corpus-full to include external files:
bun run index.ts bench --corpus-full
```

`external/` is gitignored. After first fetch, run `bun run corpus/verify.ts`
to record SHA256s into `manifest.json`, locking the pin.

## Why a pinned corpus?

Compression ratio and throughput vary wildly by data type. A single-file
benchmark (the old `7z -mx=9` comparison) is a single point on the Pareto
frontier and understates both NSX's strengths and its gaps. The corpus covers:

| Category | Profile | What it tests |
|---|---|---|
| text-prose | natural language, low redundancy at byte level | entropy coder quality (Brotli/PPMd territory) |
| text-log | repetitive timestamps + structured fields | LZ matcher long-range reuse (zstd/LZMA territory) |
| code-source | identifiers, punctuation, keywords | mixed: dictionary + entropy |
| code-structured | JSON, highly repetitive keys | dictionary / solid-mode gains |
| binary-mixed | headers + pseudo-random + zero padding | filter pipeline (BCJ/delta), incompressible handling |
| silesia (ext) | 12 real-world files | standard industry corpus |
| enwik8 (ext) | 100MB Wikipedia XML | text-ratio SOTA reference |
| large_log (ext) | 500MB generated | streaming throughput + large-block behavior |

## Adding samples

1. Drop the file into `samples/` (small) or document the source in `external/`
2. Run `bun run corpus/verify.ts` to compute and record SHA256
3. Commit `manifest.json` and the new sample

Every entry must have a SHA256. No claim ships without beating the baseline
here first.
