/*
 * A minimal XML reader for bank statements (camt.053): elements, attributes and text, namespace prefixes dropped.
 * The same code runs in the browser and in vitest (Node has no DOMParser), and no dependency is needed. Not a
 * validating parser: comments, processing instructions, CDATA and DOCTYPE are handled, DTD entities are not
 * expanded (only the five XML entities and character references).
 */

export interface XmlElement {
  /** Local name without the namespace prefix. */
  name: string;
  attributes: Record<string, string>;
  children: XmlElement[];
  /** The element's own text (child elements' text not included), entities decoded, not trimmed. */
  text: string;
}

export class XmlError extends Error {}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    // Own keys only: "&constructor;" is no entity.
    return Object.hasOwn(ENTITIES, body) ? ENTITIES[body] : match;
  });
}

const localName = (qualified: string) => {
  const i = qualified.indexOf(':');
  return i >= 0 ? qualified.slice(i + 1) : qualified;
};

const isSpace = (c: string | undefined) => c === ' ' || c === '\n' || c === '\t' || c === '\r' || (c !== undefined && c > '~' && /\s/.test(c));

/**
 * The attributes in the text of a start tag behind its name: name="value" or name='value', anything else skipped.
 * One pass; as the regular expression "([^\s=]+)\s*=\s*(…)" a long run without "=" was read again from each of its
 * characters, and a crafted statement of a few megabytes froze the page for hours.
 */
function parseAttributes(text: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const n = text.length;
  let i = 0;
  while (i < n) {
    if (isSpace(text[i]) || text[i] === '=') {
      i++;
      continue;
    }
    const nameStart = i;
    while (i < n && !isSpace(text[i]) && text[i] !== '=') i++;
    let j = i;
    while (j < n && isSpace(text[j])) j++;
    // A name without a value.
    if (text[j] !== '=') continue;
    j++;
    while (j < n && isSpace(text[j])) j++;
    const quote = text[j];
    if (quote !== '"' && quote !== "'") {
      i = j;
      continue;
    }
    const end = text.indexOf(quote, j + 1);
    if (end < 0) break;
    attributes[localName(text.slice(nameStart, i))] = decodeEntities(text.slice(j + 1, end));
    i = end + 1;
  }
  return attributes;
}

/** Parses [source] and returns the root element; throws XmlError for malformed input. */
export function parseXml(source: string): XmlElement {
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;
  let i = 0;
  const n = source.length;
  const appendText = (text: string) => {
    if (stack.length > 0) stack[stack.length - 1].text += text;
  };
  while (i < n) {
    const lt = source.indexOf('<', i);
    if (lt < 0) {
      appendText(decodeEntities(source.slice(i)));
      break;
    }
    if (lt > i) appendText(decodeEntities(source.slice(i, lt)));
    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      if (end < 0) throw new XmlError('Unclosed comment');
      i = end + 3;
    } else if (source.startsWith('<![CDATA[', lt)) {
      const end = source.indexOf(']]>', lt + 9);
      if (end < 0) throw new XmlError('Unclosed CDATA');
      appendText(source.slice(lt + 9, end));
      i = end + 3;
    } else if (source.startsWith('<?', lt)) {
      const end = source.indexOf('?>', lt + 2);
      if (end < 0) throw new XmlError('Unclosed processing instruction');
      i = end + 2;
    } else if (source.startsWith('<!', lt)) {
      // DOCTYPE (possibly with an internal subset in brackets)
      let depth = 0;
      let j = lt + 2;
      for (; j < n; j++) {
        if (source[j] === '[') depth++;
        else if (source[j] === ']') depth--;
        else if (source[j] === '>' && depth <= 0) break;
      }
      i = j + 1;
    } else if (source[lt + 1] === '/') {
      const end = source.indexOf('>', lt);
      if (end < 0) throw new XmlError('Unclosed end tag');
      const name = localName(source.slice(lt + 2, end).trim());
      const open = stack.pop();
      if (!open || open.name !== name) throw new XmlError(`Unexpected </${name}>`);
      i = end + 1;
    } else {
      // Start tag: find its end outside quoted attribute values.
      let j = lt + 1;
      let quote: string | null = null;
      for (; j < n; j++) {
        const c = source[j];
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '>') break;
      }
      if (j >= n) throw new XmlError('Unclosed start tag');
      let inner = source.slice(lt + 1, j);
      const selfClosing = inner.endsWith('/');
      if (selfClosing) inner = inner.slice(0, -1);
      const nameMatch = /^\s*([^\s/>]+)/.exec(inner);
      if (!nameMatch) throw new XmlError('Tag without a name');
      const attributes = parseAttributes(inner.slice(nameMatch[0].length));
      const element: XmlElement = { name: localName(nameMatch[1]), attributes, children: [], text: '' };
      if (stack.length > 0) stack[stack.length - 1].children.push(element);
      else if (root) throw new XmlError('More than one root element');
      else root = element;
      if (!selfClosing) stack.push(element);
      i = j + 1;
    }
  }
  if (stack.length > 0) throw new XmlError(`Unclosed <${stack[stack.length - 1].name}>`);
  if (!root) throw new XmlError('No root element');
  return root;
}

/** The first child named [name] (local name). */
export const child = (el: XmlElement | null | undefined, name: string): XmlElement | null =>
  el?.children.find((c) => c.name === name) ?? null;

/** Every child named [name]. */
export const childrenNamed = (el: XmlElement | null | undefined, name: string): XmlElement[] =>
  el ? el.children.filter((c) => c.name === name) : [];

/** The element at the child path (e.g. "Acct/Id/IBAN"), or null. */
export function at(el: XmlElement | null | undefined, path: string): XmlElement | null {
  let current: XmlElement | null = el ?? null;
  for (const name of path.split('/')) {
    current = child(current, name);
    if (!current) return null;
  }
  return current;
}

/** The trimmed text at the path, or null when missing or blank. */
export function textAt(el: XmlElement | null | undefined, path: string): string | null {
  const found = at(el, path);
  const text = found?.text.trim();
  return text ? text : null;
}

/** Every descendant named [name], depth first. */
export function descendants(el: XmlElement, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  const walk = (e: XmlElement) => {
    for (const c of e.children) {
      if (c.name === name) out.push(c);
      walk(c);
    }
  };
  walk(el);
  return out;
}
