// Creates animated stickers from GIFs, videos, or existing animated WebP files.
//
// Done in two steps: first extract the frames and scale them to fit the sticker, then encode them (deltaEncoder.ts) at the frame rate
// and quality that make the best use of the size limit (rateControl.ts). Decoding uses browser APIs.
import { decompressFrame, parseGIF, type ParsedGif } from 'gifuct-js';
import {
  ANIMATED_STICKER_MAX_BYTES,
  ANIMATED_STICKER_MAX_PIXELS,
  ANIMATED_STICKER_MAX_SECONDS,
  ANIMATED_STICKER_MIN_FRAME_MS,
  STICKER_SIZE,
  WHATSAPP_ANIMATION_MAX_MS,
} from './constants';
import type { Clip } from './deltaEncoder';
import { FRAME_RATE_TOLERANCE, planTimeline, roundDurations, speedFor, type DurationFit, type TimedFrame, type TimelineLimits } from './frames';
import { canvasToRgba, containRect, context2d, createCanvas, fitToSquare, rgbaToCanvas, type Rect } from './image';
import { encodeWithinLimit, type AnimationPriority } from './rateControl';
import { decodeAnimatedWebp, encodeWebp } from './webp';
import { assembleAnimation, isWebp, raiseFrameDurations, readWebpInfo } from './webpContainer';

export interface AnimatedOptions {
  // Corresponds to the "higher quality" setting: when off, work with fewer frames and don't try again for a better quality.
  preferQuality: boolean;
  // Corresponds to the "when space is tight" setting.
  priority: AnimationPriority;
  // How to handle sources longer than ANIMATED_STICKER_MAX_SECONDS.
  fit: DurationFit;
  // `percent` is null while the remaining work is unknown.
  onProgress?: (stage: AnimatedStage, percent: number | null) => void;
}

export type AnimatedStage = 'decoding' | 'optimizing' | 'encoding';

type Frame = TimedFrame<Uint8Array>;

// The frame count limit depends on the frame size, which is only known once the source is open.
type SourceLimits = Omit<TimelineLimits, 'maxFrames'>;

type GifFrame = Extract<ParsedGif['frames'][number], { image: unknown }>;

const MAX_MS = ANIMATED_STICKER_MAX_SECONDS * 1000;

// Highest frame rates to extract, with and without the "higher quality" setting.
const FULL_FPS = 60;
const FAST_FPS = 15;

// Frame rate when grabbing video frames by seeking, the slow fallback for when playing the video doesn't work.
const SEEK_FPS = 12;

// A video that delivers no new frame for this long while playing is considered stuck.
const PLAYBACK_STALL_MS = 3000;

// The highest playback rate browsers support, and the lowest worth slowing down to when frames are missed.
const MAX_PLAYBACK_RATE = 16;
const MIN_PLAYBACK_RATE = 0.25;
const SLOWDOWN = 0.8;

// Encoding runs on the main thread; let the page repaint its progress at this interval.
const REPAINT_INTERVAL_MS = 100;

const VIDEO_EXTENSIONS = ['mp4', 'webm', 'mkv', 'mov', 'm4v', '3gp', '3gpp', 'avi'];

// Decides whether a source needs the animated sticker flow:
// the MIME type starts with video/ or contains gif, or the extension is a known animated image or video format.
export function isAnimatedSource(name: string, mime: string): boolean {
  const extension = name.split('.').pop()?.toLowerCase() ?? '';

  return mime.startsWith('video/') || mime.includes('gif') || extension === 'gif' || VIDEO_EXTENSIONS.includes(extension);
}

// Multi-frame WebP is also treated as an animated source; single-frame WebP is a static image.
export function isAnimatedWebp(bytes: Uint8Array): boolean {
  return isWebp(bytes) && readWebpInfo(bytes).animated;
}

// Returns the file to store when an animated WebP already meets WhatsApp's requirements, so it keeps its original quality; returns null when
// the source has to be converted with createAnimatedSticker. Frames that are too short don't need a conversion: only their durations are raised.
export function reuseAnimatedWebp(bytes: Uint8Array): Uint8Array | null {
  if (!isAnimatedWebp(bytes) || bytes.length > ANIMATED_STICKER_MAX_BYTES) {
    return null;
  }

  const { width, height, minFrameMs } = readWebpInfo(bytes);
  if (width !== STICKER_SIZE || height !== STICKER_SIZE) {
    return null;
  }

  const sticker = minFrameMs < ANIMATED_STICKER_MIN_FRAME_MS ? raiseFrameDurations(bytes, ANIMATED_STICKER_MIN_FRAME_MS) : bytes;

  return readWebpInfo(sticker).durationMs <= WHATSAPP_ANIMATION_MAX_MS ? sticker : null;
}

// Returns the playing time of an animated source in milliseconds.
export async function readDuration(file: Blob, name: string): Promise<number> {
  // The first bytes tell the formats apart; a video is not read into memory for this.
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (!isWebp(header) && !isGif(header)) {
    return withVideo(file, name, async (video) => video.duration * 1000);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());

  return isWebp(bytes) ? readWebpInfo(bytes).durationMs : gifDelays(parseGif(bytes)).reduce((total, delay) => total + delay, 0);
}

// Converts an animated source into a sticker. Always encodes; check reuseAnimatedWebp first.
export async function createAnimatedSticker(file: Blob, name: string, options: AnimatedOptions): Promise<Uint8Array> {
  options.onProgress?.('decoding', null);

  const bytes = new Uint8Array(await file.arrayBuffer());
  const clip = await decodeClip(bytes, file, name, options);
  if (clip.frames.length < 2) {
    throw new Error('source has fewer than two frames');
  }

  let lastRepaint = 0;
  const frames = await encodeWithinLimit(clip, encodeWebp, {
    // Leaves room for the container's own headers.
    maxBytes: ANIMATED_STICKER_MAX_BYTES - 1024,
    priority: options.priority,
    refine: options.preferQuality,
    onProgress: async (done, total) => {
      const now = performance.now();
      if (now - lastRepaint < REPAINT_INTERVAL_MS) {
        return;
      }

      if (done !== undefined && total !== undefined) {
        options.onProgress?.('encoding', percentage(done, total));
      } else {
        options.onProgress?.('optimizing', null);
      }

      await new Promise((resolve) => setTimeout(resolve));
      lastRepaint = performance.now();
    },
  });
  if (!frames) {
    throw new Error('animation is too large to fit in 500 KB');
  }

  return assembleAnimation(STICKER_SIZE, STICKER_SIZE, frames);
}

// Takes the first frame of an animated source, for entering the static editor when making a tray icon.
export async function extractFirstFrame(file: Blob, name: string): Promise<HTMLCanvasElement> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (isWebp(bytes)) {
    const [first] = await decodeAnimatedWebp(bytes);

    return fitToSquare(rgbaToCanvas(first.data, first.width, first.height), first.width, first.height, STICKER_SIZE);
  }

  if (isGif(bytes)) {
    const first = renderGif(parseGif(bytes)).next().value;
    if (!first) {
      throw new Error('source has no frames');
    }

    return fitToSquare(first, first.width, first.height, STICKER_SIZE);
  }

  return withVideo(file, name, async (video) => fitToSquare(video, video.videoWidth, video.videoHeight, STICKER_SIZE));
}

async function decodeClip(bytes: Uint8Array, file: Blob, name: string, options: AnimatedOptions): Promise<Clip> {
  const limits: SourceLimits = {
    maxMs: MAX_MS,
    fit: options.fit,
    maxFps: options.preferQuality ? FULL_FPS : FAST_FPS,
  };

  const clip = await (isWebp(bytes) ? decodeWebp(bytes, limits) : isGif(bytes) ? decodeGif(bytes, limits) : decodeVideo(file, name, limits, options));

  const frames = roundDurations(clip.frames).map((frame) => ({ image: frame.image, duration: Math.max(ANIMATED_STICKER_MIN_FRAME_MS, frame.duration) }));

  return { ...clip, frames };
}

async function decodeWebp(bytes: Uint8Array, limits: SourceLimits): Promise<Clip> {
  const frames = await decodeAnimatedWebp(bytes);
  const { width, height } = frames[0];
  const grabber = new FrameGrabber(width, height);
  const timeline = planTimeline(
    frames.map((frame) => ({ image: frame, duration: frame.duration })),
    { ...limits, maxFrames: grabber.maxFrames },
  );

  return grabber.clip(timeline.map((frame) => ({ image: grabber.grab(rgbaToCanvas(frame.image.data, width, height)), duration: frame.duration })));
}

function decodeGif(bytes: Uint8Array, limits: SourceLimits): Clip {
  const gif = parseGif(bytes);
  const grabber = new FrameGrabber(gif.lsd.width, gif.lsd.height);
  const timeline = planTimeline(
    gifDelays(gif).map((duration, index) => ({ image: index, duration })),
    { ...limits, maxFrames: grabber.maxFrames },
  );

  // Every frame has to be rendered because each builds on the previous ones, but only those on the timeline are kept.
  const frames: Frame[] = [];
  let index = 0;
  for (const canvas of renderGif(gif)) {
    const next = timeline[frames.length];
    if (!next) {
      break;
    }

    if (next.image === index++) {
      frames.push({ image: grabber.grab(canvas), duration: next.duration });
    }
  }

  return grabber.clip(frames);
}

function decodeVideo(file: Blob, name: string, limits: SourceLimits, options: AnimatedOptions): Promise<Clip> {
  return withVideo(file, name, async (video) => {
    const sourceMs = video.duration * 1000;
    const speed = speedFor(sourceMs, limits.maxMs, limits.fit);
    const outputMs = Math.min(sourceMs / speed, limits.maxMs);
    const grabber = new FrameGrabber(video.videoWidth, video.videoHeight);
    const maxFps = Math.min(limits.maxFps, grabber.maxFrames / (outputMs / 1000));
    const plan = { speed, outputMs, maxFps, onProgress: (fraction: number) => options.onProgress?.('decoding', percentage(fraction, 1)) };

    const played = await grabByPlaying(video, grabber, plan);

    return grabber.clip(played ?? (await grabBySeeking(video, grabber, plan)));
  });
}

interface VideoPlan {
  speed: number;
  outputMs: number;
  maxFps: number;
  onProgress: (fraction: number) => void;
}

// Plays the video once and keeps the frames as they come. This yields the video's own frames at their exact times and takes about as
// long as the sticker plays, whereas seeking decodes from the previous key frame for every single frame, which can take over 100 ms each.
// Returns null when it doesn't work out: playback isn't allowed, gets interrupted, or the device is too slow to keep up.
async function grabByPlaying(video: HTMLVideoElement, grabber: FrameGrabber, plan: VideoPlan): Promise<Frame[] | null> {
  if (!('requestVideoFrameCallback' in video)) {
    return null;
  }

  const minInterval = (1000 / plan.maxFps) * FRAME_RATE_TOLERANCE;
  const images: Uint8Array[] = [];
  const times: number[] = [];
  let finished = false;
  let presentedFrames = 0;

  const keep = (time: number) => {
    if (time < plan.outputMs && (times.length === 0 || time - times[times.length - 1] >= minInterval)) {
      images.push(grabber.grab(video));
      times.push(time);
      plan.onProgress(time / plan.outputMs);
    }
  };

  // The first frame is already there; playback may only report the ones after it.
  keep(0);

  await new Promise<void>((resolve) => {
    let stalled: ReturnType<typeof setTimeout>;
    const finish = () => {
      finished = true;
      clearTimeout(stalled);
      resolve();
    };
    const watch = () => {
      clearTimeout(stalled);
      stalled = setTimeout(finish, PLAYBACK_STALL_MS);
    };
    const onFrame = (_now: number, metadata: VideoFrameCallbackMetadata) => {
      if (finished) {
        return;
      }

      const time = (metadata.mediaTime * 1000) / plan.speed;
      if (time >= plan.outputMs) {
        finish();

        return;
      }

      // A jump in this counter means the page was too busy to look at a frame in time. Slow down, so fewer of the next ones are missed.
      const missed = presentedFrames > 0 && metadata.presentedFrames - presentedFrames > 1;
      presentedFrames = metadata.presentedFrames;
      if (missed && time - times[times.length - 1] > minInterval * 1.5) {
        video.playbackRate = Math.max(MIN_PLAYBACK_RATE, video.playbackRate * SLOWDOWN);
      }

      keep(time);
      watch();
      video.requestVideoFrameCallback(onFrame);
    };

    watch();
    video.addEventListener('ended', finish, { once: true });
    video.addEventListener('error', finish, { once: true });
    video.requestVideoFrameCallback(onFrame);
    video.playbackRate = Math.min(MAX_PLAYBACK_RATE, plan.speed);
    video.play().catch(finish);
  });

  video.pause();

  const frames = images.map((image, index) => ({ image, duration: (times[index + 1] ?? plan.outputMs) - times[index] }));
  const longestGap = Math.max(...frames.map((frame) => frame.duration));
  const enough = frames.length >= (plan.outputMs / 1000) * SEEK_FPS * 0.8 && longestGap < 500;

  return enough ? frames : null;
}

async function grabBySeeking(video: HTMLVideoElement, grabber: FrameGrabber, plan: VideoPlan): Promise<Frame[]> {
  const count = Math.max(2, Math.round((plan.outputMs / 1000) * SEEK_FPS));
  const interval = plan.outputMs / count;
  const frames: Frame[] = [];

  for (let index = 0; index < count; index++) {
    await seek(video, (index * interval * plan.speed) / 1000);
    frames.push({ image: grabber.grab(video), duration: interval });
    plan.onProgress(index / count);
  }

  return frames;
}

// Loads a video for the duration of `use`. The element has to be in the page: WebKit doesn't deliver frames of a detached video.
async function withVideo<T>(file: Blob, name: string, use: (video: HTMLVideoElement) => Promise<T>): Promise<T> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.setAttribute('aria-hidden', 'true');
  video.style.cssText = 'position: fixed; top: 0; left: 0; width: 2px; height: 2px; opacity: 0.01; pointer-events: none';
  document.body.append(video);

  try {
    await new Promise<void>((resolve, reject) => {
      video.addEventListener('loadeddata', () => resolve(), { once: true });
      video.addEventListener('error', () => reject(new Error(`failed to decode video: ${name}`)), { once: true });
      video.src = url;
      video.load();
    });

    if (!Number.isFinite(video.duration) || video.duration <= 0 || video.videoWidth === 0) {
      throw new Error(`failed to decode video: ${name}`);
    }

    return await use(video);
  } finally {
    video.remove();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

// Scales source frames to fit exactly inside the sticker; frames smaller than 512 are scaled up. Only the area they cover is kept,
// not the transparent padding around it.
class FrameGrabber {
  private readonly area: Rect;
  private readonly context: CanvasRenderingContext2D;

  constructor(sourceWidth: number, sourceHeight: number) {
    const rect = containRect(sourceWidth, sourceHeight, STICKER_SIZE);
    // Animation frames can only start at even offsets.
    this.area = { ...rect, x: rect.x & ~1, y: rect.y & ~1 };
    this.context = context2d(createCanvas(rect.width, rect.height), true);
    this.context.imageSmoothingQuality = 'high';
  }

  get maxFrames(): number {
    return Math.floor(ANIMATED_STICKER_MAX_PIXELS / (this.area.width * this.area.height));
  }

  grab(source: CanvasImageSource): Uint8Array {
    const { width, height } = this.area;
    this.context.clearRect(0, 0, width, height);
    this.context.drawImage(source, 0, 0, width, height);

    return canvasToRgba(this.context.canvas);
  }

  clip(frames: Frame[]): Clip {
    return { ...this.area, frames };
  }
}

function isGif(bytes: Uint8Array): boolean {
  return bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46;
}

function parseGif(bytes: Uint8Array): ParsedGif {
  return parseGIF(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
}

// A GIF file also has blocks without an image, such as the loop count.
function gifImages(gif: ParsedGif): GifFrame[] {
  return gif.frames.filter((frame): frame is GifFrame => 'image' in frame && !!frame.image);
}

// Milliseconds each frame is shown. Browsers play frames with a duration of 0 or 10 ms at 100 ms; use the same convention here.
function gifDelays(gif: ParsedGif): number[] {
  return gifImages(gif).map((frame) => {
    const delay = (frame.gce?.delay ?? 0) * 10;

    return delay > 10 ? delay : 100;
  });
}

// Yields the full image after each frame. A GIF frame is only a patch on the canvas, so they are composited according to the disposal method.
// The canvas is reused: copy what you need before asking for the next frame.
function* renderGif(gif: ParsedGif): Generator<HTMLCanvasElement> {
  const { width, height } = gif.lsd;
  const canvas = createCanvas(width, height);
  const context = context2d(canvas, true);
  const patchCanvas = createCanvas(1, 1);
  const patchContext = context2d(patchCanvas);

  for (const frame of gifImages(gif)) {
    const patch = decompressFrame(frame, gif.gct, true);
    const { left, top, width: patchWidth, height: patchHeight } = patch.dims;
    const beforePatch = patch.disposalType === 3 ? context.getImageData(0, 0, width, height) : null;

    patchCanvas.width = patchWidth;
    patchCanvas.height = patchHeight;
    patchContext.putImageData(new ImageData(new Uint8ClampedArray(patch.patch), patchWidth, patchHeight), 0, 0);
    context.drawImage(patchCanvas, left, top);

    yield canvas;

    if (patch.disposalType === 2) {
      context.clearRect(left, top, patchWidth, patchHeight);
    } else if (beforePatch) {
      context.putImageData(beforePatch, 0, 0);
    }
  }
}

function seek(video: HTMLVideoElement, time: number): Promise<void> {
  // When the target time equals the current frame (e.g. the first frame at time=0), setting currentTime does not fire seeked on some WebViews,
  // so return the frame that is already ready to avoid hanging forever.
  if (Math.abs(video.currentTime - time) < 1e-3) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    video.addEventListener('seeked', () => resolve(), { once: true });
    video.addEventListener('error', () => reject(new Error('failed to seek video')), { once: true });
    video.currentTime = time;
  });
}

function percentage(done: number, total: number): number {
  return Math.min(100, Math.round((done / total) * 100));
}
