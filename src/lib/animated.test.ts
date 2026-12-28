import { describe, expect, it } from 'vitest';
import { reuseAnimatedWebp } from './animated';
import { ANIMATED_STICKER_MAX_BYTES } from './constants';
import { encodeWebp } from './webp';
import { assembleAnimation, frameImageData, readWebpInfo, wrapStaticAsAnimation } from './webpContainer';

// Offset of the duration within an ANMF chunk: the 8-byte chunk header, then 12 bytes of position and size.
const DURATION_OFFSET = 20;

async function encodeImage(size: number): Promise<Uint8Array> {
  return encodeWebp(new Uint8Array(size * size * 4).fill(200), size, size, 70);
}

// An animated WebP with one frame per duration, each with `padding` extra bytes to reach a given file size.
async function animation(durations: number[], { size = 512, padding = 0 } = {}): Promise<Uint8Array> {
  const image = frameImageData(await encodeImage(size));
  const data = new Uint8Array(image.length + padding);
  data.set(image);

  return assembleAnimation(
    size,
    size,
    durations.map((duration) => ({ x: 0, y: 0, width: size, height: size, duration, blend: false, data })),
  );
}

describe('reuseAnimatedWebp', () => {
  it.each([
    ['a short animation', [100, 100]],
    ['frames of exactly 8 ms', [8, 8]],
    ['an animation of exactly 10 seconds', [5000, 5000]],
  ])('keeps the file unchanged: %s', async (_name, durations) => {
    const webp = await animation(durations);

    expect(reuseAnimatedWebp(webp)).toEqual(webp);
  });

  it('raises the duration of frames that are too short and changes nothing else', async () => {
    const webp = await animation([0, 100, 7]);
    const original = webp.slice();

    const sticker = reuseAnimatedWebp(webp)!;

    expect(readWebpInfo(sticker)).toMatchObject({ frameCount: 3, durationMs: 116, minFrameMs: 8 });
    expect(webp).toEqual(original);
    const changed = [...sticker.keys()].filter((index) => sticker[index] !== webp[index]);
    const frameStarts = [...webp.keys()].filter((index) => String.fromCharCode(...webp.subarray(index, index + 4)) === 'ANMF');
    expect(changed).toEqual([frameStarts[0] + DURATION_OFFSET, frameStarts[2] + DURATION_OFFSET]);
  });

  it.each([
    ['longer than 10 seconds', () => animation([5000, 5001])],
    ['longer than 10 seconds once short frames are raised', () => animation([9999, 0])],
    ['not 512×512', () => animation([100, 100], { size: 256 })],
    ['over 500 KB', () => animation([100, 100], { padding: ANIMATED_STICKER_MAX_BYTES / 2 })],
    ['a single frame', () => animation([100])],
    ['a static image', () => encodeImage(512)],
    ['not WebP', async () => new Uint8Array(32)],
  ])('returns null for a source that has to be converted: %s', async (_name, source) => {
    expect(reuseAnimatedWebp(await source())).toBeNull();
  });

  it('keeps a static sticker that was wrapped as an animation', async () => {
    const wrapped = wrapStaticAsAnimation(await encodeImage(512));

    expect(reuseAnimatedWebp(wrapped)).toEqual(wrapped);
  });
});
