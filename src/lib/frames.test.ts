import { describe, expect, it } from 'vitest';
import { clipToDuration, planTimeline, roundDurations, speedFor, thin, totalDuration } from './frames';

const make = (count: number, duration: number) => Array.from({ length: count }, (_, image) => ({ image, duration }));
const images = (frames: { image: number }[]) => frames.map((frame) => frame.image);

describe('clipToDuration', () => {
  it('keeps frames that start before the limit and shortens the last one', () => {
    const clipped = clipToDuration(make(10, 400), 1000);

    expect(clipped.map((frame) => frame.duration)).toEqual([400, 400, 200]);
  });

  it('returns all frames when the animation is short enough', () => {
    expect(clipToDuration(make(3, 100), 9000)).toHaveLength(3);
  });
});

describe('thin', () => {
  it('keeps every step-th frame and preserves the total duration', () => {
    const frames = thin(make(270, 33), 3);

    expect(images(frames).slice(0, 3)).toEqual([0, 3, 6]);
    expect(frames).toHaveLength(90);
    expect(totalDuration(frames)).toBe(270 * 33);
  });

  it('spaces frames evenly in time when the source dropped some', () => {
    // 30 fps with the third frame missing, so the second one stays twice as long.
    const frames = [33, 67, 33, 33, 34, 33].map((duration, image) => ({ image, duration }));

    expect(images(thin(frames, 2))).toEqual([0, 2, 4]);
  });

  it('keeps long pauses', () => {
    const frames = [40, 40, 1000, 40, 40, 40].map((duration, image) => ({ image, duration }));

    expect(thin(frames, 2).map((frame) => frame.duration)).toEqual([80, 1000, 80, 40]);
  });
});

describe('planTimeline', () => {
  const limits = { maxMs: 9000, fit: 'trim', maxFps: 60, maxFrames: 270 } as const;

  it('leaves a source within the limits alone', () => {
    const frames = make(100, 40);

    expect(planTimeline(frames, limits)).toEqual(frames);
  });

  it('cuts off what is too long', () => {
    const planned = planTimeline(make(150, 100), limits);

    expect(images(planned).at(-1)).toBe(89);
    expect(totalDuration(planned)).toBeCloseTo(9000);
  });

  it('plays the whole source faster when asked to', () => {
    const planned = planTimeline(make(150, 100), { ...limits, fit: 'speed-up' });

    expect(planned).toHaveLength(150);
    expect(totalDuration(planned)).toBeCloseTo(9000);
  });

  it('does not slow a short source down', () => {
    expect(speedFor(2000, 9000, 'speed-up')).toBe(1);
  });

  it('respects the frame rate and frame count limits', () => {
    expect(planTimeline(make(100, 20), { ...limits, maxFps: 30 })).toHaveLength(50);
    expect(planTimeline(make(450, 20), limits)).toHaveLength(225);
  });
});

describe('roundDurations', () => {
  it('does not accumulate rounding errors', () => {
    const frames = roundDurations(make(270, 1000 / 30));

    expect(frames.every((frame) => Number.isInteger(frame.duration))).toBe(true);
    expect(totalDuration(frames)).toBe(9000);
  });
});
