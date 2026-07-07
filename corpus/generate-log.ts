#!/usr/bin/env bun
// corpus/generate-log.ts
// Generates a deterministic synthetic server log of approximately the given
// size in megabytes. Used to populate corpus/external/large.log for the
// Phase 0 throughput exit gate (500MB target).
//
// Usage:
//   bun run corpus/generate-log.ts 500 > corpus/external/large.log

const targetMB = parseInt(process.argv[2] || "500", 10);
if (!Number.isFinite(targetMB) || targetMB <= 0) {
  console.error("usage: bun run corpus/generate-log.ts <megabytes>");
  process.exit(1);
}

const targetBytes = targetMB * 1024 * 1024;
const methods = ["GET", "POST", "PUT", "DELETE"];
const paths = ["/api/health", "/api/compress", "/api/decompress", "/api/list", "/api/benchmark"];
const statuses = [200, 200, 200, 200, 200, 200, 200, 404, 413, 500];
const remotes = ["192.168.1.10", "192.168.1.11", "192.168.1.12", "192.168.1.13", "192.168.1.14"];

let written = 0;
let id = 1;
// Deterministic PRNG so output is reproducible.
let state = 0xdeadbeef >>> 0;
const rand = (): number => {
  state = (Math.imul(state, 1103515245) + 12345) >>> 0;
  return state;
};

const stdout = process.stdout;
const write = (s: string): void => {
  const buf = Buffer.from(s, "utf8");
  stdout.write(buf);
  written += buf.length;
};

// Pre-format ISO timestamp base; advance one second per iteration.
const baseTime = Date.parse("2026-01-01T00:00:00.000Z");

while (written < targetBytes) {
  const ts = new Date(baseTime + id * 1000).toISOString();
  const method = methods[rand() % methods.length]!;
  const path = paths[rand() % paths.length]!;
  const status = statuses[rand() % statuses.length]!;
  const remote = remotes[rand() % remotes.length]!;
  const port = 50000 + (rand() % 10000);
  const elapsed = 1 + (rand() % 600);
  const bytes = (rand() % 4000000) >>> 0;
  const line = `${ts} INFO  client id=${id} remote=${remote}:${port}\n${ts} DEBUG request id=${id} method=${method} path=${path}\n${ts} INFO  response id=${id} status=${status} elapsed=${elapsed}ms bytes=${bytes}\n`;
  write(line);
  // Inject a periodic warning to break monotony (tests LZ long-range).
  if (id % 50 === 0) {
    write(`${ts} WARN  worker pool saturation: 7/8 workers busy, queue depth 12\n`);
  }
  // Inject a periodic error block with a stable stack trace (very compressible).
  if (id % 200 === 0) {
    write(`${ts} ERROR response id=${id} status=500 elapsed=1ms reason=internal error\n`);
    write(`${ts} ERROR stack: TypeError cannot read property 'level' of undefined\n`);
    write(`${ts} ERROR at handleBenchmark (src/api.ts:142:18)\n`);
    write(`${ts} ERROR at processTicksAndRejections (node:internal/process/task_queues:96:5)\n`);
  }
  id++;
}

stdout.end();
