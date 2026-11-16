/**
 * CodeMirror-Konfiguration für die SQL- und Python-Editoren.
 *
 * Farben kommen als CSS-Variablen aus `tokens.css`, damit ein späteres dunkles
 * Theme nur einen Variablenblock braucht.
 */
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { python } from '@codemirror/lang-python';
import { SQLite, sql, type SQLNamespace } from '@codemirror/lang-sql';
import {
  HighlightStyle,
  bracketMatching,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language';
import {
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  StateEffect,
  StateField,
  type Extension,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  type DecorationSet,
} from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import type { ErrorContext } from '@/db';
import { smartPunctuationFix } from './smartPunctuation';

/** Tabellen und Spalten im Format, das `@codemirror/lang-sql` für Autocomplete erwartet. */
export function toSqlNamespace(ctx: ErrorContext): SQLNamespace {
  const namespace: Record<string, readonly string[]> = {};
  for (const table of ctx.tables) namespace[table] = ctx.columns[table] ?? [];
  return namespace;
}

/** SQL-Sprache mit SQLite-Dialekt und Schema der aktiven Datenbank. */
export function sqlLanguage(schema: SQLNamespace): Extension {
  return sql({ dialect: SQLite, schema, upperCaseKeywords: true });
}

/** Sprache eines Editors; SQL mit dem Schema für Autocomplete. */
export type EditorLanguage = { kind: 'sql'; schema: SQLNamespace } | { kind: 'python' };

function languageExtension(language: EditorLanguage): Extension {
  if (language.kind === 'sql') return sqlLanguage(language.schema);
  // Einrücken mit 4 Leerzeichen, wie in WebTigerPython und PEP 8.
  return [python(), indentUnit.of('    ')];
}

/** Farben der Syntax (SQL und Python), auch für die schreibgeschützte DDL-Ansicht. */
export const highlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: 'var(--syntax-keyword)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--syntax-string)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--syntax-number)' },
  {
    tag: [t.lineComment, t.blockComment, t.comment],
    color: 'var(--syntax-comment)',
    fontStyle: 'italic',
  },
  { tag: t.typeName, color: 'var(--syntax-keyword)' },
]);

const theme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '16px', // ≥ 16 px, sonst zoomt iOS beim Fokussieren
    backgroundColor: 'var(--color-bg)',
    color: 'var(--color-text)',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.5' },
  '.cm-content': { padding: '8px 0', caretColor: 'var(--color-text)' },
  '.cm-gutters': {
    backgroundColor: 'var(--color-gutter)',
    color: 'var(--color-title)',
    border: 'none',
  },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 8px 0 12px', minWidth: '3ch' },
  '.cm-activeLine': { backgroundColor: 'var(--color-line-focus)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--color-line-focus)' },
  // Bei einer Selektion soll die Selektion sichtbar sein, nicht die aktive Zeile
  // (wie in VS Code). Die Zeilennummer im Gutter bleibt hervorgehoben.
  '&.cm-hasSelection .cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-errorRange': {
    backgroundColor: 'color-mix(in srgb, var(--color-error) 14%, transparent)',
    textDecoration: 'underline wavy var(--color-error)',
    textUnderlineOffset: '3px',
  },
  '.cm-tooltip': { fontSize: '15px' },
  '.cm-tooltip-autocomplete ul li': { padding: '4px 8px' },
});

/** Klasse `cm-hasSelection` am Editor, solange irgendein Bereich selektiert ist. */
const hasSelectionClass = EditorView.editorAttributes.compute(
  ['selection'],
  (state): Record<string, string> =>
    state.selection.ranges.some((range) => !range.empty) ? { class: 'cm-hasSelection' } : {},
);

/* ---------- Fehlermarkierung ---------- */

const setErrorMark = StateEffect.define<{ from: number; to: number } | null>();
const errorMark = Decoration.mark({ class: 'cm-errorRange' });

const errorMarkField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(marks, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setErrorMark)) {
        const range = effect.value;
        return range && range.to > range.from
          ? Decoration.set([errorMark.range(range.from, range.to)])
          : Decoration.none;
      }
    }
    // Bei der nächsten Bearbeitung verschwindet die Markierung.
    return tr.docChanged ? Decoration.none : marks;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** Markiert den Bereich `[from, to]` (z. B. das fehlerhafte Statement) und scrollt hin. */
export function markRange(view: EditorView, from: number, to: number): void {
  const length = view.state.doc.length;
  const start = Math.max(0, Math.min(from, length));
  const end = Math.max(start, Math.min(to, length));
  view.dispatch({
    effects: [
      setErrorMark.of({ from: start, to: end }),
      EditorView.scrollIntoView(start, { y: 'center' }),
    ],
  });
}

/* ---------- Ausführen ---------- */

/**
 * Was ausgeführt wird: bei SQL die Selektion, falls vorhanden, sonst der ganze Inhalt.
 * Ein Python-Programm läuft immer ganz, ein Ausschnitt wäre selten lauffähig.
 */
export function runTarget(
  state: EditorState,
  kind: EditorLanguage['kind'] = 'sql',
): { sql: string; offset: number } {
  const { from, to } = state.selection.main;
  if (kind === 'sql' && to > from) return { sql: state.sliceDoc(from, to), offset: from };
  return { sql: state.doc.toString(), offset: 0 };
}

export interface EditorCallbacks {
  onRun(sql: string, offset: number): void;
  onChange(doc: string): void;
}

/** Hält die Sprache pro Editor, damit das Schema beim Wechsel der Datenbank neu gesetzt werden kann. */
export const languageCompartment = new Compartment();

/** Setzt das Schema für Autocomplete neu (nach DDL oder Datenbankwechsel). */
export function setSchema(view: EditorView, schema: SQLNamespace): void {
  view.dispatch({ effects: languageCompartment.reconfigure(sqlLanguage(schema)) });
}

/** Alle Extensions eines Editors. */
export function editorExtensions(
  callbacks: EditorCallbacks,
  language: EditorLanguage,
  label: string,
): Extension[] {
  return [
    Prec.highest(
      keymap.of([
        {
          key: 'Mod-Enter',
          preventDefault: true,
          run: (view) => {
            const target = runTarget(view.state, language.kind);
            callbacks.onRun(target.sql, target.offset);
            return true;
          },
        },
      ]),
    ),
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    autocompletion({ activateOnTyping: true }),
    highlightActiveLine(),
    hasSelectionClass,
    keymap.of([
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...historyKeymap,
      ...completionKeymap,
      indentWithTab,
    ]),
    languageCompartment.of(languageExtension(language)),
    syntaxHighlighting(highlightStyle),
    theme,
    errorMarkField,
    smartPunctuationFix(),
    EditorView.contentAttributes.of({
      autocorrect: 'off',
      autocapitalize: 'off',
      spellcheck: 'false',
      'aria-label': label,
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) callbacks.onChange(update.state.doc.toString());
    }),
  ];
}

/** Erstellt den Anfangszustand eines Editors. */
export function createEditorState(
  doc: string,
  callbacks: EditorCallbacks,
  language: EditorLanguage,
  label: string,
): EditorState {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.length),
    extensions: editorExtensions(callbacks, language, label),
  });
}
