# AGENTS.md

Guidance for AI agents (OpenCode / Claude Code) working in this repo.
Read this before editing — several things here contradict the README and the global agent rules.

## What this is

NSX: a parallel/streaming compression CLI that produces `.nsx` archives. Single TypeScript package, no monorepo. Runtime is **Bun** (not Node). Entrypoint is `index.ts`, which dispatches to `src/cli/commands.ts`.

## Commands

```bash
bun install                  # install dev deps (@types/bun, @types/node only)
bun run index.ts <args>      # run the CLI directly, e.g. `bun run index.ts compress ./src`
bun run build                # bun build --compile -> nsx.exe (current platform)
bun run build:windows|linux|linux-arm|macos|macos-arm   # cross-compile
bun run build:all            # all 5 targets
```

**There are no `test`, `lint`, `format`, or `typecheck` scripts.** No test framework is configured and no test files exist — do not assume one. To typecheck manually: `bunx tsc --noEmit` (tsconfig already sets `noEmit: true`). Don't fabricate test commands.

Production dependencies: **none** (`dependencies: {}`). Only Bun + Node built-ins (`fs/promises`, `path`, `child_process`) are used. TypeScript is a `peerDependency`.

## Critical gotchas (correctness footguns)

- **The `"gzip"` algorithm is NOT gzip — it is LZMA.** See `src/algorithms/selector.ts:22`: `algorithms.set("gzip", new LZMAAlgorithm(...))`. So `-a gzip` and "gzip" auto-selection both run LZMA. There is no real Gzip implementation. Keep this mapping intact unless intentionally fixing it.
- **The README and CLI `--help` are partially stale.** They advertise only "brotli, gzip, store", but the real algorithm registry (`selector.ts`) is: `store`, `gzip`(=LZMA), `brotli`, `bwt`, `zstd` (zstd is optional — wrapped in try/catch). If you change algorithms, update both `selector.ts` and the help text in `src/cli/parser.ts`.
- **Solid/streaming is the default.** `CliOptions.solid` defaults to `true` (`parser.ts:19`), so `compress` routes to `StreamingArchive` via `compressSolid()`. `--no-solid` switches to the per-file `Archive` path. These two paths have **different thresholds** (see Architecture).

## Architecture notes

- **Four archive format variants**, each with its own magic number, auto-detected on read in this priority order: `StreamingArchive` → `ParallelSolidArchive` → `SolidArchive` → standard `Archive`. When adding a format, update the detection chain in `Commands.decompress()` and `Commands.list()`.
- Default streaming mode: 32 MB blocks. Per-file mode (`--no-solid`) stores files >100 MB uncompressed (`MAX_FILE_SIZE`, `commands.ts:112`) and applies a 30 s per-file compression timeout.
- Directory recursion hard-excludes `.git`, `node_modules`, `.DS_Store` (`Commands.getAllFiles()`).
- Decompression honors `--unsafe`: continue past missing/corrupt blocks instead of failing.
- `benchmark` shells out to external tools (PowerShell `Compress-Archive` on Windows; `zip` / `7z` elsewhere) and degrades gracefully if absent.
- Decompress errors mentioning "buggy serialization" / "misaligned" refer to archives from a historical buggy format that cannot be recovered — they must be re-created from source.

### Module map

| Dir | Responsibility |
|-----|----------------|
| `src/cli/` | Arg parsing (`parser.ts`) + command dispatch (`commands.ts`) — the real entrypoints |
| `src/algorithms/` | `base.ts` interface + impls (`brotli`, `lzma`, `zstd`, `bwt`, `store`) + `selector.ts` registry/auto-picker |
| `src/container/` | The 4 archive formats: `archive.ts` (per-file), `solid-archive.ts`, `parallel-solid-archive.ts`, `streaming-archive.ts`, plus `header.ts`/`entry.ts` |
| `src/analyzer/` | `detector.ts` file-type sniffing, `entropy.ts` compressibility, `patterns.ts` |
| `src/benchmark/` | `runner.ts`, `reporter.ts`, `comparator.ts` |
| `src/utils/` | `io.ts`, `buffer.ts`, `parallel.ts` (concurrency helpers, `ProgressTracker`) |

## TypeScript conventions

Follow the **repo's** existing style, not the global agent defaults:

- **Non-null `!` assertions are used heavily** (e.g. `options.input[0]!`, `getAlgorithm("x")!`). The global rule forbidding `!` does not apply here.
- `verbatimModuleSyntax: true` → type-only imports must be `import type { ... }`.
- `allowImportingTsExtensions: true` → imports include the `.ts` extension (e.g. `./commands` is written as importing from the module; relative specifiers carry extensions).
- `strict: true`, `noUncheckedIndexedAccess: true` (array access is `T | undefined`), `noImplicitOverride: true`.
- `noUnusedLocals` and `noUnusedParameters` are **disabled** — unused vars won't error.
- No bundler, no emit (`noEmit: true`); Bun compiles at runtime. Don't add a build step beyond `bun build --compile`.
