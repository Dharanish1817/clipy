import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { readWavInfo, readWavSlice, wavFromPcm } from "../src/audio.js";

// The real FileHandle reads from disk; only the number of bytes per read is limited.
// This is a valid filesystem result, even when there are more bytes available.
const readLimit = vi.hoisted(() => ({ bytes: Number.POSITIVE_INFINITY }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const fh = await actual.open(...args);
      const read = fh.read.bind(fh);
      Object.defineProperty(fh, "read", {
        value: (buffer: Buffer, offset: number, length: number, position: number | null) =>
          read(buffer, offset, Math.min(length, readLimit.bytes), position),
      });
      return fh;
    },
  };
});

const dir = mkdtempSync(join(tmpdir(), "clipy-short-read-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  readLimit.bytes = Number.POSITIVE_INFINITY;
});

const pcm = Buffer.from(Array.from({ length: 32_000 }, (_, i) => i % 251));
const path = join(dir, "short-read.wav");
writeFileSync(path, wavFromPcm(pcm));

describe("readWavSlice with partial filesystem reads", () => {
  it("preserves every PCM byte across repeated short reads", async () => {
    const info = await readWavInfo(path);
    readLimit.bytes = 257;
    expect(await readWavSlice(path, info, 0, 1)).toEqual(wavFromPcm(pcm));
  });

  it("rejects a zero-progress read instead of returning silent audio", async () => {
    const info = await readWavInfo(path);
    readLimit.bytes = 0;
    await expect(readWavSlice(path, info, 0, 1)).rejects.toThrow(/ended before the requested WAV audio slice/);
  });

  it("returns an empty WAV without attempting a read", async () => {
    const info = await readWavInfo(path);
    readLimit.bytes = 0;
    expect(await readWavSlice(path, info, 2, 1)).toEqual(wavFromPcm(Buffer.alloc(0)));
  });
});
