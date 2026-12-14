// Encodes animation frames as differences: each frame only carries the 16×16 blocks that visibly changed since they were last drawn.
//
// WebP has no motion prediction, so what makes an animation small is not storing what stands still. libwebp's own animation encoder
// does the same in 8×8 blocks, a quarter of a VP8 macroblock. Whole macroblocks gave a clearly better picture at the same size on the
// test videos, and encoding one frame at a time keeps the memory use flat.
import type { TimedFrame } from './frames';
import { frameImageData, type AnimationFrame } from './webpContainer';

// Compresses an RGBA image into a static WebP at the given quality (0 to 100).
export type ImageEncoder = (rgba: Uint8Array, width: number, height: number, quality: number) => Promise<Uint8Array>;

// A decoded animation. All frames cover the same area of the sticker; everything outside it is transparent.
export interface Clip {
  // Offset on the sticker canvas; must be even, which is all the WebP container can express.
  x: number;
  y: number;
  width: number;
  height: number;
  frames: TimedFrame<Uint8Array>[];
}

interface EncodeOptions {
  // Give up as soon as the encoded frames exceed this many bytes.
  maxBytes: number;
  onFrame?: (done: number, total: number) => Promise<void>;
}

// A macroblock of VP8, the codec behind lossy WebP.
const BLOCK = 16;

// Bytes the container adds to every frame: the ANMF chunk header and the frame header.
const FRAME_OVERHEAD = 24;

// Size estimates encode this many runs of consecutive frames, each this long, instead of the whole animation.
const SAMPLE_RUNS = 3;
const SAMPLE_RUN_LENGTH = 6;

// Encodes one animation frame after another, remembering what each block on screen shows.
class DeltaEncoder {
  private readonly columns: number;
  private readonly rows: number;
  // The source pixels of each block as of the last time it was encoded. Comparing with these, not with the previous frame,
  // keeps slow changes from going unnoticed.
  private readonly shown: Uint8Array;
  private readonly changed: Uint8Array;
  private readonly maxDifference: number;
  private readonly maxDrift: number;
  private started = false;

  constructor(
    private readonly clip: Clip,
    private readonly quality: number,
    private readonly encodeImage: ImageEncoder,
  ) {
    this.columns = Math.ceil(clip.width / BLOCK);
    this.rows = Math.ceil(clip.height / BLOCK);
    this.shown = new Uint8Array(clip.width * clip.height * 4);
    this.changed = new Uint8Array(this.columns * this.rows);

    // How far a single pixel, and the average of a whole block, may be off before the block is encoded again. At a low quality the
    // codec's own errors are larger than these, so the bytes are better spent on a higher quality for the blocks that do change.
    this.maxDifference = Math.min(40, Math.max(8, 44 - quality * 0.45));
    this.maxDrift = this.maxDifference / 8;
  }

  // Takes a frame as already drawn, to start encoding in the middle of the animation.
  prime(image: Uint8Array): void {
    this.shown.set(image);
    this.started = true;
  }

  // Returns null when the frame looks the same as what is on screen. `force` encodes one block even then.
  async encode(frame: TimedFrame<Uint8Array>, force = false): Promise<AnimationFrame | null> {
    const { clip, columns, rows, changed } = this;
    let left = columns;
    let top = rows;
    let right = -1;
    let bottom = -1;
    let opaque = true;

    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const index = row * columns + column;
        const isChanged = !this.started || (force && index === 0) || this.differs(frame.image, column, row);
        changed[index] = isChanged ? 1 : 0;
        if (isChanged) {
          left = Math.min(left, column);
          top = Math.min(top, row);
          right = Math.max(right, column);
          bottom = Math.max(bottom, row);
          opaque &&= this.isOpaque(frame.image, column, row);
        }
      }
    }

    if (right < 0) {
      return null;
    }

    // Unchanged blocks inside the rectangle can stay transparent, but only if drawing on top of the previous frame gives the right result:
    // that takes opaque pixels, because translucent ones would mix with what is below and transparent ones couldn't erase it.
    const blend = this.started && opaque;
    const x = left * BLOCK;
    const y = top * BLOCK;
    const width = Math.min(clip.width, (right + 1) * BLOCK) - x;
    const height = Math.min(clip.height, (bottom + 1) * BLOCK) - y;
    const pixels = new Uint8Array(width * height * 4);
    let mask: Uint8Array | null = null;

    for (let row = top; row <= bottom; row++) {
      for (let column = left; column <= right; column++) {
        const target = { pixels, x: column * BLOCK - x, y: row * BLOCK - y, width };
        if (changed[row * columns + column] || !blend) {
          this.copyBlock(frame.image, column, row, target);
        } else {
          mask ??= opaqueMask(width, height);
          this.skipBlock(frame.image, column, row, target, mask);
        }
      }
    }

    this.started = true;

    const color = await this.encodeImage(pixels, width, height, this.quality);
    const alpha = mask ? await this.encodeImage(mask, width, height, 0) : undefined;

    return { x: clip.x + x, y: clip.y + y, width, height, duration: frame.duration, blend, data: frameImageData(color, alpha) };
  }

  private differs(image: Uint8Array, column: number, row: number): boolean {
    const { shown, maxDifference, maxDrift } = this;
    const { width } = this.clip;
    const endX = Math.min(width, (column + 1) * BLOCK);
    const endY = Math.min(this.clip.height, (row + 1) * BLOCK);
    let red = 0;
    let green = 0;
    let blue = 0;
    let count = 0;

    for (let y = row * BLOCK; y < endY; y++) {
      for (let x = column * BLOCK, i = (y * width + x) * 4; x < endX; x++, i += 4) {
        const r = image[i] - shown[i];
        const g = image[i + 1] - shown[i + 1];
        const b = image[i + 2] - shown[i + 2];
        const a = image[i + 3] - shown[i + 3];
        if (r > maxDifference || r < -maxDifference || g > maxDifference || g < -maxDifference || b > maxDifference || b < -maxDifference || a > maxDifference || a < -maxDifference) {
          return true;
        }

        red += r;
        green += g;
        blue += b;
        count++;
      }
    }

    return Math.max(Math.abs(red), Math.abs(green), Math.abs(blue)) > maxDrift * count;
  }

  private isOpaque(image: Uint8Array, column: number, row: number): boolean {
    const { width } = this.clip;
    const endX = Math.min(width, (column + 1) * BLOCK);
    const endY = Math.min(this.clip.height, (row + 1) * BLOCK);

    for (let y = row * BLOCK; y < endY; y++) {
      for (let i = (y * width + column * BLOCK) * 4 + 3, end = (y * width + endX) * 4; i < end; i += 4) {
        if (image[i] !== 255) {
          return false;
        }
      }
    }

    return true;
  }

  private copyBlock(image: Uint8Array, column: number, row: number, target: BlockTarget): void {
    const { width } = this.clip;
    const startX = column * BLOCK;
    const endX = Math.min(width, startX + BLOCK);
    const endY = Math.min(this.clip.height, (row + 1) * BLOCK);

    for (let y = row * BLOCK, line = target.y; y < endY; y++, line++) {
      const source = image.subarray((y * width + startX) * 4, (y * width + endX) * 4);
      target.pixels.set(source, (line * target.width + target.x) * 4);
      this.shown.set(source, (y * width + startX) * 4);
    }
  }

  // Leaves a block out of the frame: transparent in the mask, and filled with its average color. The fill is never shown but matters:
  // VP8 smooths across block edges, so a fill of another color, such as black, would bleed into the visible neighbors.
  private skipBlock(image: Uint8Array, column: number, row: number, target: BlockTarget, mask: Uint8Array): void {
    const { width } = this.clip;
    const startX = column * BLOCK;
    const blockWidth = Math.min(width, startX + BLOCK) - startX;
    const startY = row * BLOCK;
    const blockHeight = Math.min(this.clip.height, startY + BLOCK) - startY;
    const sum = [0, 0, 0];

    for (let y = 0; y < blockHeight; y++) {
      for (let x = 0, i = ((startY + y) * width + startX) * 4; x < blockWidth; x++, i += 4) {
        sum[0] += image[i];
        sum[1] += image[i + 1];
        sum[2] += image[i + 2];
      }
    }

    const average = sum.map((value) => Math.round(value / (blockWidth * blockHeight)));
    for (let y = 0; y < blockHeight; y++) {
      for (let x = 0, i = ((target.y + y) * target.width + target.x) * 4; x < blockWidth; x++, i += 4) {
        target.pixels[i] = average[0];
        target.pixels[i + 1] = average[1];
        target.pixels[i + 2] = average[2];
        target.pixels[i + 3] = 255;
        mask[i + 3] = 0;
      }
    }
  }
}

interface BlockTarget {
  pixels: Uint8Array;
  x: number;
  y: number;
  width: number;
}

// Encodes all frames; returns null when they exceed the size limit.
export async function encodeClip(clip: Clip, quality: number, encodeImage: ImageEncoder, options: EncodeOptions): Promise<AnimationFrame[] | null> {
  const encoder = new DeltaEncoder(clip, quality, encodeImage);
  const encoded: AnimationFrame[] = [];
  let bytes = 0;

  for (const [index, frame] of clip.frames.entries()) {
    // A source without any visible motion still needs a second frame: WhatsApp rejects animated stickers that have only one.
    const force = index === clip.frames.length - 1 && encoded.length === 1;
    const result = await encoder.encode(frame, force);
    if (result) {
      encoded.push(result);
      bytes += result.data.length + FRAME_OVERHEAD;
      if (bytes > options.maxBytes) {
        return null;
      }
    } else {
      encoded[encoded.length - 1].duration += frame.duration;
    }

    await options.onFrame?.(index + 1, clip.frames.length);
  }

  return encoded;
}

// Predicts the encoded size in bytes from the first frame and a few runs of frames spread over the animation.
export async function estimateSize(clip: Clip, quality: number, encodeImage: ImageEncoder, onFrame?: () => Promise<void>): Promise<number> {
  const { frames } = clip;
  const measure = async (encoder: DeltaEncoder, start: number, end: number) => {
    let bytes = 0;
    for (const frame of frames.slice(start, end)) {
      const result = await encoder.encode(frame);
      bytes += result ? result.data.length + FRAME_OVERHEAD : 0;
      await onFrame?.();
    }

    return bytes;
  };

  const sampled = SAMPLE_RUNS * SAMPLE_RUN_LENGTH;
  if (frames.length <= sampled + 1) {
    return measure(new DeltaEncoder(clip, quality, encodeImage), 0, frames.length);
  }

  const first = await measure(new DeltaEncoder(clip, quality, encodeImage), 0, 1);
  let rest = 0;
  for (let run = 0; run < SAMPLE_RUNS; run++) {
    const start = 1 + Math.floor((run * (frames.length - 1 - SAMPLE_RUN_LENGTH)) / (SAMPLE_RUNS - 1));
    const encoder = new DeltaEncoder(clip, quality, encodeImage);
    encoder.prime(frames[start - 1].image);
    rest += await measure(encoder, start, start + SAMPLE_RUN_LENGTH);
  }

  return first + (rest / sampled) * (frames.length - 1);
}

// An image whose color doesn't matter and whose alpha marks the visible blocks.
function opaqueMask(width: number, height: number): Uint8Array {
  const mask = new Uint8Array(width * height * 4);
  for (let i = 3; i < mask.length; i += 4) {
    mask[i] = 255;
  }

  return mask;
}
