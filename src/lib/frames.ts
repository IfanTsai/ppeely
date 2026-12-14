// Frame sequence processing for animated stickers: truncating and lowering the frame rate. Pure computation, no browser APIs.

// Frames may follow each other this much sooner than a frame rate limit says. Real intervals vary: 60 fps can mean 16 ms, and cameras jitter.
export const FRAME_RATE_TOLERANCE = 0.9;

export interface TimedFrame<T> {
  image: T;
  // Frame duration in milliseconds.
  duration: number;
}

export interface TimelineLimits {
  maxMs: number;
  maxFps: number;
  maxFrames: number;
}

export function totalDuration(frames: TimedFrame<unknown>[]): number {
  return frames.reduce((total, frame) => total + frame.duration, 0);
}

// Keeps only frames that start within the first maxMs milliseconds; the last frame is shortened to end exactly at the limit.
export function clipToDuration<T>(frames: TimedFrame<T>[], maxMs: number): TimedFrame<T>[] {
  const clipped: TimedFrame<T>[] = [];
  let elapsed = 0;

  for (const frame of frames) {
    if (elapsed >= maxMs) {
      break;
    }

    clipped.push({ image: frame.image, duration: Math.min(frame.duration, maxMs - elapsed) });
    elapsed += frame.duration;
  }

  return clipped;
}

// The typical time between two frames. The median ignores the odd long pause or dropped frame.
export function frameInterval(frames: TimedFrame<unknown>[]): number {
  const durations = frames.map((frame) => frame.duration).sort((a, b) => a - b);

  return durations[durations.length >> 1] ?? 0;
}

// Keeps about one frame in every `step`, spaced evenly in time rather than by index, so pauses and dropped frames in the source survive.
// The durations of skipped frames are added to the previous kept frame, so the total duration is unchanged.
export function thin<T>(frames: TimedFrame<T>[], step: number): TimedFrame<T>[] {
  if (step <= 1) {
    return frames;
  }

  const interval = frameInterval(frames);
  const kept: TimedFrame<T>[] = [];
  let sinceKept = Infinity;

  for (const frame of frames) {
    // The tolerance absorbs rounding of frame times (a 30 fps source alternates between 33 and 34 ms).
    if (sinceKept >= (step - 0.4) * interval) {
      kept.push({ ...frame });
      sinceKept = 0;
    } else {
      kept[kept.length - 1].duration += frame.duration;
    }

    sinceKept += frame.duration;
  }

  return kept;
}

// Fits a source's timeline into the limits for a sticker: duration first, then frame rate and frame count.
export function planTimeline<T>(frames: TimedFrame<T>[], limits: TimelineLimits): TimedFrame<T>[] {
  const fitted = clipToDuration(frames, limits.maxMs);
  const minInterval = (1000 / limits.maxFps) * FRAME_RATE_TOLERANCE;
  let step = Math.max(1, Math.ceil(minInterval / Math.max(1e-3, frameInterval(fitted))));
  let planned = thin(fitted, step);
  while (planned.length > limits.maxFrames) {
    planned = thin(fitted, ++step);
  }

  return planned;
}

// Rounds frame durations to whole milliseconds without letting the rounding errors add up, so the total stays within the limit.
export function roundDurations<T>(frames: TimedFrame<T>[]): TimedFrame<T>[] {
  let exact = 0;
  let rounded = 0;

  return frames.map((frame) => {
    exact += frame.duration;
    const duration = Math.round(exact) - rounded;
    rounded += duration;

    return { image: frame.image, duration };
  });
}
