// Chooses the frame rate and quality that make the best use of an animated sticker's size limit.
import { encodeClip, estimateSize, type Clip, type ImageEncoder } from './deltaEncoder';
import { frameInterval, thin } from './frames';
import type { AnimationFrame } from './webpContainer';

// What to favor when a source doesn't fit at its full frame rate and a good quality.
export type AnimationPriority = 'balanced' | 'smooth' | 'sharp';

export interface RateControlOptions {
  maxBytes: number;
  priority: AnimationPriority;
  // Encode again at a higher quality when the first result leaves part of the limit unused.
  refine: boolean;
  // Called after each encoded frame of the final passes, and without arguments while estimating.
  onProgress?: (done?: number, total?: number) => Promise<void>;
}

// Above this quality the size grows quickly without a visible gain.
const MAX_QUALITY = 90;
const QUALITY_STEP = 5;

// Frame rates below this look like a slide show, so the quality is lowered first. Sources that are slower to begin with are kept as they are.
const MIN_FPS = 7;

// Aim a little below the limit, because the size is only estimated.
const ESTIMATE_TARGET = 0.95;

// Results that use less of the limit than this are worth another try at a higher quality.
const GOOD_ENOUGH = 0.88;
const MAX_REFINEMENTS = 2;

// The lowest quality at which a frame rate is still preferred over a lower one. It rises with the frame rate:
// going from 10 to 15 fps is worth some sharpness, going from 30 to 60 fps only very little.
export function qualityFloor(fps: number, priority: AnimationPriority): number {
  const above = Math.max(0, fps - 10);
  const floors: Record<AnimationPriority, number> = {
    smooth: above * 0.5,
    balanced: above * 1.5,
    sharp: 20 + above * 2.5,
  };

  return Math.min(MAX_QUALITY - QUALITY_STEP, Math.round(floors[priority]));
}

// Returns null when the animation doesn't fit even at the lowest quality and a very low frame rate.
export async function encodeWithinLimit(clip: Clip, encodeImage: ImageEncoder, options: RateControlOptions): Promise<AnimationFrame[] | null> {
  const target = options.maxBytes * ESTIMATE_TARGET;
  const estimate = (candidate: Clip, quality: number) => estimateSize(candidate, quality, encodeImage, () => options.onProgress?.() ?? Promise.resolve());
  const atStep = (step: number): Clip => ({ ...clip, frames: thin(clip.frames, step) });
  const fps = 1000 / Math.max(1, frameInterval(clip.frames));

  let step = 1;
  let candidate = clip;
  while (fps / (step + 1) >= MIN_FPS && (await estimate(candidate, qualityFloor(fps / step, options.priority))) > target) {
    candidate = atStep(++step);
  }

  for (;;) {
    const encoded = await encodeAtBestQuality(candidate, estimate, encodeImage, options);
    if (encoded) {
      return encoded;
    }

    // Too much motion for the size limit even at the lowest quality: the frame rate has to go below MIN_FPS.
    step *= 2;
    candidate = atStep(step);
    if (candidate.frames.length < 2) {
      return null;
    }
  }
}

async function encodeAtBestQuality(
  clip: Clip,
  estimate: (clip: Clip, quality: number) => Promise<number>,
  encodeImage: ImageEncoder,
  options: RateControlOptions,
): Promise<AnimationFrame[] | null> {
  const encode = (quality: number) => encodeClip(clip, quality, encodeImage, { maxBytes: options.maxBytes, onFrame: options.onProgress });

  // Binary search for the highest quality whose estimated size is on target. Size grows with quality.
  let low = 0;
  let high = MAX_QUALITY / QUALITY_STEP;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((await estimate(clip, middle * QUALITY_STEP)) <= options.maxBytes * ESTIMATE_TARGET) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }

  // The estimate may be off in either direction; go down in growing steps until the result fits.
  let quality = low * QUALITY_STEP;
  let best = await encode(quality);
  let exceeded = MAX_QUALITY + QUALITY_STEP;
  for (let decrease = QUALITY_STEP; !best && quality > 0; decrease *= 2) {
    exceeded = quality;
    quality = Math.max(0, quality - decrease);
    best = await encode(quality);
  }

  for (let attempt = 0; best && options.refine && attempt < MAX_REFINEMENTS; attempt++) {
    const next = quality + QUALITY_STEP;
    if (next >= exceeded || next > MAX_QUALITY || encodedSize(best) > options.maxBytes * GOOD_ENOUGH) {
      break;
    }

    const better = await encode(next);
    if (!better) {
      break;
    }

    best = better;
    quality = next;
  }

  return best;
}

function encodedSize(frames: AnimationFrame[]): number {
  return frames.reduce((total, frame) => total + frame.data.length, 0);
}
