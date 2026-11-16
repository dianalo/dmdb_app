import { EditorView } from '@codemirror/view';
import { memo, useEffect, useRef } from 'react';
import { createEditorState, setSchema, toSqlNamespace } from '@/editor/cmSetup';
import type { ScratchbookLanguage } from '@/persistence';
import { useDbStore } from '@/store/dbStore';
import styles from './EditorTab.module.css';

interface CodeEditorProps {
  /** Anfangsinhalt; spätere Änderungen dieser Prop werden ignoriert (unkontrolliert). */
  initialDoc: string;
  /** Wird nur beim Erstellen gelesen. */
  language: ScratchbookLanguage;
  label: string;
  onChange(doc: string): void;
  onRun(code: string, offset: number): void;
  /** Liefert die EditorView nach dem Erstellen (und `null` beim Abbauen). */
  onView(view: EditorView | null): void;
}

/**
 * Dünner Wrapper um CodeMirror. Der Editor ist unkontrolliert: React rendert ihn
 * einmal, danach gehört das DOM CodeMirror. Callbacks laufen über Refs, damit
 * neue Funktionsreferenzen keinen Neuaufbau auslösen.
 */
export const CodeEditor = memo(function CodeEditor({
  initialDoc,
  language,
  label,
  onChange,
  onRun,
  onView,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const callbacks = useRef({ onChange, onRun, onView });
  const initial = useRef({ initialDoc, language, label });

  useEffect(() => {
    callbacks.current = { onChange, onRun, onView };
  });

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const isSql = initial.current.language === 'sql';
    const view = new EditorView({
      parent: host,
      state: createEditorState(
        initial.current.initialDoc,
        {
          onChange: (doc) => callbacks.current.onChange(doc),
          onRun: (code, offset) => callbacks.current.onRun(code, offset),
        },
        isSql
          ? { kind: 'sql', schema: toSqlNamespace(useDbStore.getState().errorContext) }
          : { kind: 'python' },
        initial.current.label,
      ),
    });
    viewRef.current = view;
    callbacks.current.onView(view);

    // Schema für Autocomplete nachführen (DDL, Datenbankwechsel), ohne React-Render.
    const unsubscribe = isSql
      ? useDbStore.subscribe((state, previous) => {
          if (state.errorContext !== previous.errorContext) {
            setSchema(view, toSqlNamespace(state.errorContext));
          }
        })
      : undefined;

    return () => {
      unsubscribe?.();
      callbacks.current.onView(null);
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  return <div className={styles.editor} ref={hostRef} />;
});
