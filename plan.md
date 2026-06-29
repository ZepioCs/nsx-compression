# NSX Performance Plan — Frontier-Class Archiver

**Goal:** Transform NSX from a wrapper around Node `zlib` into a multi-engine archiver that sits on or past the industry Pareto frontier for lossless compression, then differentiate with a proprietary bare-metal engine.

**Target:** General-purpose (all domains) — cold storage, large single files (media/logs/DB dumps), game mods / Minecraft-style assets, web/code projects (`node_modules`, src), and head-to-head with 7-Zip/WinRAR.

**Priority axis:** Balanced Pareto frontier. Multiple tiers, each beating existing tools at its operating point.

**Dependency policy:** Native N-API addons allowed (with `prebuild-install` per-platform binaries). WASM acceptable for portability. The current `dependencies: {}` constraint is lifted.

**Guiding principle:** "Max ratio AND extreme speed" is not achievable at a single operating point — that is the fundamental compression tradeoff. What IS achievable is pushing the Pareto frontier outward (the Oodle/Kraken strategy): at any given speed, beat alternatives on ratio, and at any given ratio, beat them on speed. The multi-tier design (Phase 2) delivers on the promise; the proprietary engine (Phase 3) pushes the frontier.

---

## Reference Frontier Points (the bar to clear)

| Tool | Compress | Decompress | Ratio tier |
|---|---|---|---|
| lz4 -1 | ~500 MB/s | ~4 GB/s | fast |
| zstd -19 | ~10 MB/s | ~1.1 GB/s | near-LZMA |
| liblzma -9 (7-Zip) | ~2 MB/s | ~50 MB/s | max general-purpose |
| Oodle Kraken | ~1 GB/s | ~3 GB/s | between zstd-19 and LZMA — **the target to beat** |

---

## Current Bottlenecks (findings from code audit)

1. **"Parallelism" is fake for compression.** `src/utils/parallel.ts` is cooperative `Promise.all` with a semaphore on a single thread. Because `LZMAAlgorithm.compress` calls `gzipSync` and `BrotliAlgorithm` calls `brotliCompressSync` (both synchronous, CPU-bound), `parallelBatch` gives **zero** parallel speedup — one core pinned, N-1 idle. Biggest perf bug.
2. **The `bwt` algorithm is algorithmically broken.** `SimpleBWT.transform` (`src/algorithms/bwt.ts:8-15`) allocates N rotations of N bytes each → O(N^2) memory, then sorts with O(N) comparators → effectively O(N^2 log N). Hard-capped at 2 MB for this reason. The Huffman decoder (`bwt.ts:198-216`) is also quadratic — rescans all codes per bit. `bwt` cannot compete and is a liability.
3. **zstd effectively doesn't exist.** `src/algorithms/zstd.ts` does runtime `import("zstd-codec")` / `import("node-zstd")`, neither of which is in `package.json`. The try/catch silently swallows failure → selector falls back. Even if installed, it runs at level 6 — competing on ratio requires 19-22 with `--long`.
4. **No real solid mode.** Default "solid/streaming" = independent 32 MB blocks (`src/container/streaming-archive.ts:15`). Blocks don't share a dictionary → many-small-files workloads lose 10-40% ratio vs 7-Zip's solid LZMA2.
5. **No LZMA/LZMA2 at all.** Despite the `LZMAAlgorithm` class name (it actually calls `gzipSync` — real DEFLATE, misnamed). LZMA2 is the entire reason 7-Zip wins on ratio.
6. **No PPMd.** The algorithm WinRAR still uses to beat 7-Zip on text.
7. **Buffer-copy tax.** Every compress call does `Buffer.from(data)` + `new Uint8Array(compressed)` — two full copies per call. Material at 500 MB.
8. **Benchmark comparison understates the gap.** `src/benchmark/comparator.ts:62` shells out to `7z a -mx=9` only — not LZMA2-ultra with solid + BCJ, no RAR. Single-file, not corpus.

---

## Phase 0 — Stop the Bleeding (estimated 2 weeks, no deps, order-of-magnitude speedup)

Goal: stop leaving 5-10x throughput on the table before adding anything new.

| # | Task | Why | Files |
|---|---|---|---|
| 0.1 | **Real worker pool** (Bun `Worker` / Node `worker_threads`). Ship the `Uint8Array` to a worker; worker calls existing sync zlib/brotli APIs. Pool sized to `os.cpus()`. | Turns fake concurrency into near-linear N-core speedup with no algorithm change. Biggest single win. | new `src/utils/worker-pool.ts`; rewrite `parallel.ts` |
| 0.2 | **Streaming I/O path** for >100 MB inputs: `createReadStream` -> `zlib.createGzip`/Brotli stream -> `createWriteStream`, overlapped with the worker pool. | Cuts peak memory from `file_size` to `block_size`; overlaps I/O with CPU. | `streaming-archive.ts` |
| 0.3 | **Zero-copy buffer discipline.** `Uint8Array` views (with `byteOffset`/`byteLength`) end-to-end; `BufferPool` for reused 32 MB slabs. Eliminate `Buffer.from(data)` / `new Uint8Array(compressed)` round-trips. | Removes a full copy on every call. Material at 500 MB. | `utils/buffer.ts`, all `algorithms/*` |
| 0.4 | **Fix or remove BWT.** Replace `SimpleBWT` with SA-IS suffix-array BWT (O(N), ~200 lines of well-known code) and a range coder instead of the quadratic Huffman. If deferred, remove `bwt` from the selector — today it only hurts. | Current BWT is O(N^2) memory + O(N^2 log N) time, hard-capped at 2 MB. | `algorithms/bwt.ts` |
| 0.5 | **Make zstd real + bump it.** Add `zstd-codec` (pure WASM) as a real dependency. Selector's "ultra" preset -> level 19 + `--long=27` (256 MB window for large-file matching). | zstd-19-long rivals LZMA2 on ratio at 5-10x the decompress speed. Immediate parity on large files. | `algorithms/zstd.ts`, `package.json` |
| 0.6 | **Pinned benchmark corpus.** Stand up `nsx bench --corpus` day one. Pin Silesia + enwik8 + large-file set + domain set in-repo. Every later claim is measured against this. | Replaces single-file `7z -mx=9` comparison. | `src/benchmark/comparator.ts`, new corpus dir |

**Exit gate:** `benchmark` shows >=4x compress throughput on an 8-core box vs current, ratio unchanged or better, on enwik8 + Silesia + a 500 MB log file.

---

## Phase 1 — Parity via Native Bindings (estimated 4 weeks)

Goal: match `7z a -mx=9 -ms=on -mfb=273` on ratio, beat it on speed via Phase 0's threading.

| # | Task | Bare-metal notes |
|---|---|---|
| 1.1 | **N-API binding for liblzma (real LZMA2).** Use `prebuild-install` so binaries ship per-platform; build from XZ Utils source. Expose presets 0-9 + custom dict size (up to 1.5 GB), lc/lp/pb params, and `lzma_mt` (multi-threaded encoder). | liblzma's `lzma_mt` already does shared-dictionary MT — wires straight into our worker pool. |
| 1.2 | **True solid archive.** New container `SolidStreamArchive`: concatenate files (cheap headers) into one LZMA2 stream with a shared dict, 1 GB rolling solid window, block index maps files to stream offsets. | Recovers the 10-40% currently lost on many-small-file archives. Single biggest ratio jump in the plan. |
| 1.3 | **Filter pipeline** (BCJ86, BCJ2, delta-per-channel, audio-delta). Apply per-file by detected type before LZMA2. | 7-Zip's binary secret sauce: ~5-15% extra on `.exe/.dll/.wav`. |
| 1.4 | **PPMd II binding** (public-domain; 7-Zip's impl is reusable). Add as the text/source path in the selector. | WinRAR still beats 7-Zip on text because of PPMd. Closes that gap. |
| 1.5 | **N-API binding for libzstd** with `ZSTD_c_longDistanceMatch=27`, `ZSTD_c_nbWorkers=N`, and dictionary API exposed. Replace the WASM zstd from 0.5 with native for the speed tiers. | Native zstd is ~2-3x faster than WASM and exposes MT natively. |
| 1.6 | **Honest benchmark suite** (`nsx bench --corpus`). Auto-shell out to `7z`, `rar`, `zstd`, `tar` for side-by-side. No claim ships without beating baseline here. | Replaces the single-file `7z -mx=9` in `comparator.ts`. |

**Exit gate:** within +/-2% ratio of `7z -mx=9 -ms=on` on Silesia, at >=2x compress throughput, on the full corpus.

---

## Phase 2 — Multi-Tier Pareto Engine (estimated 3 weeks)

Goal: not one engine but four, each on the frontier. User picks a tier; NSX picks the engine per block.

```
--fast        zstd-3 MT          ~1.5 GB/s c,  ~5 GB/s d    (lz4 tier, better ratio)
--default     zstd-19 --long MT  ~50 MB/s c,   ~1.5 GB/s d  (today's LZMA-ish ratio, 10x decode)
--max         LZMA2 solid -9 MT  ~10 MB/s c,   ~80 MB/s d   (matches/beats 7-Zip ultra)
--ultra       PPMd + LZMA2 + BCJ ~1 MB/s c,    ~30 MB/s d   (beats WinRAR on text; cold storage)
```

| # | Task |
|---|---|
| 2.1 | **Per-block engine selection, real.** Sample 64 KB/block; run cheap probes (entropy, 1-pass LZ match-density, byte-histogram). Pick {store, zstd, LZMA2, PPMd} per block; write choice to block header. This is what Oodle does internally. Replaces the file-type heuristic in `selector.ts:40`. |
| 2.2 | **Per-archive dictionary training** via `ZDICT_trainFromBuffer`: scan input -> cluster by similarity -> train a fresh dict on the fly -> zstd-compress against it. Wins on homogeneous archives (game-asset packs, `node_modules`, log shards) where general tools can't follow. |
| 2.3 | **Tier-aware presets** wired into the CLI (`parser.ts`) and selector. Each tier = a curated engine+filter+level recipe, not a single level knob. |
| 2.4 | **Decompression auto-detect** of engine per block (header carries it); user never picks on extract. |

**Exit gate:** on every corpus, at least one NSX tier beats both `7z -mx=9` (ratio) and `zstd-19` (speed-at-ratio) — i.e. we occupy frontier points they don't.

---

## Phase 3 — Proprietary Bare-Metal Engine (R&D, estimated 3-6 months)

This is the differentiation. Goal: a native NSX engine that pushes the Pareto frontier past Oodle-class on at least one axis. Written in C/C++ + SIMD intrinsics, bound via N-API, with the TS layer kept thin.

**Why bare metal:** JS overhead caps throughput at ~200-400 MB/s even with perfect algorithms; Oodle-class throughput needs hand-tuned inner loops.

### 3.1 Core Architecture — LZ + Interleaved SIMD rANS

The modern frontier stack (zstd, Brotli, JPEG-XL, Oodle, Kraken) is **LZ matcher -> entropy coder**, where the entropy coder is **rANS/FSE**, not Huffman. High-leverage components:

- **Matcher (speed-determining):**
  - *Fast tier*: 4-way hash chains, SIMD `_mm256_cmpeq_epi8` match-extension (lz4/zstd style). Target ~1-2 GB/s compress.
  - *Max tier*: suffix-array LCP or binary-tree (optimal parse, like LZMA's optimal parser). Target LZMA-beating ratio.
- **Entropy coder (ratio-determining):**
  - **Interleaved SIMD rANS** (Charles Bloom / Fabian "ryg" Giesen published design). 8-way interleaved, AVX2 batched renormalization. Benchmarked at 2-4 GB/s vs ~200 MB/s for scalar. Single biggest bare-metal speedup available.
  - Encode 4 rANS states in parallel using `_mm256_*`; decode dual-issue.
- **Static vs dynamic tables:** FSE (tANS) for small blocks where the table cost matters; rANS with per-block freq tables for large blocks.

### 3.2 Bare-Metal Research Fields

Each lever can move the frontier:

| Field | Technique | Expected payoff |
|---|---|---|
| SIMD inner loops | AVX2/AVX-512 match-compare, scatter/gather for hash buckets, vectorized memcpy for match copies | 3-8x matcher throughput |
| Cache-aware data structures | 32-byte-aligned hash buckets, hot/colored pointer tables, software prefetch (`_mm_prefetch`) ahead of the matcher | 1.5-2x on memory-bound workloads |
| Branch-free hot paths | branchless match-length computation, `cmov`-based literal/match select, loop-unroll with template specialization | 1.3-1.5x |
| Interleaved entropy | 4x or 8x rANS interleaving, batched renorm, vectorized freq-table build | 5-10x over scalar Huffman |
| Optimal parsing | lazy + flexible + optimal-parse with dynamic programming (LZMA-style), cost model from rANS | 3-8% ratio over greedy parse |
| Multi-threading model | independent-block MT for `--fast` (libdeflate style); shared-dictionary MT for `--max` (LZMA-MT style) | near-linear core scaling |
| NUMA + hugepages | `mmap` with `MAP_HUGETLB`, per-NUMA-node buffer pools, thread pinning | 1.2-1.4x on >32-core boxes |
| Dictionary learning | per-archive ZDICT + custom domain packs shipped with the binary | 10-30% on small homogeneous files |
| Filter research | learned BCJ-like filters for specific binary types (ELF, Mach-O, PE, WAV, BMP) | 5-15% on binaries |
| Context modeling (ultra tier) | order-N context mixer (cmix/ppmonstr style), NN-augmented secondary estimator | SOTA ratio, ~100 KB/s — cold-storage only |

### 3.3 Realistic Milestone Targets (NSX engine v1)

- `--fast` tier: **>=1 GB/s compress, >=3 GB/s decompress**, ratio between zstd-3 and zstd-6.
- `--default` tier: **>=100 MB/s compress, >=1.5 GB/s decompress**, ratio >= zstd-19.
- `--max` tier: ratio **within 1% of LZMA-9** at **>=3x compress speed** (via MT + optimal parse tuning).

Aggressive but precedented (Oodle Kraken hits similar). Hitting them puts NSX on frontier points no free tool occupies.

### 3.4 GPU Offload (research, deprioritize)

Suffix-array construction or batched match-search on CUDA/WGSL. Publishable if it works, but matcher is rarely the bottleneck once SIMD-rANS lands — only revisit if 3.1 shows matcher-bound behavior.

---

## Risks & Reality Checks

1. **Oodle is 10+ years of PhD-level work.** Matching it everywhere is unlikely; beating it on specific operating points (e.g. "faster than Kraken at matched ratio on text corpora") is realistic and is itself a strong result.
2. **Native build/release burden.** N-API + `prebuild-install` means CI per platform (Windows x64/arm64, Linux x64/arm64, macOS x64/arm64). Plan for it from Phase 1, not later.
3. **Lossless verification.** Every new engine gets a roundtrip property test on fuzzed + mutated inputs before it ships. The existing `benchmarkFile` roundtrip check (`src/benchmark/runner.ts:42-52`) is the seed; expand it.
4. **Frontier, not utopia.** "Max ratio AND max speed" is delivered by offering multiple tiers, not by a single magic engine. The multi-tier design (Phase 2) is what fulfills that promise, not Phase 3 alone.

---

## Cross-Cutting Work (every phase)

- **Pinned benchmark corpus** in-repo (Silesia + enwik8 + representative domain set). No claim ships without beating the baseline here.
- **Profile before optimizing.** Bun has `--prof`; use it. Every phase starts with a measurement gate.
- **Keep the algorithm registry + selector** (`src/algorithms/selector.ts`) as the single seam so phases are additive — the file is already the right shape.

---

## Execution Order

1. **Day one:** Phase 0.1 (worker pool) + 0.5 (real zstd-19-long) in parallel + 0.6 (pinned corpus). Independent, low-risk, biggest visible win inside one week. Establishes an honest baseline to measure every later change against.
2. **Weeks 2-3:** Phase 0.2, 0.3, 0.4 (streaming I/O, zero-copy, BWT fix/remove).
3. **Weeks 4-9:** Phase 1 (LZMA2 binding, solid mode, filters, PPMd, native zstd, benchmark suite).
4. **Weeks 10-12:** Phase 2 (multi-tier engine, per-block selection, dictionary training).
5. **Months 4+:** Phase 3 (proprietary bare-metal engine — LZ + SIMD rANS).

Every phase ends with an explicit exit gate measured against the pinned corpus before the next phase begins.
