#!/usr/bin/env node
/*
 * Imports the UI texts of the Android app (res/values/strings*.xml = English, res/values-cs/strings*.xml = Czech)
 * into src/i18n/strings.en.json and src/i18n/strings.cs.json, so the web app uses exactly the same wording.
 *
 * Usage: node tools/import-strings.mjs [path to the Android res directory]
 * Default: $ANDROID_RES or /mnt/c/Users/vymet/AndroidStudio/firefly-iii/app/src/main/res
 *
 * The output is committed; run this again after the Android texts change. Texts only the web app needs live in
 * src/i18n/web.en.json and web.cs.json (prefix web_) and are never overwritten here.
 *
 * The files in OWN_TEXTS are left out: these features were in the web app first and have their own web_ texts.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const res = process.argv[2] ?? process.env.ANDROID_RES ?? '/mnt/c/Users/vymet/AndroidStudio/firefly-iii/app/src/main/res';

/** Android features ported from the web, whose texts here are src/i18n/web/<feature>.*.json. */
const OWN_TEXTS = new Set(['imap', 'import', 'months', 'plan', 'receipts', 'reconcile', 'report', 'search'].map((name) => `strings_${name}.xml`));

/** Decodes the Android string escapes and XML entities of one resource value. */
function decode(raw) {
  let s = raw.trim();
  // A value wrapped in double quotes keeps its whitespace verbatim.
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) s = s.slice(1, -1);
  else s = s.replace(/\s+/g, ' ');
  s = s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
  s = s.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_, c) => {
    if (c.length === 5) return String.fromCharCode(parseInt(c.slice(1), 16));
    if (c === 'n') return '\n';
    if (c === 't') return '\t';
    return c; // \' \" \@ \? \\
  });
  return s;
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`${name}="([^"]*)"`));
  return m ? m[1] : null;
}

function parseDir(dir) {
  const strings = {};
  const plurals = {};
  const files = readdirSync(dir).filter((f) => /^strings.*\.xml$/.test(f) && !OWN_TEXTS.has(f)).sort();
  for (const file of files) {
    const xml = readFileSync(join(dir, file), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    for (const m of xml.matchAll(/<string\b([^>]*)>([\s\S]*?)<\/string>/g)) {
      const name = attr(m[1], 'name');
      if (name) strings[name] = decode(m[2]);
    }
    for (const m of xml.matchAll(/<string\b([^>]*)\/>/g)) {
      const name = attr(m[1], 'name');
      if (name) strings[name] = '';
    }
    for (const m of xml.matchAll(/<plurals\b([^>]*)>([\s\S]*?)<\/plurals>/g)) {
      const name = attr(m[1], 'name');
      const items = {};
      for (const it of m[2].matchAll(/<item\b([^>]*)>([\s\S]*?)<\/item>/g)) items[attr(it[1], 'quantity')] = decode(it[2]);
      if (name) plurals[name] = items;
    }
  }
  return { strings, plurals };
}

const en = parseDir(join(res, 'values'));
const cs = parseDir(join(res, 'values-cs'));
// Untranslatable texts live only in values/: Czech falls back to them.
for (const [k, v] of Object.entries(en.strings)) if (!(k in cs.strings)) cs.strings[k] = v;
for (const [k, v] of Object.entries(en.plurals)) if (!(k in cs.plurals)) cs.plurals[k] = v;

const sortObj = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
for (const [lang, data] of [['en', en], ['cs', cs]]) {
  const out = { strings: sortObj(data.strings), plurals: sortObj(data.plurals) };
  writeFileSync(join(root, 'src/i18n', `strings.${lang}.json`), JSON.stringify(out, null, 1) + '\n');
  console.log(`${lang}: ${Object.keys(out.strings).length} strings, ${Object.keys(out.plurals).length} plurals`);
}
