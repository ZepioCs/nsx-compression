import type { CompressionAlgorithm } from "./base";

interface ZstdSimple {
  compress(data: Uint8Array, level?: number): Uint8Array;
  decompress(data: Uint8Array): Uint8Array;
}

interface ZstdCodecModule {
  run(cb: (zstd: { Simple: new () => ZstdSimple }) => void): void;
}

// zstd-codec's index.js uses non-standard `module.ZstdCodec = {}` which Bun's
// --compile bundler miscompiles. Shield with eval so the bundler can't follow
// into the broken file. Phase 1.5 replaces this with a native libzstd binding.
function loadZstdCodec(): ZstdCodecModule | null {
  try {
    const req = (0, eval)("require") as NodeRequire;
    return req("zstd-codec").ZstdCodec as ZstdCodecModule;
  } catch {
    return null;
  }
}

let zstdPromise: Promise<ZstdSimple> | null = null;
let codecLoadFailed = false;

function getZstdSimple(): Promise<ZstdSimple> {
  if (codecLoadFailed) {
    return Promise.reject(new Error("zstd-codec not available"));
  }
  if (!zstdPromise) {
    zstdPromise = new Promise<ZstdSimple>((resolve, reject) => {
      const codec = loadZstdCodec();
      if (!codec) {
        codecLoadFailed = true;
        reject(new Error("zstd-codec not available"));
        return;
      }
      codec.run((zstd: { Simple: new () => ZstdSimple }) => {
        try {
          resolve(new zstd.Simple());
        } catch (e) {
          codecLoadFailed = true;
          reject(e);
        }
      });
    });
  }
  return zstdPromise;
}

export class ZstdAlgorithm implements CompressionAlgorithm {
  name = "zstd";
  private compressionLevel: number;

  constructor(compressionLevel: number = 19) {
    this.compressionLevel = compressionLevel;
  }

  static isAvailable(): boolean {
    return loadZstdCodec() !== null;
  }

  async compress(data: Uint8Array): Promise<Uint8Array> {
    const zstd = await getZstdSimple();
    return zstd.compress(data, this.compressionLevel);
  }

  async decompress(data: Uint8Array): Promise<Uint8Array> {
    const zstd = await getZstdSimple();
    return zstd.decompress(data);
  }

  getCompressionLevel(): number {
    return this.compressionLevel;
  }

  setCompressionLevel(level: number): void {
    if (level < 1 || level > 22) {
      throw new Error("Zstandard compression level must be between 1 and 22");
    }
    this.compressionLevel = level;
  }
}
