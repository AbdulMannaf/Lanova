/** Tiny dependency-free syntax highlighter (keywords, strings, numbers, comments, calls, types). */
const KW = new Set(
  'import export from as default const let var function return if else for while do switch case break continue new class extends implements interface type enum public private protected static async await try catch finally throw typeof instanceof in of void null undefined true false this super package func go defer chan map struct range select val fun object when is data sealed override def lambda pass with yield None True False elif SELECT FROM WHERE GROUP BY ORDER AND OR NOT NULL IS AS DATE INSERT UPDATE DELETE JOIN ON LIMIT set echo fi then done'.split(' '),
);

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function highlight(code: string, ext = ''): string {
  const hashComments = ['py', 'sh', 'yml', 'yaml', 'toml', 'rb'].includes(ext);
  const sqlComments = ext === 'sql';
  const re = new RegExp(
    [
      hashComments ? '(#[^\\n]*)' : sqlComments ? '(--[^\\n]*)' : '(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/|<!--[\\s\\S]*?-->)',
      '("(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\'|`(?:\\\\.|[^`\\\\])*`)',
      '(\\b\\d+(?:\\.\\d+)?\\b)',
      '(\\b[A-Za-z_$][\\w$]*\\b)',
    ].join('|'),
    'g',
  );
  let out = '';
  let last = 0;
  for (const m of code.matchAll(re)) {
    const i = m.index ?? 0;
    out += esc(code.slice(last, i));
    const [tok, com, str, num, word] = m;
    if (com) out += `<span class="tok-com">${esc(com)}</span>`;
    else if (str) out += `<span class="tok-str">${esc(str)}</span>`;
    else if (num) out += `<span class="tok-num">${num}</span>`;
    else if (word) {
      const next = code[i + word.length];
      if (KW.has(word)) out += `<span class="tok-kw">${word}</span>`;
      else if (next === '(') out += `<span class="tok-fn">${word}</span>`;
      else if (/^[A-Z][a-z]/.test(word)) out += `<span class="tok-type">${word}</span>`;
      else out += word;
    } else out += esc(tok);
    last = i + tok.length;
  }
  return out + esc(code.slice(last));
}

/** Minimal Markdown → HTML for previews (headings, lists, code, emphasis, quotes). Input is escaped first. */
export function renderMarkdown(md: string): string {
  const lines = esc(md).split('\n');
  const html: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  let code = false;
  const inline = (s: string) =>
    s
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])_([^_]+)_/g, '$1<em>$2</em>');
  const closeList = () => {
    if (list) html.push(`</${list}>`);
    list = null;
  };
  for (const l of lines) {
    if (l.startsWith('```')) {
      closeList();
      html.push(code ? '</pre>' : '<pre>');
      code = !code;
      continue;
    }
    if (code) {
      html.push(l + '\n');
      continue;
    }
    let m;
    if ((m = l.match(/^(#{1,3}) (.*)/))) {
      closeList();
      html.push(`<h${m[1].length === 1 ? 1 : 2}>${inline(m[2])}</h${m[1].length === 1 ? 1 : 2}>`);
    } else if ((m = l.match(/^\s*[-*] (.*)/))) {
      if (list !== 'ul') (closeList(), html.push('<ul>'), (list = 'ul'));
      html.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = l.match(/^\s*\d+\. (.*)/))) {
      if (list !== 'ol') (closeList(), html.push('<ol>'), (list = 'ol'));
      html.push(`<li>${inline(m[1])}</li>`);
    } else if ((m = l.match(/^&gt; (.*)/))) {
      closeList();
      html.push(`<blockquote>${inline(m[1])}</blockquote>`);
    } else if (l.trim()) {
      closeList();
      html.push(`<p>${inline(l)}</p>`);
    } else closeList();
  }
  closeList();
  if (code) html.push('</pre>');
  return html.join('');
}
