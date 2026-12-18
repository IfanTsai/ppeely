import { describe, expect, it } from 'vitest';
import type { LibrarySticker } from './native';
import { groupByMonth } from './stickerMonths';

function sticker(name: string, lastModified = 0): LibrarySticker {
  return { uri: `content://stickers/${name}`, name, lastModified, size: 1000 };
}

const names = (stickers: LibrarySticker[]) => stickers.map((item) => item.name);

describe('groupByMonth', () => {
  it('groups by the day in the file name, newest month first', () => {
    const months = groupByMonth([
      sticker('STK-20261102-WA0001.webp'),
      sticker('STK-20261215-WA0003.webp'),
      sticker('STK-20261130-WA0007.webp'),
      sticker('STK-20251231-WA0001.webp'),
    ]);

    expect(months.map((month) => [month.key, month.year, month.month])).toEqual([
      ['2026-12', 2026, 12],
      ['2026-11', 2026, 11],
      ['2025-12', 2025, 12],
    ]);
    expect(names(months[1].stickers)).toEqual(['STK-20261130-WA0007.webp', 'STK-20261102-WA0001.webp']);
  });

  it('orders stickers of the same day by WhatsApp counter, then by modification time', () => {
    const months = groupByMonth([
      sticker('STK-20261115-WA0002.webp', 5),
      sticker('STK-20261115-WA0010.webp', 1),
      sticker('STK-20261115-WA0002 (1).webp', 9),
    ]);

    expect(names(months[0].stickers)).toEqual(['STK-20261115-WA0010.webp', 'STK-20261115-WA0002 (1).webp', 'STK-20261115-WA0002.webp']);
  });

  it('dates stickers without a dated name by their modification time', () => {
    const october = new Date(2026, 9, 20, 12).getTime();
    const months = groupByMonth([sticker('Ab3dEf.webp', october), sticker('STK-20261005-WA0001.webp')]);

    expect(months).toHaveLength(1);
    expect(months[0].key).toBe('2026-10');
    expect(names(months[0].stickers)).toEqual(['Ab3dEf.webp', 'STK-20261005-WA0001.webp']);
  });

  it('falls back to the modification time when the date in the name is not a real day', () => {
    const march = new Date(2026, 2, 1, 12).getTime();
    const months = groupByMonth([sticker('STK-20261341-WA0001.webp', march)]);

    expect(months[0].key).toBe('2026-03');
  });

  it('returns no months for no stickers', () => {
    expect(groupByMonth([])).toEqual([]);
  });
});
