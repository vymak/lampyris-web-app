import { describe, expect, it } from 'vitest';
import {
  dragHasFiles, fileIdentity, filesOf, intakeAttachments, intakeReceipts, isTextTarget, pasteTakesFiles, pastedFileName, previewBlob, sharedIntake, withUsefulName,
} from './fileIntake';

const file = (name: string, type: string, size = 10, lastModified = 1) => new File([new Uint8Array(size)], name, { type, lastModified });

describe('previewBlob', () => {
  it('gives a preview only a type that shows as a picture or a PDF', () => {
    expect(previewBlob(file('uctenka.jpg', 'image/jpeg'), 'uctenka.jpg', 'IMAGE').type).toBe('image/jpeg');
    expect(previewBlob(file('uctenka.PNG', ''), 'uctenka.PNG', 'IMAGE').type).toBe('image/png');
    expect(previewBlob(file('faktura.pdf', 'application/pdf'), 'faktura.pdf', 'PDF').type).toBe('application/pdf');
    // A shared file names its own type: a page called .pdf without one must not open as a page.
    expect(previewBlob(file('stranka.pdf', ''), 'stranka.pdf', 'PDF').type).toBe('application/pdf');
    expect(previewBlob(file('stranka.pdf', 'text/html'), 'stranka.pdf', 'PDF').type).toBe('application/pdf');
    // A picture the browser cannot show inline is downloaded when opened in a tab.
    expect(previewBlob(file('foto.heic', 'image/heic'), 'foto.heic', 'IMAGE').type).toBe('application/octet-stream');
  });
});

describe('intakeReceipts', () => {
  it('takes images and PDFs once and says why others are left out', () => {
    const photo = file('uctenka.jpg', 'image/jpeg');
    const { accepted, rejected } = intakeReceipts([
      photo,
      file('faktura.pdf', 'application/pdf'),
      file('heic-bez-typu.HEIC', ''),
      file('poznamka.txt', 'text/plain'),
      file('prazdny.png', 'image/png', 0),
      file('obrovsky.png', 'image/png', 21 * 1024 * 1024),
      file('vektor.svg', 'image/svg+xml'),
      file('uctenka.jpg', 'image/jpeg'),
    ]);
    expect(accepted.map((a) => [a.file.name, a.kind])).toEqual([
      ['uctenka.jpg', 'IMAGE'],
      ['faktura.pdf', 'PDF'],
      ['heic-bez-typu.HEIC', 'IMAGE'],
    ]);
    expect(rejected).toEqual([
      { name: 'poznamka.txt', reason: 'type' },
      { name: 'prazdny.png', reason: 'empty' },
      { name: 'obrovsky.png', reason: 'size' },
      { name: 'vektor.svg', reason: 'type' },
      { name: 'uctenka.jpg', reason: 'duplicate' },
    ]);
  });

  it('knows the files already in the batch', () => {
    const photo = file('a.png', 'image/png');
    const { accepted, rejected } = intakeReceipts([photo], new Set([fileIdentity(photo)]));
    expect(accepted).toEqual([]);
    expect(rejected[0].reason).toBe('duplicate');
  });
});

describe('intakeAttachments', () => {
  it('takes what Firefly III accepts', () => {
    const { accepted, rejected } = intakeAttachments([file('a.pdf', 'application/pdf'), file('b.exe', 'application/x-msdownload'), file('c.bin', '')]);
    expect(accepted.map((f) => f.name)).toEqual(['a.pdf', 'c.bin']);
    expect(rejected).toEqual([{ name: 'b.exe', reason: 'type' }]);
  });
});

describe('pasted files', () => {
  it('names a pasted screenshot by the time', () => {
    const at = new Date(2026, 11, 15, 14, 30, 5);
    expect(pastedFileName('image/png', at)).toBe('obrazek-20261215-143005.png');
    expect(pastedFileName('application/pdf', at)).toBe('obrazek-20261215-143005.pdf');
    expect(withUsefulName(file('image.png', 'image/png'), at).name).toBe('obrazek-20261215-143005.png');
    const named = file('uctenka-lidl.jpg', 'image/jpeg');
    expect(withUsefulName(named, at)).toBe(named);
  });

  it('leaves a text paste into a field alone', () => {
    const input = { tagName: 'INPUT', type: 'text' };
    expect(pasteTakesFiles(1, true, input)).toBe(false);
    expect(pasteTakesFiles(1, false, input)).toBe(true);
    expect(pasteTakesFiles(1, true, { tagName: 'BODY' })).toBe(true);
    expect(pasteTakesFiles(0, false, { tagName: 'BODY' })).toBe(false);
    expect(pasteTakesFiles(1, true, { tagName: 'TEXTAREA' })).toBe(false);
    expect(pasteTakesFiles(1, true, { tagName: 'DIV', isContentEditable: true })).toBe(false);
    expect(isTextTarget({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
    expect(isTextTarget({ tagName: 'INPUT', type: 'text', readOnly: true })).toBe(false);
  });

  it('reads files from a drop or a paste', () => {
    const a = file('a.png', 'image/png');
    expect(filesOf({ files: [a] as unknown as FileList, items: [] as unknown as DataTransferItemList })).toEqual([a]);
    const items = [
      { kind: 'string', getAsFile: () => null },
      { kind: 'file', getAsFile: () => a },
    ];
    expect(filesOf({ files: [] as unknown as FileList, items: items as unknown as DataTransferItemList })).toEqual([a]);
    expect(filesOf(null)).toEqual([]);
    expect(dragHasFiles(['text/plain', 'Files'])).toBe(true);
    expect(dragHasFiles(['text/uri-list'])).toBe(false);
  });
});

describe('sharedIntake', () => {
  it('reports the service worker\'s skipped-file note apart, never as a note of the files', () => {
    const blob = new Blob([new Uint8Array(4)], { type: 'image/jpeg' });
    const note = 'Soubor „scan.pdf“ (31,2 MB) se nepřevzal: největší povolená velikost je 20 MB.';
    const result = sharedIntake([
      { name: 'uctenka.jpg', type: 'image/jpeg', blob, at: 5 },
      { name: 'skipped.txt', type: 'text/plain', blob: new Blob([note], { type: 'text/plain' }), at: 5, text: note },
    ]);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].note).toBe('');
    expect(result.texts).toEqual([]);
    expect(result.skipped).toEqual([note]);
  });

  it('keeps the text of a share with its files and returns text-only shares apart', () => {
    const blob = new Blob([new Uint8Array(4)], { type: 'image/jpeg' });
    // As public/sw.js stores a share: one item per file, then the text as "shared.txt" with `text`.
    const text = (value: string, at: number) => ({ name: 'shared.txt', type: 'text/plain', blob: new Blob([value], { type: 'text/plain' }), at, text: value });
    const result = sharedIntake([
      { name: 'uctenka.jpg', type: 'image/jpeg', blob, at: 1 },
      { name: 'druha.jpg', type: 'image/jpeg', blob, at: 1 },
      text('Nákup v Lidlu', 1),
      text('https://example.com/objednavka/42', 2),
      { name: 'prazdny.jpg', type: 'image/jpeg', blob: new Blob([]), at: 3 },
    ]);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0].files.map((f) => [f.name, f.type])).toEqual([
      ['uctenka.jpg', 'image/jpeg'],
      ['druha.jpg', 'image/jpeg'],
    ]);
    expect(result.groups[0].note).toBe('Nákup v Lidlu');
    expect(result.texts).toEqual(['https://example.com/objednavka/42']);
  });
});
