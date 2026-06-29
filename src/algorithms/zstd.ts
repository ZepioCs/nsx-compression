import type { CompressionAlgorithm } from "./base";
import { ZstdCodec } from "zstd-codec";

interface ZstdSimple {
  compress(data: Uint8Array, level?: number): Uint8Array;
  decompress(data: Uint8Array): Uint8Array;
}

let zstdPromise: Promise<ZstdSimple> | null = null;

function getZstdSimple(): Promise<ZstdSimple> {
  if (!zstdPromise) {
    zstdPromise = new Promise<ZstdSimple>((resolve, reject) => {
      ZstdCodec.run((zstd: { Simple: new () => ZstdSimple }) => {
        try {
          resolve(new zstd.Simple());
        } catch (e) {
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
