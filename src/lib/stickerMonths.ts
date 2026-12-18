// Groups WhatsApp's sent and received stickers by the month they were sent or received, newest first, and applies the user's marks.
// WhatsApp names these files STK-YYYYMMDD-WAnnnn.webp: the day the sticker was saved on this device and a counter within that day.
// The day in the name is preferred over the file's modification time, which a restore from a backup or a move to a new phone resets.
// A sticker saved more than once (equal digests) is shown once, at its newest copy; the marks of every copy count for it.
import type { LibrarySticker } from './native';

const STICKER_NAME = /^STK-(\d{4})(\d{2})(\d{2})-WA(\d+)/i;

// Where a sticker sits in time: the day as YYYYMMDD, WhatsApp's counter within the day (0 when the name has none), and the modification time.
export type StickerPosition = [day: number, sequence: number, lastModified: number];

export interface LibraryMarks {
  // Per month (YYYY-MM): the position of the month's newest sticker when the user marked the month as reviewed.
  // Stickers of the month up to that position count as reviewed; stickers that arrive later do not.
  reviewed: Record<string, StickerPosition>;
  // File names of the stickers picked from the library.
  used: string[];
}

export interface StickerEntry {
  // The newest copy of the sticker, the one shown and picked.
  sticker: LibrarySticker;
  reviewed: boolean;
  used: boolean;
}

export interface StickerMonth {
  // Year and month as YYYY-MM, unique in the list.
  key: string;
  year: number;
  // 1 to 12.
  month: number;
  entries: StickerEntry[];
  // Position of the month's newest sticker, hidden copies included: marking the month as reviewed records it.
  newest: StickerPosition;
  // Whether the user has marked the month as reviewed; stickers that arrived since then are counted in `unreviewed`.
  marked: boolean;
  unreviewed: number;
}

interface DatedSticker {
  sticker: LibrarySticker;
  monthKey: string;
  year: number;
  month: number;
  position: StickerPosition;
}

export function buildMonths(stickers: readonly LibrarySticker[], marks: LibraryMarks): StickerMonth[] {
  const dated = stickers.map(dateSticker).sort((a, b) => comparePositions(b.position, a.position));
  const copies = copiesByDigest(dated);
  const used = new Set(marks.used);

  const months: StickerMonth[] = [];
  for (const item of dated) {
    let current = months[months.length - 1];
    if (current?.key !== item.monthKey) {
      // The list is sorted newest first, so the first sticker of a month is its newest, whether or not it is a hidden copy.
      current = {
        key: item.monthKey,
        year: item.year,
        month: item.month,
        entries: [],
        newest: item.position,
        marked: item.monthKey in marks.reviewed,
        unreviewed: 0,
      };
      months.push(current);
    }

    const group = item.sticker.digest ? copies.get(item.sticker.digest) : undefined;
    if (group && group[0] !== item) {
      continue;
    }

    const all = group ?? [item];
    const reviewed = all.some((copy) => isReviewed(copy, marks));
    current.entries.push({ sticker: item.sticker, reviewed, used: all.some((copy) => used.has(copy.sticker.name)) });
    if (!reviewed) {
      current.unreviewed++;
    }
  }

  // A month whose stickers are all copies of newer ones has nothing to show.
  return months.filter((month) => month.entries.length > 0);
}

// Every copy of a sticker, newest first.
function copiesByDigest(dated: readonly DatedSticker[]): Map<string, DatedSticker[]> {
  const copies = new Map<string, DatedSticker[]>();
  for (const item of dated) {
    const digest = item.sticker.digest;
    if (!digest) {
      continue;
    }

    const group = copies.get(digest);
    if (group) {
      group.push(item);
    } else {
      copies.set(digest, [item]);
    }
  }

  return copies;
}

function isReviewed(item: DatedSticker, marks: LibraryMarks): boolean {
  const mark = marks.reviewed[item.monthKey];

  return mark !== undefined && comparePositions(item.position, mark) <= 0;
}

function dateSticker(sticker: LibrarySticker): DatedSticker {
  const match = STICKER_NAME.exec(sticker.name);
  if (match) {
    const [year, month, day, sequence] = match.slice(1).map(Number);
    if (isRealDay(year, month, day)) {
      return datedAt(sticker, year, month, day, sequence);
    }
  }

  const modified = new Date(sticker.lastModified);

  return datedAt(sticker, modified.getFullYear(), modified.getMonth() + 1, modified.getDate(), 0);
}

function datedAt(sticker: LibrarySticker, year: number, month: number, day: number, sequence: number): DatedSticker {
  return {
    sticker,
    monthKey: `${year}-${String(month).padStart(2, '0')}`,
    year,
    month,
    position: [year * 10000 + month * 100 + day, sequence, sticker.lastModified],
  };
}

function isRealDay(year: number, month: number, day: number): boolean {
  const date = new Date(year, month - 1, day);

  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
}

function comparePositions(a: StickerPosition, b: StickerPosition): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}
