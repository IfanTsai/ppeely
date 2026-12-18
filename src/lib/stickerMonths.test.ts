import { describe, expect, it } from 'vitest';
import type { LibrarySticker } from './native';
import { buildMonths, type LibraryMarks, type StickerMonth } from './stickerMonths';

const noMarks: LibraryMarks = { reviewed: {}, used: [] };

function sticker(name: string, { lastModified = 0, digest }: { lastModified?: number; digest?: string } = {}): LibrarySticker {
  return { uri: `content://stickers/${name}`, name, lastModified, digest };
}

const names = (month: StickerMonth) => month.entries.map((entry) => entry.sticker.name);

describe('buildMonths', () => {
  it('groups by the day in the file name, newest month first', () => {
    const months = buildMonths(
      [
        sticker('STK-20261102-WA0001.webp'),
        sticker('STK-20261215-WA0003.webp'),
        sticker('STK-20261130-WA0007.webp'),
        sticker('STK-20251231-WA0001.webp'),
      ],
      noMarks,
    );

    expect(months.map((month) => [month.key, month.year, month.month])).toEqual([
      ['2026-12', 2026, 12],
      ['2026-11', 2026, 11],
      ['2025-12', 2025, 12],
    ]);
    expect(names(months[1])).toEqual(['STK-20261130-WA0007.webp', 'STK-20261102-WA0001.webp']);
  });

  it('orders stickers of the same day by WhatsApp counter, then by modification time', () => {
    const months = buildMonths(
      [
        sticker('STK-20261115-WA0002.webp', { lastModified: 5 }),
        sticker('STK-20261115-WA0010.webp', { lastModified: 1 }),
        sticker('STK-20261115-WA0002 (1).webp', { lastModified: 9 }),
      ],
      noMarks,
    );

    expect(names(months[0])).toEqual(['STK-20261115-WA0010.webp', 'STK-20261115-WA0002 (1).webp', 'STK-20261115-WA0002.webp']);
  });

  it('dates stickers without a dated name by their modification time', () => {
    const october = new Date(2026, 9, 20, 12).getTime();
    const months = buildMonths([sticker('Ab3dEf.webp', { lastModified: october }), sticker('STK-20261005-WA0001.webp')], noMarks);

    expect(months).toHaveLength(1);
    expect(months[0].key).toBe('2026-10');
    expect(names(months[0])).toEqual(['Ab3dEf.webp', 'STK-20261005-WA0001.webp']);
  });

  it('falls back to the modification time when the date in the name is not a real day', () => {
    const march = new Date(2026, 2, 1, 12).getTime();
    const months = buildMonths([sticker('STK-20261341-WA0001.webp', { lastModified: march })], noMarks);

    expect(months[0].key).toBe('2026-03');
  });

  it('returns no months for no stickers', () => {
    expect(buildMonths([], noMarks)).toEqual([]);
  });

  it('counts the stickers of a reviewed month up to the mark as reviewed, and later ones as new', () => {
    const before = buildMonths([sticker('STK-20261103-WA0001.webp'), sticker('STK-20261110-WA0002.webp')], noMarks);
    const marks: LibraryMarks = { reviewed: { '2026-11': before[0].newest }, used: [] };

    const after = buildMonths(
      [sticker('STK-20261103-WA0001.webp'), sticker('STK-20261110-WA0002.webp'), sticker('STK-20261110-WA0005.webp'), sticker('STK-20261201-WA0001.webp')],
      marks,
    );

    expect(after.map((month) => [month.key, month.marked, month.unreviewed])).toEqual([
      ['2026-12', false, 1],
      ['2026-11', true, 1],
    ]);
    expect(after[1].entries.map((entry) => [entry.sticker.name, entry.reviewed])).toEqual([
      ['STK-20261110-WA0005.webp', false],
      ['STK-20261110-WA0002.webp', true],
      ['STK-20261103-WA0001.webp', true],
    ]);
  });

  it('marks the stickers picked before as used', () => {
    const months = buildMonths([sticker('STK-20261103-WA0001.webp'), sticker('STK-20261104-WA0001.webp')], {
      reviewed: {},
      used: ['STK-20261103-WA0001.webp'],
    });

    expect(months[0].entries.map((entry) => entry.used)).toEqual([false, true]);
  });

  it('shows a sticker saved more than once at its newest copy only', () => {
    const months = buildMonths(
      [
        sticker('STK-20261005-WA0001.webp', { digest: 'cat' }),
        sticker('STK-20261120-WA0003.webp', { digest: 'cat' }),
        sticker('STK-20261121-WA0001.webp', { digest: 'dog' }),
        sticker('STK-20261122-WA0001.webp'),
      ],
      noMarks,
    );

    // October only held an older copy of the cat, so it has nothing left to show.
    expect(months.map((month) => month.key)).toEqual(['2026-11']);
    expect(names(months[0])).toEqual(['STK-20261122-WA0001.webp', 'STK-20261121-WA0001.webp', 'STK-20261120-WA0003.webp']);
  });

  it('carries the marks of every copy over to the copy that is shown', () => {
    const stickers = [
      sticker('STK-20261005-WA0001.webp', { digest: 'cat' }),
      sticker('STK-20261006-WA0001.webp', { digest: 'dog' }),
      sticker('STK-20261120-WA0003.webp', { digest: 'cat' }),
      sticker('STK-20261121-WA0001.webp', { digest: 'dog' }),
    ];
    const october = buildMonths(stickers, noMarks).find((month) => month.key === '2026-10');
    expect(october).toBeUndefined();

    const marks: LibraryMarks = { reviewed: { '2026-10': [20261031, 0, 0] }, used: ['STK-20261006-WA0001.webp'] };
    const [november] = buildMonths(stickers, marks);

    expect(november.entries.map((entry) => [entry.sticker.name, entry.reviewed, entry.used])).toEqual([
      ['STK-20261121-WA0001.webp', true, true],
      ['STK-20261120-WA0003.webp', true, false],
    ]);
    expect(november.unreviewed).toBe(0);
  });

  it('records the newest sticker of a month, hidden copies included', () => {
    const months = buildMonths(
      [sticker('STK-20261102-WA0001.webp'), sticker('STK-20261128-WA0004.webp', { digest: 'cat' }), sticker('STK-20261205-WA0001.webp', { digest: 'cat' })],
      noMarks,
    );

    expect(months.find((month) => month.key === '2026-11')?.newest).toEqual([20261128, 4, 0]);
  });
});
