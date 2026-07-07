import { Worker } from "worker_threads";
import { cpus } from "os";
import { existsSync } from "fs";
import { fileURLToPath } from "url";
import { gzipSync, gunzipSync, brotliCompressSync, brotliDecompressSync, constants } from "zlib";
import type { CompressionAlgorithm } from "../algorithms/base";

const WORKER_URL = new URL("../workers/compression-worker.ts", import.meta.url);

// In `bun build --compile` binaries, import.meta.url resolves to an embedded
// bundle path (e.g. B:/~BUN/root/nsx.exe) and the worker .ts file is not on
// disk. Bun compiled binaries cannot spawn external worker scripts, so we
// detect this and fall back to inline (single-threaded) compression.
function workerFileAvailable(): boolean {
  try {
    const path = fileURLToPath(WORKER_URL);
    return existsSync(path);
  } catch {
    return false;
  }
}

type ResolveFn = (data: Uint8Array) => void;
type RejectFn = (err: Error) => void;

interface PendingTask {
  algorithm: string;
  level: number;
  mode: "compress" | "decompress";
  data: Uint8Array;
  resolve: ResolveFn;
  reject: RejectFn;
}

interface PoolWorker {
  worker: Worker;
  busy: boolean;
  resolve?: ResolveFn;
  reject?: RejectFn;
}

class CompressionWorkerPool {
  private workers: PoolWorker[] = [];
  private queue: PendingTask[] = [];
  private enabled = false;
  private initAttempted = false;

  private ensureInit(): void {
    if (this.initAttempted) return;
    this.initAttempted = true;
    if (!workerFileAvailable()) {
      // Compiled binary: worker file not on disk, use inline compression.
      this.enabled = false;
      return;
    }
    try {
      const count = Math.max(1, cpus().length);
      for (let i = 0; i < count; i++) {
        const worker = new Worker(WORKER_URL);
        worker.unref();
        const poolWorker: PoolWorker = { worker, busy: false };
        worker.on("message", (msg: { id: number; success: boolean; result?: ArrayBuffer; error?: string }) => {
          if (!poolWorker.resolve || !poolWorker.reject) return;
          const resolve = poolWorker.resolve;
          const reject = poolWorker.reject;
          poolWorker.resolve = undefined;
          poolWorker.reject = undefined;
          poolWorker.busy = false;
          worker.unref();
          if (msg.success && msg.result) {
            resolve(new Uint8Array(msg.result));
          } else {
            reject(new Error(msg.error || "worker compression failed"));
          }
          this.drainQueue();
        });
        worker.on("error", (err: Error) => {
          if (poolWorker.reject) {
            const reject = poolWorker.reject;
            poolWorker.resolve = undefined;
            poolWorker.reject = undefined;
            poolWorker.busy = false;
            worker.unref();
            reject(err);
          }
        });
        this.workers.push(poolWorker);
      }
      this.enabled = true;
    } catch {
      this.enabled = false;
      this.workers = [];
    }
  }

  private drainQueue(): void {
    if (this.queue.length === 0) return;
    const idle = this.workers.find((w) => !w.busy);
    if (!idle) return;
    const task = this.queue.shift();
    if (!task) return;
    this.dispatch(idle, task);
  }

  private dispatch(poolWorker: PoolWorker, task: PendingTask): void {
    poolWorker.busy = true;
    poolWorker.worker.ref();
    poolWorker.resolve = task.resolve;
    poolWorker.reject = task.reject;

    const srcBuf = task.data.buffer as ArrayBuffer;
    const canTransfer =
      task.data.byteOffset === 0 && task.data.byteLength === srcBuf.byteLength;
    const sendBuf: ArrayBuffer = canTransfer
      ? srcBuf
      : srcBuf.slice(task.data.byteOffset, task.data.byteOffset + task.data.byteLength);
    const transferList: ArrayBuffer[] = canTransfer ? [sendBuf] : [];

    poolWorker.worker.postMessage(
      {
        id: 0,
        algorithm: task.algorithm,
        level: task.level,
        mode: task.mode,
        data: sendBuf,
      },
      transferList
    );
  }

  private submit(task: PendingTask): void {
    const idle = this.workers.find((w) => !w.busy);
    if (idle) {
      this.dispatch(idle, task);
    } else {
      this.queue.push(task);
    }
  }

  compress(algorithm: string, level: number, data: Uint8Array): Promise<Uint8Array> {
    this.ensureInit();
    if (!this.enabled) {
      return Promise.resolve(inlineCompress(data, algorithm, level));
    }
    return new Promise<Uint8Array>((resolve, reject) => {
      this.submit({ algorithm, level, mode: "compress", data, resolve, reject });
    });
  }

  decompress(algorithm: string, data: Uint8Array): Promise<Uint8Array> {
    this.ensureInit();
    if (!this.enabled) {
      return Promise.resolve(inlineDecompress(data, algorithm));
    }
    return new Promise<Uint8Array>((resolve, reject) => {
      this.submit({ algorithm, level: 0, mode: "decompress", data, resolve, reject });
    });
  }

  isEnabled(): boolean {
    this.ensureInit();
    return this.enabled;
  }

  workerCount(): number {
    return this.workers.length;
  }

  terminate(): void {
    for (const w of this.workers) {
      w.worker.terminate();
    }
    this.workers = [];
    this.enabled = false;
    this.queue = [];
  }
}

function inlineCompress(data: Uint8Array, algorithm: string, level: number): Uint8Array {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (algorithm === "brotli") {
    const out = brotliCompressSync(buf, {
      params: {
        [constants.BROTLI_PARAM_QUALITY]: Math.min(11, Math.max(0, level)),
        [constants.BROTLI_PARAM_LGWIN]: 24,
        [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_GENERIC,
      },
    });
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  }
  if (algorithm === "store") {
    return new Uint8Array(buf);
  }
  const out = gzipSync(buf, { level: Math.max(1, Math.min(9, level)) });
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

function inlineDecompress(data: Uint8Array, algorithm: string): Uint8Array {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (algorithm === "brotli") {
    const out = brotliDecompressSync(buf);
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  }
  if (algorithm === "store") {
    return new Uint8Array(buf);
  }
  const out = gunzipSync(buf);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

let globalPool: CompressionWorkerPool | null = null;

export function getCompressionPool(): CompressionWorkerPool {
  if (!globalPool) {
    globalPool = new CompressionWorkerPool();
  }
  return globalPool;
}

const POOL_ALGORITHMS = new Set(["gzip", "brotli", "store"]);

export async function parallelCompress(
  algorithm: CompressionAlgorithm,
  data: Uint8Array
): Promise<Uint8Array> {
  if (POOL_ALGORITHMS.has(algorithm.name)) {
    return getCompressionPool().compress(
      algorithm.name,
      algorithm.getCompressionLevel(),
      data
    );
  }
  return algorithm.compress(data);
}

export async function parallelDecompress(
  algorithm: CompressionAlgorithm,
  data: Uint8Array
): Promise<Uint8Array> {
  if (POOL_ALGORITHMS.has(algorithm.name)) {
    return getCompressionPool().decompress(algorithm.name, data);
  }
  return algorithm.decompress(data);
}
