/* Helpers for the tests of the PDF documents: the assets from the disk and a look into the finished file. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PdfAssets } from '@/lib/pdf/pdfDocument';

const base64 = (...path: string[]) => readFileSync(join(process.cwd(), ...path)).toString('base64');

export function pdfAssets(): PdfAssets {
  const font = (folder: string, file: string) => base64('node_modules/@expo-google-fonts/roboto', folder, file);
  return {
    regular: font('400Regular', 'Roboto_400Regular.ttf'),
    medium: font('500Medium', 'Roboto_500Medium.ttf'),
    bold: font('700Bold', 'Roboto_700Bold.ttf'),
    logo: base64('src/lib/pdf/lampyris-logo.png'),
  };
}

/** Checks that [blob] is a whole PDF; with PDF_OUT=<folder> it is also written there as [name].pdf to look at. */
export async function openPdf(blob: Blob, name: string): Promise<{ pages: number; bytes: number }> {
  const bytes = Buffer.from(await blob.arrayBuffer());
  const raw = bytes.toString('latin1');
  if (!raw.startsWith('%PDF-') || !raw.trimEnd().endsWith('%%EOF')) throw new Error('Not a PDF');
  if (process.env.PDF_OUT) {
    mkdirSync(process.env.PDF_OUT, { recursive: true });
    writeFileSync(join(process.env.PDF_OUT, `${name}.pdf`), bytes);
  }
  return { pages: (raw.match(/\/Type \/Page\b/g) ?? []).length, bytes: bytes.length };
}
