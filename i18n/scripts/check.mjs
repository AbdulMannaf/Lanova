#!/usr/bin/env node
/**
 * Verifies every language against English (the source of truth):
 *  - meta.json exists and is complete
 *  - same namespaces (files) and same keys
 *  - same {{placeholders}} in every string
 *  - plural objects keep an "other" form
 * Usage: node i18n/scripts/check.mjs   (exit code 1 on problems; run by the build scripts)
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'locales');
const SOURCE = 'en';
const PLURAL = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);
const problems = [];
const read = (p) => {
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch (e) {
    problems.push(`${p}: invalid JSON (${e.message})`);
    return {};
  }
};
const isPlural = (v) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0 && Object.keys(v).every((k) => PLURAL.has(k));
const placeholders = (s) => [...String(s).matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');

function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (isPlural(v)) out[key] = { plural: v };
    else if (v && typeof v === 'object') flatten(v, key, out);
    else out[key] = v;
  }
  return out;
}

const langs = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
const nsOf = (l) => readdirSync(join(root, l)).filter((f) => f.endsWith('.json') && f !== 'meta.json');
const sourceNs = nsOf(SOURCE);

for (const lang of langs) {
  const metaPath = join(root, lang, 'meta.json');
  if (!existsSync(metaPath)) problems.push(`${lang}: missing meta.json`);
  else {
    const m = read(metaPath);
    for (const f of ['code', 'name', 'nativeName', 'intl', 'dir']) if (!m[f]) problems.push(`${lang}/meta.json: missing "${f}"`);
    if (m.code && m.code !== lang) problems.push(`${lang}/meta.json: code "${m.code}" must equal the folder name`);
  }
  if (lang === SOURCE) continue;
  for (const extra of nsOf(lang).filter((n) => !sourceNs.includes(n))) problems.push(`${lang}/${extra}: namespace not in ${SOURCE}`);
  for (const ns of sourceNs) {
    const p = join(root, lang, ns);
    if (!existsSync(p)) {
      problems.push(`${lang}/${ns}: missing file`);
      continue;
    }
    const src = flatten(read(join(root, SOURCE, ns)));
    const tr = flatten(read(p));
    for (const k of Object.keys(src)) {
      if (!(k in tr)) {
        problems.push(`${lang}/${ns}: missing key "${k}"`);
        continue;
      }
      const a = src[k], b = tr[k];
      if (a?.plural) {
        if (!b?.plural?.other) problems.push(`${lang}/${ns}: "${k}" must be a plural object with "other"`);
        else if (placeholders(a.plural.other) !== placeholders(b.plural.other)) problems.push(`${lang}/${ns}: "${k}" placeholders differ`);
      } else if (typeof a === 'string' && placeholders(a) !== placeholders(b)) {
        problems.push(`${lang}/${ns}: "${k}" placeholders differ ({{${placeholders(a)}}} vs {{${placeholders(b)}}})`);
      } else if (typeof a === 'string' && (typeof b !== 'string' || !b.trim())) {
        problems.push(`${lang}/${ns}: "${k}" is empty`);
      }
    }
    for (const k of Object.keys(tr)) if (!(k in src)) problems.push(`${lang}/${ns}: extra key "${k}" (not in ${SOURCE})`);
  }
}

if (problems.length) {
  console.error(`i18n check failed (${problems.length}):\n  ` + problems.join('\n  '));
  process.exit(1);
}
console.log(`i18n check passed: ${langs.length} languages, ${sourceNs.length} namespaces`);
