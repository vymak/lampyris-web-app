/*
 * The light Markdown the chat model is asked to write (Android: ui/chat/ChatMarkdown.kt): `**bold**` / `__bold__`,
 * `*italic*`, `` `code` `` (backticks dropped), "- " / "* " / "+ " bullets (shown as "•"), numbered lists kept as they
 * are, and "#" headings (shown as a bold line). Anything else stays plain text; unmatched markers are kept literally.
 *
 * Amounts stay on one line: the spaces between digit groups ("149 391,20") and before a currency or percent sign
 * ("391,20 Kč", "12 EUR", "45 %") become no-break spaces, as in the rest of the app.
 *
 * The result is plain data (lines of styled spans); ChatMarkdown.tsx renders it. No HTML is ever produced from the
 * model's text.
 */
import { NBSP } from '@/format/money';

export interface MdSpan {
  text: string;
  bold?: boolean;
  italic?: boolean;
}

/** One line of the answer as styled spans; the lines are joined with line breaks. */
export type MdLine = MdSpan[];

interface Style {
  bold: boolean;
  italic: boolean;
}

const PLAIN: Style = { bold: false, italic: false };

const HEADING = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
const BULLET = /^(\s*)[-*+]\s+(.*)$/;

/** A space between a digit and a group of exactly three digits ("149 391"). */
const GROUP_SPACE = /(?<=\d) (?=\d{3}(?!\d))/g;

/** A space between a digit and a currency symbol, a three-letter currency code or a percent sign. */
const UNIT_SPACE = /(?<=\d) (?=(?:Kč|€|\$|£|%|[A-Z]{3}(?![\p{L}\d])))/gu;

export function keepAmountsTogether(text: string): string {
  return text.replace(GROUP_SPACE, NBSP).replace(UNIT_SPACE, NBSP);
}

export function chatMarkdown(text: string): MdLine[] {
  const lines = keepAmountsTogether(text.replace(/\r\n/g, '\n')).split('\n');
  return lines.map((rawLine) => {
    const out: MdSpan[] = [];
    const heading = HEADING.exec(rawLine);
    const bullet = heading ? null : BULLET.exec(rawLine);
    if (heading) {
      appendInline(heading[1] ?? '', { bold: true, italic: false }, out);
    } else if (bullet) {
      push(out, `${bullet[1] ?? ''}•  `, PLAIN);
      appendInline(bullet[2] ?? '', PLAIN, out);
    } else {
      appendInline(rawLine, PLAIN, out);
    }
    return out;
  });
}

/** Adds [text] in [style], merged with the previous span when the style is the same. */
function push(out: MdSpan[], text: string, style: Style) {
  if (text === '') return;
  const last = out[out.length - 1];
  if (last && !!last.bold === style.bold && !!last.italic === style.italic) {
    last.text += text;
    return;
  }
  const span: MdSpan = { text };
  if (style.bold) span.bold = true;
  if (style.italic) span.italic = true;
  out.push(span);
}

const isWhitespace = (c: string | undefined) => c !== undefined && /\s/.test(c);

function appendInline(line: string, style: Style, out: MdSpan[]) {
  let i = 0;
  while (i < line.length) {
    if (line.startsWith('**', i) || line.startsWith('__', i)) {
      const marker = line.substring(i, i + 2);
      const end = line.indexOf(marker, i + 2);
      if (end > i + 2) {
        appendInline(line.substring(i + 2, end), { ...style, bold: true }, out);
        i = end + 2;
        continue;
      }
    }
    const c = line[i];
    if (c === '`') {
      const end = line.indexOf('`', i + 1);
      if (end > i + 1) {
        push(out, line.substring(i + 1, end), style);
        i = end + 1;
        continue;
      }
    }
    // A single * opens italics only before a non-space and when a closing * follows (not "2 * 3").
    if (c === '*' && i + 1 < line.length && !isWhitespace(line[i + 1]) && line[i + 1] !== '*') {
      const end = line.indexOf('*', i + 1);
      if (end > i + 1 && !isWhitespace(line[end - 1])) {
        push(out, line.substring(i + 1, end), { ...style, italic: true });
        i = end + 1;
        continue;
      }
    }
    push(out, c ?? '', style);
    i++;
  }
}
