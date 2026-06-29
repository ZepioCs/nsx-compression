import { parentPort } from "worker_threads";
import { gzipSync, gunzipSync, brotliCompressSync, brotliDecompressSync, constants } from "zlib";

interface WorkerRequest {
  id: number;
  algorithm: string;
  level: number;
  mode: "compress" | "decompress";
  data: ArrayBuffer;
}

interface WorkerResponse {
  id: number;
  success: boolean;
  result?: ArrayBuffer;
  error?: string;
}

function compress(data: Uint8Array, algorithm: string, level: number): Uint8Array {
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
  // "gzip" is really DEFLATE (see selector.ts / AGENTS.md gotcha)
  const out = gzipSync(buf, {
    level: Math.max(1, Math.min(9, level)),
  });
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

function decompress(data: Uint8Array, algorithm: string): Uint8Array {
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

parentPort!.on("message", (msg: WorkerRequest) => {
  const response: WorkerResponse = { id: msg.id, success: false };
  try {
    const view = new Uint8Array(msg.data);
    const result =
      msg.mode === "compress"
        ? compress(view, msg.algorithm, msg.level)
        : decompress(view, msg.algorithm);
    response.success = true;
    response.result = result.buffer.slice(
      result.byteOffset,
      result.byteOffset + result.byteLength
    ) as ArrayBuffer;
  } catch (error) {
    response.success = false;
    response.error = error instanceof Error ? error.message : String(error);
  }
  const transfer = response.result ? [response.result] : [];
  parentPort!.postMessage(response, transfer);
});
