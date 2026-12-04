/**
 * CodeMirror 6 view shared by the code/text preview (read-only) and the editor.
 * Lazy-loaded: CodeMirror is downloaded only when a text or code file is opened.
 *
 * Editing features: undo/redo, search & replace (Ctrl+F / Ctrl+H), go to line (Ctrl+G via
 * search keymap), auto-indent, Tab indentation, bracket matching and closing, code folding,
 * multiple selections, word-based completion, line numbers and optional line wrapping.
 * Colours come from the theme tokens (`--c-*`, `.tok-*`), so every web theme and Light/Dark apply.
 */
import { useEffect, useRef } from 'react';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { EditorView, crosshairCursor, drawSelection, dropCursor, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, rectangularSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, bracketMatching, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { tags } from '@lezer/highlight';
import { languageFor } from './languages';

// Token colours reuse the shared `.tok-*` classes (styles/index.css), light and dark.
const highlightStyle = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.definitionKeyword, tags.moduleKeyword, tags.modifier], class: 'tok-kw' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp, tags.character, tags.attributeValue], class: 'tok-str' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom, tags.unit], class: 'tok-num' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment, tags.meta], class: 'tok-com' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.macroName, tags.labelName], class: 'tok-fn' },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName, tags.attributeName, tags.self], class: 'tok-type' },
  { tag: tags.heading, class: 'tok-kw', fontWeight: '600' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.link, class: 'tok-fn', textDecoration: 'underline' },
  { tag: tags.invalid, color: 'var(--c-danger)' },
]);

const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'var(--c-surface)', color: 'var(--c-fg)', fontSize: '13px' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.6' },
  '.cm-content': { caretColor: 'var(--c-accent)', padding: '10px 0' },
  '.cm-gutters': { backgroundColor: 'var(--c-surface-2)', color: 'var(--c-faint)', borderRight: '1px solid var(--c-line)' },
  '.cm-activeLine': { backgroundColor: 'var(--c-hover)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--c-hover)', color: 'var(--c-fg)' },
  '&.cm-focused .cm-cursor': { borderLeftColor: 'var(--c-accent)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'var(--c-accent-soft) !important' },
  '.cm-matchingBracket': { backgroundColor: 'var(--c-accent-soft)', outline: '1px solid var(--c-accent)' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--c-warning) 30%, transparent)' },
  '.cm-searchMatch-selected': { backgroundColor: 'color-mix(in srgb, var(--c-warning) 55%, transparent)' },
  '.cm-panels': { backgroundColor: 'var(--c-surface-2)', color: 'var(--c-fg)', borderColor: 'var(--c-line)' },
  '.cm-panel input, .cm-panel button': { fontFamily: 'inherit', fontSize: '12.5px' },
  '.cm-tooltip': { backgroundColor: 'var(--c-elevated)', border: '1px solid var(--c-line)', color: 'var(--c-fg)' },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--c-surface-2)', border: '1px solid var(--c-line)', color: 'var(--c-muted)' },
});

export interface CodeMirrorProps {
  value: string;
  ext: string;
  readOnly?: boolean;
  wrap?: boolean;
  onChange?: (text: string) => void;
  onSave?: () => void;
  /** Accessible name of the editing area. */
  label: string;
  autoFocus?: boolean;
}

export default function CodeMirror({ value, ext, readOnly = false, wrap = false, onChange, onSave, label, autoFocus }: CodeMirrorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const cb = useRef({ onChange, onSave });
  cb.current = { onChange, onSave };
  const lang = useRef(new Compartment());
  const wrapping = useRef(new Compartment());

  useEffect(() => {
    const exts: Extension[] = [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      foldGutter(),
      drawSelection(),
      EditorState.allowMultipleSelections.of(true),
      syntaxHighlighting(highlightStyle),
      bracketMatching(),
      highlightSelectionMatches(),
      search({ top: true }),
      rectangularSelection(),
      crosshairCursor(),
      theme,
      lang.current.of([]),
      wrapping.current.of(wrap ? EditorView.lineWrapping : []),
      EditorState.readOnly.of(readOnly),
      EditorView.editable.of(!readOnly),
      EditorView.contentAttributes.of({ 'aria-label': label }),
      keymap.of([
        { key: 'Mod-s', preventDefault: true, run: () => (cb.current.onSave?.(), true) },
        ...searchKeymap,
        ...foldKeymap,
        ...defaultKeymap,
        ...(readOnly ? [] : [...closeBracketsKeymap, ...historyKeymap, ...completionKeymap, indentWithTab]),
      ]),
    ];
    if (!readOnly) {
      exts.push(history(), dropCursor(), indentOnInput(), closeBrackets(), autocompletion(), highlightActiveLine(),
        EditorView.updateListener.of((u) => u.docChanged && cb.current.onChange?.(u.state.doc.toString())));
    }
    const v = new EditorView({ state: EditorState.create({ doc: value, extensions: exts }), parent: host.current! });
    view.current = v;
    if (autoFocus) v.focus();
    let alive = true;
    void languageFor(ext).then((l) => alive && v.dispatch({ effects: lang.current.reconfigure(l) }));
    return () => {
      alive = false;
      v.destroy();
      view.current = null;
    };
    // The view is created once per file; value changes from outside replace the document below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ext, readOnly]);

  // External value (reload after a conflict, next file): replace the document.
  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
  }, [value]);

  useEffect(() => {
    view.current?.dispatch({ effects: wrapping.current.reconfigure(wrap ? EditorView.lineWrapping : []) });
  }, [wrap]);

  return <div ref={host} className="h-full min-h-0 overflow-hidden" />;
}
