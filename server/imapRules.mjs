/*
 * Which e-mails a statement rule picks (pure functions, unit-tested in src/screens/import/email/imapRules.test.ts).
 *
 * A rule names a sender pattern and optionally a text the subject must contain:
 *   "*@csob.cz"        glob on the whole address (* = any text, ? = one character), case-insensitive
 *   "vypisy@csob.cz"   exactly this address
 *   "csob.cz"          no "@": the domain or any of its subdomains ("x@csob.cz", "x@info.csob.cz")
 * The subject test ignores case and diacritics ("Výpis" matches "VYPIS z účtu").
 */

/** Lowercase without diacritics. */
export function fold(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Whether the whole [text] matches the glob [pattern] (* = any text, ? = one character); both already lowercase.
 * Two pointers with one remembered star, so the time is at most |pattern| × |text|. Not a regular expression on
 * purpose: "*a*a*a*a*a*a*a*@x" as ".*a.*a…" backtracks for minutes on an address that does not match, and that
 * blocks the whole server.
 */
export function globMatches(pattern, text) {
  let p = 0;
  let t = 0;
  let star = -1;
  let afterStar = 0;
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) {
      p++;
      t++;
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p++;
      afterStar = t;
    } else if (star !== -1) {
      // The last star takes one more character.
      p = star + 1;
      t = ++afterStar;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === '*') p++;
  return p === pattern.length;
}

/** Whether the sender [address] matches [pattern] (see the top of the file). An empty pattern matches nothing. */
export function senderMatches(pattern, address) {
  const p = String(pattern ?? '').trim().toLowerCase();
  const a = String(address ?? '').trim().toLowerCase();
  if (!p || !a) return false;
  if (!p.includes('@')) {
    const domain = p.replace(/^\*?\.?/, '');
    if (!domain) return false;
    if (domain.includes('*') || domain.includes('?')) return globMatches(`*@${domain}`, a) || globMatches(`*@*.${domain}`, a);
    return a.endsWith(`@${domain}`) || a.endsWith(`.${domain}`);
  }
  return globMatches(p, a);
}

/** Whether [subject] contains [contains] (ignoring case and diacritics); an empty [contains] matches every subject. */
export function subjectMatches(contains, subject) {
  const c = fold(contains);
  return c === '' || fold(subject).includes(c);
}

/** The first rule of [rules] that picks a message from [from] with [subject], or null. */
export function matchRule(rules, { from, subject }) {
  return rules.find((r) => senderMatches(r.from, from) && subjectMatches(r.subject, subject)) ?? null;
}

/** "Výpis.GPC" → "gpc"; "" when the name has no extension. */
export function extensionOf(name) {
  const base = String(name ?? '').split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : '';
}

/** Lowercase extensions without dots, unique, only [a-z0-9]{1,10}. */
export function normalizeExtensions(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const ext = String(raw ?? '').trim().toLowerCase().replace(/^\.+/, '');
    if (/^[a-z0-9]{1,10}$/.test(ext) && !out.includes(ext)) out.push(ext);
  }
  return out;
}

/** Whether an attachment named [name] is fetched for a rule with [extensions]: one of them, or a ZIP to unpack. */
export function wantedAttachment(name, extensions) {
  const ext = extensionOf(name);
  return ext !== '' && (ext === 'zip' || extensions.includes(ext));
}
