/**
 * File extension → CodeMirror language, loaded on demand (each language is its own chunk).
 * Unknown extensions get plain text (still with line numbers, search and editing).
 */
import type { Extension } from '@codemirror/state';

type Loader = () => Promise<Extension>;

const js = (o: { jsx?: boolean; typescript?: boolean }) => () => import('@codemirror/lang-javascript').then((m) => m.javascript(o));
const LOADERS: Record<string, Loader> = {
  js: js({}), mjs: js({}), cjs: js({}), jsx: js({ jsx: true }),
  ts: js({ typescript: true }), mts: js({ typescript: true }), cts: js({ typescript: true }), tsx: js({ jsx: true, typescript: true }),
  json: () => import('@codemirror/lang-json').then((m) => m.json()),
  jsonc: () => import('@codemirror/lang-json').then((m) => m.json()),
  webmanifest: () => import('@codemirror/lang-json').then((m) => m.json()),
  py: () => import('@codemirror/lang-python').then((m) => m.python()),
  pyw: () => import('@codemirror/lang-python').then((m) => m.python()),
  html: () => import('@codemirror/lang-html').then((m) => m.html()),
  htm: () => import('@codemirror/lang-html').then((m) => m.html()),
  vue: () => import('@codemirror/lang-html').then((m) => m.html()),
  css: () => import('@codemirror/lang-css').then((m) => m.css()),
  scss: () => import('@codemirror/lang-css').then((m) => m.css()),
  less: () => import('@codemirror/lang-css').then((m) => m.css()),
  md: () => import('@codemirror/lang-markdown').then((m) => m.markdown()),
  markdown: () => import('@codemirror/lang-markdown').then((m) => m.markdown()),
  sql: () => import('@codemirror/lang-sql').then((m) => m.sql()),
  xml: () => import('@codemirror/lang-xml').then((m) => m.xml()),
  svg: () => import('@codemirror/lang-xml').then((m) => m.xml()),
  plist: () => import('@codemirror/lang-xml').then((m) => m.xml()),
  csproj: () => import('@codemirror/lang-xml').then((m) => m.xml()),
  yml: () => import('@codemirror/lang-yaml').then((m) => m.yaml()),
  yaml: () => import('@codemirror/lang-yaml').then((m) => m.yaml()),
  go: () => import('@codemirror/lang-go').then((m) => m.go()),
  java: () => import('@codemirror/lang-java').then((m) => m.java()),
  kt: () => import('@codemirror/lang-java').then((m) => m.java()),
  c: () => import('@codemirror/lang-cpp').then((m) => m.cpp()),
  h: () => import('@codemirror/lang-cpp').then((m) => m.cpp()),
  cpp: () => import('@codemirror/lang-cpp').then((m) => m.cpp()),
  cc: () => import('@codemirror/lang-cpp').then((m) => m.cpp()),
  hpp: () => import('@codemirror/lang-cpp').then((m) => m.cpp()),
  cs: () => import('@codemirror/lang-cpp').then((m) => m.cpp()),
  php: () => import('@codemirror/lang-php').then((m) => m.php()),
  rs: () => import('@codemirror/lang-rust').then((m) => m.rust()),
};

/** Extensions shown with syntax highlighting (code preview and editor). */
export const HIGHLIGHTED = new Set(Object.keys(LOADERS));

export async function languageFor(ext: string): Promise<Extension> {
  const load = LOADERS[ext.toLowerCase()];
  if (!load) return [];
  try {
    return await load();
  } catch {
    return []; // offline chunk failure: plain text still works
  }
}
