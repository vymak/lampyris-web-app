/* Fonts and the logo of the PDF documents, loaded only when one is made. Roboto: the app's font, Apache 2.0 / OFL. */
import regularUrl from '@expo-google-fonts/roboto/400Regular/Roboto_400Regular.ttf?url';
import mediumUrl from '@expo-google-fonts/roboto/500Medium/Roboto_500Medium.ttf?url';
import boldUrl from '@expo-google-fonts/roboto/700Bold/Roboto_700Bold.ttf?url';
import logoUrl from './lampyris-logo.png?url';
import type { PdfAssets } from './pdfDocument';

async function base64(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export async function loadPdfAssets(): Promise<PdfAssets> {
  const [regular, medium, bold, logo] = await Promise.all([regularUrl, mediumUrl, boldUrl, logoUrl].map(base64));
  return { regular, medium, bold, logo };
}
