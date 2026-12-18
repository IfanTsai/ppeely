// Marks the user keeps on WhatsApp's sent and received stickers in the sticker library, stored in Capacitor Preferences:
// which months have been gone through, and which stickers have already been picked for a sticker pack.
// Stickers are named by file name rather than by content:// URI, because the URI changes when the user grants access to the folder again.
import { Preferences } from '@capacitor/preferences';
import type { LibraryMarks } from './stickerMonths';

const KEY = 'libraryMarks';

let current: LibraryMarks | null = null;

export async function loadLibraryMarks(): Promise<LibraryMarks> {
  if (current) {
    return current;
  }

  const { value } = await Preferences.get({ key: KEY });
  current = parseMarks(value);

  return current;
}

export async function saveLibraryMarks(marks: LibraryMarks): Promise<void> {
  current = marks;
  await Preferences.set({ key: KEY, value: JSON.stringify(marks) });
}

function parseMarks(value: string | null): LibraryMarks {
  const empty: LibraryMarks = { reviewed: {}, used: [] };
  if (!value) {
    return empty;
  }

  try {
    const parsed = JSON.parse(value) as Partial<LibraryMarks>;

    return {
      reviewed: parsed.reviewed && typeof parsed.reviewed === 'object' ? parsed.reviewed : {},
      used: Array.isArray(parsed.used) ? parsed.used : [],
    };
  } catch {
    return empty;
  }
}
