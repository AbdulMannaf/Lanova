/**
 * Lanova i18n runtime — shared by every UI (web/<theme>/, desktop/gui/, future hosts).
 * Framework-free (no React import) so any app can use it; each app adds a tiny hook.
 *
 * Catalogs come from i18n/locales/<code>/<namespace>.json, loaded by each app with
 * import.meta.glob (see that app's src/i18n.ts). A language is discovered from its
 * folder + meta.json, so adding one needs no code change. See i18n/README.md.
 *
 * Keys:   t('files.toolbar.newFolder')  → namespace "files" (files.json), path "toolbar.newFolder"
 * Params: t('files.selected', { count: 3 })  → "{{count}}" interpolation
 * Plurals: a value may be an object of Intl.PluralRules categories: { "one": "…", "other": "…" }
 *          chosen with params.count.
 * Fallback: active language → English → the key itself (and a console warning in dev).
 */

export interface LanguageMeta {
  /** Folder name and stable id, e.g. "en", "hi". */
  code: string;
  /** English name, e.g. "Hindi". */
  name: string;
  /** Name in the language itself, e.g. "हिन्दी". Shown in language pickers. */
  nativeName: string;
  /** BCP 47 locale for Intl number/date formatting, e.g. "hi-IN". */
  intl: string;
  dir: 'ltr' | 'rtl';
}

type Tree = { [k: string]: string | Tree };
type Params = Record<string, string | number>;

export const DEFAULT_LANGUAGE = 'en';

export class I18n {
  private catalogs = new Map<string, Record<string, Tree>>();
  private metas = new Map<string, LanguageMeta>();
  private lang = DEFAULT_LANGUAGE;
  private listeners = new Set<() => void>();
  private version = 0;
  private plural = new Map<string, Intl.PluralRules>();
  private warned = new Set<string>();

  /** modules: result of import.meta.glob('…/locales/*\/*.json', { eager: true, import: 'default' }). */
  constructor(modules: Record<string, unknown>, private readonly dev = false) {
    for (const [path, data] of Object.entries(modules)) {
      const m = /locales\/([^/]+)\/([^/]+)\.json$/.exec(path.replace(/\\/g, '/'));
      if (!m) continue;
      const [, code, ns] = m;
      if (ns === 'meta') {
        this.metas.set(code, data as LanguageMeta);
        continue;
      }
      const cat = this.catalogs.get(code) ?? {};
      cat[ns] = data as Tree;
      this.catalogs.set(code, cat);
    }
  }

  /** Languages that have a meta.json, English first, then by native name. */
  languages(): LanguageMeta[] {
    return [...this.metas.values()].sort((a, b) => (a.code === DEFAULT_LANGUAGE ? -1 : b.code === DEFAULT_LANGUAGE ? 1 : a.nativeName.localeCompare(b.nativeName)));
  }

  has(code: string) {
    return this.metas.has(code);
  }

  get language() {
    return this.lang;
  }

  get meta(): LanguageMeta {
    return this.metas.get(this.lang) ?? { code: 'en', name: 'English', nativeName: 'English', intl: 'en-US', dir: 'ltr' };
  }

  /** Normalises older values such as "en-US" or "hi-IN" to a folder code. Unknown → English. */
  resolve(code: string | null | undefined): string {
    if (!code) return DEFAULT_LANGUAGE;
    if (this.metas.has(code)) return code;
    const base = code.toLowerCase().split(/[-_]/)[0];
    return this.metas.has(base) ? base : DEFAULT_LANGUAGE;
  }

  setLanguage(code: string) {
    const next = this.resolve(code);
    if (next === this.lang && this.version > 0) return;
    this.lang = next;
    this.version++;
    if (typeof document !== 'undefined') {
      document.documentElement.lang = this.meta.intl;
      document.documentElement.dir = this.meta.dir;
    }
    this.listeners.forEach((l) => l());
  }

  /** For useSyncExternalStore. */
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = () => this.version;

  t = (key: string, params?: Params): string => {
    const raw = this.lookup(this.lang, key) ?? this.lookup(DEFAULT_LANGUAGE, key);
    if (raw === undefined) {
      if (this.dev && !this.warned.has(key)) {
        this.warned.add(key);
        console.warn(`[i18n] missing key "${key}"`);
      }
      return key;
    }
    let s: string;
    if (typeof raw === 'string') s = raw;
    else {
      const n = Number(params?.count ?? 0);
      const cat = this.pluralRules().select(n);
      const v = raw[cat] ?? raw.other;
      s = typeof v === 'string' ? v : key;
    }
    return params ? s.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => (params[k] !== undefined ? this.fmtParam(params[k]) : `{{${k}}}`)) : s;
  };

  /** True when the key exists in the active language or English. */
  exists(key: string) {
    return (this.lookup(this.lang, key) ?? this.lookup(DEFAULT_LANGUAGE, key)) !== undefined;
  }

  number(n: number, opts?: Intl.NumberFormatOptions) {
    return new Intl.NumberFormat(this.meta.intl, opts).format(n);
  }

  private fmtParam(v: string | number) {
    return typeof v === 'number' ? this.number(v) : v;
  }

  private pluralRules() {
    let r = this.plural.get(this.lang);
    if (!r) {
      r = new Intl.PluralRules(this.meta.intl);
      this.plural.set(this.lang, r);
    }
    return r;
  }

  private lookup(code: string, key: string): string | Tree | undefined {
    const cat = this.catalogs.get(code);
    if (!cat) return undefined;
    const [ns, ...path] = key.split('.');
    let node: string | Tree | undefined = cat[ns];
    for (const p of path) {
      if (node === undefined || typeof node === 'string') return undefined;
      node = node[p];
    }
    return node;
  }
}
