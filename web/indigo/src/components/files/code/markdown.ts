/**
 * Markdown → sanitized HTML (marked + DOMPurify). Lazy-loaded with the preview.
 * Scripts, event handlers, iframes and javascript: URLs are removed; links open in a new tab.
 * Relative images are not resolved (the file's folder is not a URL), so they show their alt text.
 */
import { marked } from 'marked';
import DOMPurify from 'dompurify';

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

export function renderMarkdown(text: string): string {
  const html = marked.parse(text, { gfm: true, breaks: false, async: false }) as string;
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'iframe', 'form', 'input'], FORBID_ATTR: ['style'] });
}
