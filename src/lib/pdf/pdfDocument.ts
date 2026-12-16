/*
 * The layout kit of the app's PDF documents (A4, vector, selectable text): a dark title band with the Lampyris logo,
 * cards, bars, tables that continue on the next page with their header, and page numbers. Light pages, so they can be
 * printed. Sizes are in points, y grows down. The colours are the app's (theme.css: dark scheme in the band, light
 * scheme on the page).
 */
import { jsPDF } from 'jspdf';
import { t } from '@/i18n/i18n';

/** Base64 of the files. */
export interface PdfAssets {
  regular: string;
  medium: string;
  bold: string;
  logo: string;
}

export const COLORS = {
  ink: '#081e26',
  dim: '#4f6c75',
  line: '#d5e3e7',
  soft: '#f1f7f8',
  track: '#e2edf0',
  band: '#081e26',
  bandLine: '#1f4a5a',
  onBand: '#e0f7fa',
  onBandDim: '#8fb5be',
  cyan: '#00d4b2',
  amber: '#ffd000',
  income: '#00855a',
  expense: '#c8372f',
  warning: '#b57b00',
  primary: '#078e7d',
  chart: ['#078e7d', '#ae7c02', '#c34189', '#d16100', '#6e44bc', '#218b30', '#1467c2', '#cc3336'],
  other: '#6a848c',
} as const;

export type Weight = 'regular' | 'medium' | 'bold';
export type Align = 'left' | 'right' | 'center';

export interface TextStyle {
  size?: number;
  weight?: Weight;
  color?: string;
  align?: Align;
  /** Cut with "…" to this width. */
  max?: number;
}

export interface PdfColumn {
  title: string;
  /** Share of the width. */
  width: number;
  align?: Align;
}

export interface PdfCell {
  text: string;
  /** Second, dimmed line. */
  sub?: string | null;
  color?: string;
  weight?: Weight;
}

const MARGIN = 40;
const FOOTER = 44;
/** Baseline of a line of text from its top, as a share of the font size. */
const ASCENT = 0.93;

/** Characters Roboto does not have (emoji, pictograms) would print as boxes. */
export const printable = (text: string) => text.replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}]/gu, '').replace(/\s*\n\s*/g, ' ').replace(/ {2,}/g, ' ').trim() || (text.trim() ? '–' : '');

export class PdfDocument {
  readonly doc: jsPDF;
  readonly width: number;
  readonly height: number;
  readonly left = MARGIN;
  readonly right: number;
  readonly inner: number;
  /** Where the next block starts. */
  y = 0;

  constructor(
    private readonly assets: PdfAssets,
    private readonly title: string,
    private readonly subtitle: string,
    language: string,
  ) {
    this.doc = new jsPDF({ unit: 'pt', format: 'a4', compress: true, putOnlyUsedFonts: true });
    for (const weight of ['regular', 'medium', 'bold'] as const) {
      this.doc.addFileToVFS(`Roboto-${weight}.ttf`, assets[weight]);
      this.doc.addFont(`Roboto-${weight}.ttf`, 'Roboto', weight, undefined, 'Identity-H');
    }
    this.doc.setProperties({ title: `${title} · ${subtitle}`, creator: 'Lampyris', author: 'Lampyris' });
    this.doc.setLanguage(language === 'cs' ? 'cs' : 'en');
    this.width = this.doc.internal.pageSize.getWidth();
    this.height = this.doc.internal.pageSize.getHeight();
    this.right = this.width - MARGIN;
    this.inner = this.width - 2 * MARGIN;
  }

  private font(size: number, weight: Weight) {
    this.doc.setFont('Roboto', weight);
    this.doc.setFontSize(size);
  }

  measure(text: string, size: number, weight: Weight = 'regular'): number {
    this.font(size, weight);
    return this.doc.getTextWidth(text);
  }

  /** [text] cut with "…" to [max] points. */
  fit(text: string, max: number, size: number, weight: Weight = 'regular'): string {
    if (this.measure(text, size, weight) <= max) return text;
    const chars = [...text];
    let low = 0;
    let high = chars.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (this.measure(`${chars.slice(0, mid).join('').trimEnd()}…`, size, weight) <= max) low = mid;
      else high = mid - 1;
    }
    return `${chars.slice(0, low).join('').trimEnd()}…`;
  }

  /** One line of text with its top at [y]. Returns its width. */
  text(raw: string, x: number, y: number, { size = 9, weight = 'regular', color = COLORS.ink, align = 'left', max }: TextStyle = {}): number {
    const clean = printable(raw);
    const text = max === undefined ? clean : this.fit(clean, max, size, weight);
    const width = this.measure(text, size, weight);
    this.doc.setTextColor(color);
    this.doc.text(text, align === 'right' ? x - width : align === 'center' ? x - width / 2 : x, y + size * ASCENT);
    return width;
  }

  /** The largest size from [size] down to [min] at which [text] fits into [max]. */
  sizeToFit(text: string, max: number, size: number, min: number, weight: Weight): number {
    let s = size;
    while (s > min && this.measure(text, s, weight) > max) s -= 0.5;
    return s;
  }

  box(x: number, y: number, w: number, h: number, options: { fill?: string; stroke?: string; radius?: number }) {
    if (w <= 0 || h <= 0) return;
    if (options.fill) this.doc.setFillColor(options.fill);
    if (options.stroke) {
      this.doc.setDrawColor(options.stroke);
      this.doc.setLineWidth(0.75);
    }
    const style = options.fill && options.stroke ? 'FD' : options.fill ? 'F' : 'S';
    const r = Math.min(options.radius ?? 0, w / 2, h / 2);
    if (r > 0) this.doc.roundedRect(x, y, w, h, r, r, style);
    else this.doc.rect(x, y, w, h, style);
  }

  line(x1: number, y1: number, x2: number, y2: number, color: string = COLORS.line, width = 0.75) {
    this.doc.setDrawColor(color);
    this.doc.setLineWidth(width);
    this.doc.line(x1, y1, x2, y2);
  }

  /** A horizontal bar of [fraction] (0..1) on a track. */
  bar(x: number, y: number, w: number, h: number, fraction: number, color: string) {
    this.box(x, y, w, h, { fill: COLORS.track, radius: h / 2 });
    const f = Math.max(0, Math.min(1, fraction));
    if (f > 0) this.box(x, y, Math.max(h, w * f), h, { fill: color, radius: h / 2 });
  }

  private hexagon(cx: number, cy: number, r: number) {
    const points = Array.from({ length: 6 }, (_, i) => [cx + r * Math.sin((i * Math.PI) / 3), cy - r * Math.cos((i * Math.PI) / 3)]);
    points.forEach(([x, y], i) => {
      const [nx, ny] = points[(i + 1) % 6];
      this.line(x, y, nx, ny, COLORS.bandLine, 0.8);
    });
  }

  /** The title band of the first page. [facts]: short lines at the right. */
  titleBand(facts: string[]) {
    const h = 128;
    this.box(0, 0, this.width, h, { fill: COLORS.band });
    // The hexagon of the app icon around the firefly; what reaches over the band is covered by the page below.
    this.hexagon(MARGIN + 44, h / 2, 60);
    this.hexagon(MARGIN + 44, h / 2, 51);
    this.box(0, h, this.width, 14, { fill: '#ffffff' });
    this.box(0, h, this.width, 2.5, { fill: COLORS.cyan });
    this.doc.addImage(`data:image/png;base64,${this.assets.logo}`, 'PNG', MARGIN, h / 2 - 44, 88, 88, 'logo', 'SLOW');
    const x = MARGIN + 116;
    this.text('LAMPYRIS', x, 30, { size: 9, weight: 'bold', color: COLORS.cyan });
    this.text(this.title, x, 45, { size: 24, weight: 'bold', color: COLORS.onBand, max: this.right - x });
    this.text(this.subtitle, x, 78, { size: 12, weight: 'medium', color: COLORS.amber, max: (this.right - x) * 0.62 });
    facts.forEach((fact, i) => this.text(fact, this.right, 78 + i * 13 - (facts.length - 1) * 6.5 + 4, { size: 8.5, color: COLORS.onBandDim, align: 'right', max: (this.right - x) * 0.36 }));
    this.y = h + 24;
  }

  /** Starts a new page unless [h] points still fit. */
  ensure(h: number) {
    if (this.y + h <= this.height - FOOTER) return;
    this.newPage();
  }

  newPage() {
    this.doc.addPage();
    this.box(0, 0, this.width, 34, { fill: COLORS.band });
    this.box(0, 34, this.width, 1.5, { fill: COLORS.cyan });
    this.doc.addImage(`data:image/png;base64,${this.assets.logo}`, 'PNG', MARGIN - 3, 4, 26, 26, 'logo', 'SLOW');
    this.text(this.title, MARGIN + 30, 12, { size: 9.5, weight: 'bold', color: COLORS.onBand, max: this.inner * 0.5 });
    this.text(this.subtitle, this.right, 12, { size: 9, color: COLORS.onBandDim, align: 'right', max: this.inner * 0.4 });
    this.y = 56;
  }

  /** A section title; [keep]: points that must follow it on the same page. */
  section(title: string, keep = 60, note?: string) {
    this.ensure(26 + keep);
    this.box(this.left, this.y + 1, 3, 13, { fill: COLORS.cyan, radius: 1.5 });
    const w = this.text(title, this.left + 10, this.y, { size: 13, weight: 'bold' });
    if (note) this.text(note, this.right, this.y + 4, { size: 8, color: COLORS.dim, align: 'right', max: this.inner - w - 30 });
    this.y += 26;
  }

  /** Key figures side by side. */
  figures(items: { label: string; value: string; sub?: string | null; color?: string }[]) {
    const gap = 10;
    const h = 66;
    this.ensure(h);
    const w = (this.inner - gap * (items.length - 1)) / items.length;
    items.forEach((item, i) => {
      const x = this.left + i * (w + gap);
      this.box(x, this.y, w, h, { fill: COLORS.soft, stroke: COLORS.line, radius: 8 });
      this.text(item.label, x + 10, this.y + 10, { size: 8, weight: 'medium', color: COLORS.dim, max: w - 20 });
      const size = this.sizeToFit(item.value, w - 20, 14.5, 8, 'bold');
      this.text(item.value, x + 10, this.y + 26 + (14.5 - size) / 2, { size, weight: 'bold', color: item.color });
      if (item.sub) this.text(item.sub, x + 10, this.y + 48, { size: 7.5, color: COLORS.dim, max: w - 20 });
    });
    this.y += h + 22;
  }

  /** A table over the whole width; its header repeats on every page. */
  table(columns: PdfColumn[], rows: PdfCell[][], options: { footer?: PdfCell[] } = {}) {
    const total = columns.reduce((s, c) => s + c.width, 0);
    const widths = columns.map((c) => (c.width / total) * this.inner);
    const xs = widths.map((_, i) => this.left + widths.slice(0, i).reduce((s, w) => s + w, 0));
    const pad = 6;
    const cell = (c: PdfCell, i: number, y: number, size: number, style: TextStyle) => {
      const align = columns[i].align ?? 'left';
      this.text(c.text, align === 'right' ? xs[i] + widths[i] - pad : xs[i] + pad, y, { size, align, max: widths[i] - 2 * pad, color: c.color, weight: c.weight, ...style });
    };
    const header = () => {
      this.box(this.left, this.y, this.inner, 20, { fill: COLORS.track, radius: 4 });
      columns.forEach((c, i) => cell({ text: c.title }, i, this.y + 6, 7.5, { weight: 'bold', color: COLORS.dim }));
      this.y += 22;
    };
    this.ensure(22 + 30);
    header();
    rows.forEach((row) => {
      const h = row.some((c) => c.sub) ? 28 : 19;
      if (this.y + h > this.height - FOOTER) {
        this.newPage();
        header();
      }
      row.forEach((c, i) => {
        cell(c, i, this.y + 5, 8.5, {});
        if (c.sub) cell({ text: c.sub }, i, this.y + 16, 7.5, { color: COLORS.dim });
      });
      this.y += h;
      this.line(this.left, this.y, this.right, this.y, COLORS.line, 0.5);
    });
    if (options.footer) {
      this.ensure(22);
      options.footer.forEach((c, i) => cell(c, i, this.y + 6, 9, { weight: 'bold', color: c.color }));
      this.y += 22;
    }
    this.y += 18;
  }

  /** Page numbers on every page, then the file. */
  finish(): Blob {
    const pages = this.doc.getNumberOfPages();
    for (let page = 1; page <= pages; page++) {
      this.doc.setPage(page);
      const y = this.height - 28;
      this.line(this.left, y - 6, this.right, y - 6);
      this.text(t('web_pdf_footer'), this.left, y, { size: 7.5, color: COLORS.dim });
      this.text(t('web_pdf_page', page, pages), this.right, y, { size: 7.5, color: COLORS.dim, align: 'right' });
    }
    return this.doc.output('blob');
  }
}

/** Offers [blob] as a download named [name]. */
export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
