// Sticker specifications. Limits come from WhatsApp's requirements for third-party sticker packs; the other values are this app's choices.

// Sticker canvas side length, in pixels. WhatsApp requires stickers to be exactly 512×512.
export const STICKER_SIZE = 512;

// Tray icon side length, in pixels. WhatsApp requires the tray icon to be a 96×96 PNG.
export const TRAY_ICON_SIZE = 96;

// Initial encoding quality for static stickers; lowered step by step when the size limit is exceeded.
export const STATIC_STICKER_QUALITY = 70;

// WhatsApp's size limit for static stickers: 100 KB.
export const STATIC_STICKER_MAX_BYTES = 100 * 1024;

// WhatsApp's size limit for animated stickers: 500 KB.
export const ANIMATED_STICKER_MAX_BYTES = 500 * 1024;

// WhatsApp's size limit for the tray icon: 50 KB.
export const TRAY_ICON_MAX_BYTES = 50 * 1024;

// WhatsApp's duration limit for animated stickers: 10 seconds.
export const WHATSAPP_ANIMATION_MAX_MS = 10_000;

// Duration limit for the animated stickers this app encodes, in seconds; leaves a 1-second margin below WhatsApp's limit.
export const ANIMATED_STICKER_MAX_SECONDS = 9;

// Roughly how many decoded pixels of an animation to hold in memory at 4 bytes each: 9 seconds at 30 fps for a square source, more frames
// for sources that fill less of the sticker. WhatsApp itself doesn't limit the number of frames.
export const ANIMATED_STICKER_MAX_PIXELS = 270 * STICKER_SIZE * STICKER_SIZE;

// WhatsApp requires each frame of an animated sticker to be shown for at least 8 ms.
export const ANIMATED_STICKER_MIN_FRAME_MS = 8;

// Allowed number of stickers per sticker pack: WhatsApp requires 3 to 30.
// Sticker packs with fewer than 3 stickers are padded with transparent stickers when handed to WhatsApp or exported.
export const PACK_MAX_STICKERS = 30;
export const PACK_MIN_STICKERS_FOR_WHATSAPP = 3;

// Allowed length of sticker pack name and author, counted in characters after trimming whitespace.
export const PACK_TEXT_MIN_LENGTH = 3;
export const PACK_TEXT_MAX_LENGTH = 30;

// Maximum number of emojis tagged on each sticker. WhatsApp's limit is 3.
export const STICKER_MAX_EMOJIS = 3;

// File extension and MIME type of sticker pack files.
export const PACK_FILE_EXTENSION = '.wastickers';
export const PACK_FILE_MIME = 'application/wastickers';
