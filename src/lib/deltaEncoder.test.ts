import { describe, expect, it } from 'vitest';
import createWebpModule from 'wasm-webp/dist/esm/webp-wasm.js';
import { encodeClip, estimateSize, type Clip } from './deltaEncoder';
import { encodeWithinLimit, qualityFloor } from './rateControl';
import { encodeWebp } from './webp';
import { assembleAnimation, readWebpInfo } from './webpContainer';

interface TestModule {
  decodeAnimation(data: Uint8Array, hasAlpha: boolean): { duration: number; data: Uint8Array }[];
}

type Pixel = [number, number, number, number];

const SIZE = 128;
const NO_LIMIT = { maxBytes: Infinity };

function paint(width: number, height: number, pixel: (x: number, y: number) => Pixel): Uint8Array {
  const image = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    image.set(pixel(i % width, Math.floor(i / width)), i * 4);
  }

  return image;
}

// A gray gradient with a red square that moves to the right.
const scene = (position: number) => (x: number, y: number): Pixel =>
  x >= position && x < position + 24 && y >= 40 && y < 64 ? [220, 30, 30, 255] : [90 + x / 2, 90 + x / 2, 90 + y / 2, 255];

function clipOf(images: Uint8Array[], area = { x: 0, y: 0, width: SIZE, height: SIZE }, duration = 40): Clip {
  return { ...area, frames: images.map((image) => ({ image, duration })) };
}

async function decode(webp: Uint8Array): Promise<{ duration: number; data: Uint8Array }[]> {
  const module = (await (createWebpModule as () => Promise<unknown>)()) as TestModule;

  return module.decodeAnimation(webp, true).map((frame) => ({ duration: frame.duration, data: frame.data.slice() }));
}

// Average difference per color channel, over pixels that are visible in the expected image.
function difference(actual: Uint8Array, expected: Uint8Array): number {
  let total = 0;
  let count = 0;
  for (let i = 0; i < expected.length; i += 4) {
    if (expected[i + 3] > 0) {
      total += Math.abs(actual[i] - expected[i]) + Math.abs(actual[i + 1] - expected[i + 1]) + Math.abs(actual[i + 2] - expected[i + 2]);
      count += 3;
    }
  }

  return total / count;
}

describe('encodeClip', () => {
  it('stores only what changed and decodes to the source frames', async () => {
    const images = [0, 16, 32, 48, 64].map((position) => paint(SIZE, SIZE, scene(position)));

    const encoded = (await encodeClip(clipOf(images), 80, encodeWebp, NO_LIMIT))!;
    const decoded = await decode(assembleAnimation(SIZE, SIZE, encoded));

    expect(encoded.slice(1).every((frame) => frame.blend && frame.width * frame.height < (SIZE * SIZE) / 4)).toBe(true);
    expect(decoded).toHaveLength(images.length);
    decoded.forEach((frame, index) => expect(difference(frame.data, images[index])).toBeLessThan(3));
  });

  it('keeps skipped blocks between two changes intact', async () => {
    const corners = (on: boolean) => (x: number, y: number): Pixel => {
      const inCorner = (x < 16 && y < 16) || (x >= SIZE - 16 && y >= SIZE - 16);

      return inCorner && on ? [20, 60, 200, 255] : [240, 240, 240, 255];
    };
    const images = [paint(SIZE, SIZE, corners(false)), paint(SIZE, SIZE, corners(true))];

    const encoded = (await encodeClip(clipOf(images), 50, encodeWebp, NO_LIMIT))!;
    const decoded = await decode(assembleAnimation(SIZE, SIZE, encoded));

    expect([encoded[1].width, encoded[1].height]).toEqual([SIZE, SIZE]);
    // Chroma is stored at half resolution, so the edges of the corners are a little off.
    expect(difference(decoded[1].data, images[1])).toBeLessThan(2);
  });

  it('erases what a transparent animation leaves behind', async () => {
    const subject = (position: number) => (x: number, y: number): Pixel => (x >= position && x < position + 32 && y >= 32 && y < 64 ? [200, 80, 40, 255] : [0, 0, 0, 0]);
    const images = [0, 48].map((position) => paint(SIZE, SIZE, subject(position)));

    const encoded = (await encodeClip(clipOf(images), 80, encodeWebp, NO_LIMIT))!;
    const decoded = await decode(assembleAnimation(SIZE, SIZE, encoded));

    const alphaAt = (x: number, y: number) => decoded[1].data[(y * SIZE + x) * 4 + 3];
    expect([alphaAt(10, 48), alphaAt(60, 48)]).toEqual([0, 255]);
  });

  it('merges identical frames but always yields at least two', async () => {
    const still = paint(SIZE, SIZE, scene(8));

    const encoded = (await encodeClip(clipOf([still, still, still]), 50, encodeWebp, NO_LIMIT))!;

    expect(encoded.map((frame) => frame.duration)).toEqual([80, 40]);
  });

  it('notices changes that are too slow to see from one frame to the next', async () => {
    const images = Array.from({ length: 41 }, (_, index) => paint(SIZE, SIZE, () => [100 + index, 100 + index, 100 + index, 255]));

    const encoded = (await encodeClip(clipOf(images), 50, encodeWebp, NO_LIMIT))!;
    const decoded = await decode(assembleAnimation(SIZE, SIZE, encoded));

    expect(difference(decoded.at(-1)!.data, images.at(-1)!)).toBeLessThan(4);
  });

  it('places a clip that does not fill the sticker, with sizes that are not a multiple of 16', async () => {
    const area = { x: 10, y: 30, width: 101, height: 57 };
    const images = [0, 50].map((position) => paint(area.width, area.height, (x) => (x >= position && x < position + 30 ? [10, 120, 60, 255] : [230, 230, 120, 255])));

    const webp = assembleAnimation(SIZE, SIZE, (await encodeClip(clipOf(images, area), 80, encodeWebp, NO_LIMIT))!);
    const decoded = await decode(webp);
    const pixel = (x: number, y: number) => Array.from(decoded[1].data.subarray((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 4));

    expect(readWebpInfo(webp)).toEqual({ width: SIZE, height: SIZE, frameCount: 2, animated: true, durationMs: 80, minFrameMs: 40 });
    expect([pixel(9, 50)[3], pixel(10, 50)[3], pixel(110, 86)[3], pixel(111, 86)[3]]).toEqual([0, 255, 255, 0]);
    expect(Math.abs(pixel(75, 50)[1] - 120)).toBeLessThan(12);
  });

  it('gives up once the size limit is exceeded', async () => {
    const images = [0, 16].map((position) => paint(SIZE, SIZE, scene(position)));

    expect(await encodeClip(clipOf(images), 80, encodeWebp, { maxBytes: 100 })).toBeNull();
  });
});

describe('encodeWithinLimit', () => {
  // Noise that changes completely with every frame: the worst case for any codec.
  const noise = (count: number) =>
    Array.from({ length: count }, (_, frame) => paint(SIZE, SIZE, (x, y) => [0, 1, 2].map((c) => (Math.sin((x + y * SIZE + frame * 7919 + c * 104729) * 12.9898) * 43758.5453) & 255).concat(255) as Pixel));
  const run = (clip: Clip, maxBytes: number, priority: 'balanced' | 'smooth' | 'sharp' = 'balanced') => encodeWithinLimit(clip, encodeWebp, { maxBytes, priority, refine: true });
  const size = (frames: { data: Uint8Array }[]) => frames.reduce((total, frame) => total + frame.data.length, 0);

  it('keeps the full frame rate when the animation is simple', async () => {
    const images = Array.from({ length: 60 }, (_, index) => paint(SIZE, SIZE, scene(index)));

    const encoded = (await run(clipOf(images, undefined, 17), 200_000))!;

    expect(encoded).toHaveLength(60);
  });

  it('lowers the frame rate and stays within the limit when it is not', async () => {
    const clip = clipOf(noise(60), undefined, 33);

    const encoded = (await run(clip, 100_000))!;

    expect(encoded.length).toBeLessThan(60);
    expect(size(encoded)).toBeLessThanOrEqual(100_000);
    expect(encoded.reduce((total, frame) => total + frame.duration, 0)).toBe(60 * 33);
  });

  it('keeps more frames when motion has priority', async () => {
    const clip = clipOf(noise(60), undefined, 33);

    const smooth = (await run(clip, 150_000, 'smooth'))!;
    const sharp = (await run(clip, 150_000, 'sharp'))!;

    expect(smooth.length).toBeGreaterThan(sharp.length);
  });

  it('returns null when nothing fits', async () => {
    expect(await run(clipOf(noise(8)), 500)).toBeNull();
  });

  it('asks for more quality at higher frame rates', () => {
    expect([10, 15, 30, 60].map((fps) => qualityFloor(fps, 'balanced'))).toEqual([0, 8, 30, 75]);
  });
});

describe('estimateSize', () => {
  it('is close to the real size without encoding every frame', async () => {
    const images = Array.from({ length: 90 }, (_, index) => paint(SIZE, SIZE, scene(index)));
    let calls = 0;
    const counting: typeof encodeWebp = (...args) => {
      calls++;

      return encodeWebp(...args);
    };

    const estimate = await estimateSize(clipOf(images), 60, counting);
    const actual = (await encodeClip(clipOf(images), 60, encodeWebp, NO_LIMIT))!.reduce((total, frame) => total + frame.data.length + 24, 0);

    expect(calls).toBeLessThan(60);
    expect(Math.abs(estimate - actual) / actual).toBeLessThan(0.2);
  });
});
