// Groups WhatsApp's sent and received stickers by the month they were sent or received, newest first.
// WhatsApp names these files STK-YYYYMMDD-WAnnnn.webp: the day the sticker was saved on this device and a counter within that day.
// The day in the name is preferred over the file's modification time, which a restore from a backup or a move to a new phone resets.
import type { LibrarySticker } from './native';

const STICKER_NAME = /^STK-(\d{4})(\d{2})(\d{2})-WA(\d+)/i;

export interface StickerMonth {
  // Year and month as YYYY-MM, unique in the list.
  key: string;
  year: number;
  // 1 to 12.
  month: number;
  stickers: LibrarySticker[];
}

interface DatedSticker {
  sticker: LibrarySticker;
  year: number;
  month: number;
  day: number;
  // WhatsApp's counter within the day; 0 when the name does not carry one.
  sequence: number;
}

export function groupByMonth(stickers: readonly LibrarySticker[]): StickerMonth[] {
  const dated = stickers.map(dateSticker).sort(newestFirst);

  const months: StickerMonth[] = [];
  for (const { sticker, year, month } of dated) {
    const key = `${year}-${String(month).padStart(2, '0')}`;
    let current = months[months.length - 1];
    if (current?.key !== key) {
      current = { key, year, month, stickers: [] };
      months.push(current);
    }

    current.stickers.push(sticker);
  }

  return months;
}

function dateSticker(sticker: LibrarySticker): DatedSticker {
  const match = STICKER_NAME.exec(sticker.name);
  if (match) {
    const [year, month, day, sequence] = match.slice(1).map(Number);
    if (isRealDay(year, month, day)) {
      return { sticker, year, month, day, sequence };
    }
  }

  const modified = new Date(sticker.lastModified);

  return { sticker, year: modified.getFullYear(), month: modified.getMonth() + 1, day: modified.getDate(), sequence: 0 };
}

function isRealDay(year: number, month: number, day: number): boolean {
  const date = new Date(year, month - 1, day);

  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function newestFirst(a: DatedSticker, b: DatedSticker): number {
  return b.year - a.year || b.month - a.month || b.day - a.day || b.sequence - a.sequence || b.sticker.lastModified - a.sticker.lastModified;
}
