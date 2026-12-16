/* Why a sync found nothing (emptyScanText). */
import { describe, expect, it } from 'vitest';
import { emptyScanText } from './emailTexts';

const scan = (searched: number, matched: number, processed: number, otherAttachments: string[] = []) => ({ folderErrors: [], stats: { searched, matched, processed, otherAttachments } });

describe('emptyScanText', () => {
  it('tells the reasons apart', () => {
    const texts = [scan(0, 0, 0), scan(7, 0, 0), scan(7, 2, 2), scan(7, 2, 0), scan(7, 2, 0, ['vypis.pdf'])].map(emptyScanText);
    expect(new Set(texts).size).toBe(5);
    expect(texts[1]).toContain('7');
    expect(texts[4]).toContain('vypis.pdf');
  });

  it('adds nothing without statistics or when the folder failed', () => {
    expect(emptyScanText({ folderErrors: [] })).toBeNull();
    expect(emptyScanText({ ...scan(0, 0, 0), folderErrors: [{ folder: 'X', error: 'folder-missing' }] })).toBeNull();
  });
});
