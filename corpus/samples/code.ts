// Representative TypeScript source sample for compression benchmarking.
// Mix of identifiers, keywords, punctuation, and comments.

import { readFile, writeFile } from "node:fs/promises";
import type { CompressionAlgorithm } from "./base";

export interface CompressionResult {
  readonly algorithm: string;
  readonly level: number;
  readonly originalSize: number;
  readonly compressedSize: number;
  readonly ratio: number;
}

export class Pipeline {
  private readonly algorithms: Map<string, CompressionAlgorithm> = new Map();
  private readonly samples: number[] = [];

  constructor(algorithms: ReadonlyArray<CompressionAlgorithm>) {
    for (const algorithm of algorithms) {
      this.algorithms.set(algorithm.name, algorithm);
    }
  }

  registerSample(value: number): void {
    if (value < 0) {
      throw new Error(`sample must be non-negative, got ${value}`);
    }
    this.samples.push(value);
  }

  async compressFile(
    inputPath: string,
    outputPath: string,
    algorithmName: string
  ): Promise<CompressionResult> {
    const algorithm = this.algorithms.get(algorithmName);
    if (!algorithm) {
      throw new Error(`unknown algorithm: ${algorithmName}`);
    }
    const data = await readFile(inputPath);
    const compressed = await algorithm.compress(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    await writeFile(outputPath, compressed);
    const ratio = 1 - compressed.length / data.length;
    return {
      algorithm: algorithm.name,
      level: algorithm.getCompressionLevel(),
      originalSize: data.length,
      compressedSize: compressed.length,
      ratio,
    };
  }

  summarize(): { count: number; mean: number; max: number } {
    if (this.samples.length === 0) {
      return { count: 0, mean: 0, max: 0 };
    }
    let sum = 0;
    let max = this.samples[0]!;
    for (const sample of this.samples) {
      sum += sample;
      if (sample > max) {
        max = sample;
      }
    }
    return { count: this.samples.length, mean: sum / this.samples.length, max };
  }
}
