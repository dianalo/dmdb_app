import { mdiPlay, mdiStop } from '@mdi/js';
import type { EditorView } from '@codemirror/view';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '@/components/Shell/Icon';
import { Results } from '@/components/Results/Results';
import { SplitPane } from '@/components/SplitPane/SplitPane';
import { markRange, runTarget } from '@/editor/cmSetup';
import { de } from '@/i18n/de';
import type { ScratchbookLanguage } from '@/persistence';
import { usePythonStore } from '@/store/pythonStore';
import { EMPTY_TAB_RESULTS, useResultStore } from '@/store/resultStore';
import { useScratchbookStore } from '@/store/scratchbookStore';
import { useUiStore, type Tab } from '@/store/uiStore';
import { CodeEditor } from './CodeEditor';
import { PythonOutput } from './PythonOutput';
import styles from './EditorTab.module.css';

/** Anfangsinhalt des Editors: Ad-hoc-SQL oder Inhalt des Scratch-Books. */
function initialDocFor(tab: Tab): string {
  if (tab.kind === 'scratchbook' && tab.refId !== undefined) {
    return useScratchbookStore.getState().contents[tab.refId] ?? '';
  }
  return useUiStore.getState().adhocSql;
}

/** Sprache des Tabs; der Ad-hoc-Tab ist immer SQL. */
function languageFor(tab: Tab): ScratchbookLanguage {
  if (tab.kind !== 'scratchbook') return 'sql';
  return (
    useScratchbookStore.getState().list.find((item) => item.id === tab.refId)?.language ?? 'sql'
  );
}

/** Markiert Zeile `line` (1-basiert) im Editor, z. B. die Zeile eines Python-Fehlers. */
function markLine(view: EditorView, line: number): void {
  const { doc } = view.state;
  if (line < 1 || line > doc.lines) return;
  const { from, to } = doc.line(line);
  markRange(view, from, to);
}

/** Editor-Tab: oben der Editor, unten die Ausgabe, dazwischen der Splitter. */
export function EditorTab({ tab, active }: { tab: Tab; active: boolean }) {
  // Nur beim ersten Rendern lesen: der Editor ist danach unkontrolliert.
  const [initialDoc] = useState(() => initialDocFor(tab));
  const [language] = useState(() => languageFor(tab));
  const isPython = language === 'python';

  const viewRef = useRef<EditorView | null>(null);
  const sqlRunning = useResultStore((state) => (state.byTab[tab.id] ?? EMPTY_TAB_RESULTS).running);
  const pythonRunningTab = usePythonStore((state) => state.runningTabId);
  const running = isPython ? pythonRunningTab === tab.id : sqlRunning;
  // Es gibt nur einen Python-Worker: läuft ein anderes Programm, wartet dieser Tab.
  const blocked = isPython && pythonRunningTab !== null && pythonRunningTab !== tab.id;

  const splitRatio = useUiStore((state) => state.splitRatio);
  const maximized = useUiStore((state) => state.outputMaximized);
  const setSplitRatio = useUiStore((state) => state.setSplitRatio);
  const toggleMaximized = useUiStore((state) => state.toggleOutputMaximized);

  const onChange = useCallback(
    (doc: string) => {
      if (tab.kind === 'scratchbook' && tab.refId !== undefined) {
        useScratchbookStore.getState().updateContent(tab.refId, doc);
      } else {
        useUiStore.getState().setAdhocSql(doc);
      }
    },
    [tab.kind, tab.refId],
  );

  const onRun = useCallback(
    (code: string, offset: number) => {
      if (isPython) {
        void usePythonStore
          .getState()
          .run(tab.id, code)
          .then(() => {
            const line = usePythonStore.getState().byTab[tab.id]?.error?.line;
            const view = viewRef.current;
            if (line != null && view) markLine(view, line);
          });
        return;
      }
      void useResultStore
        .getState()
        .run(tab.id, code, offset)
        .then(() => {
          // Das erste fehlerhafte Statement gleich im Editor markieren.
          const failed = useResultStore
            .getState()
            .byTab[tab.id]?.results.find((result) => result.kind === 'error');
          const view = viewRef.current;
          if (failed && view) markRange(view, failed.range[0], failed.range[1]);
        });
    },
    [isPython, tab.id],
  );

  const onView = useCallback((view: EditorView | null) => {
    viewRef.current = view;
  }, []);

  const onRunClick = () => {
    const view = viewRef.current;
    if (!view) return;
    const target = runTarget(view.state, language);
    onRun(target.sql, target.offset);
  };

  const onShowRange = useCallback((range: [number, number]) => {
    const view = viewRef.current;
    if (!view) return;
    markRange(view, range[0], range[1]);
    view.focus();
  }, []);

  const onShowLine = useCallback((line: number) => {
    const view = viewRef.current;
    if (!view) return;
    markLine(view, line);
    view.focus();
  }, []);

  // Versteckte Editoren messen nichts; beim Aktivieren neu messen.
  useEffect(() => {
    if (active) viewRef.current?.requestMeasure();
  }, [active]);

  return (
    <div className={styles.editorTab}>
      <div className={styles.actions}>
        <span className={styles.shortcut}>{de.editor.runShortcut}</span>
        {isPython && running ? (
          <button
            type="button"
            className={styles.stopButton}
            aria-label={de.editor.stopLabel}
            onClick={() => usePythonStore.getState().stop()}
          >
            <Icon path={mdiStop} size={22} />
            <span>{de.editor.stop}</span>
          </button>
        ) : (
          <button
            type="button"
            className={styles.runButton}
            onClick={onRunClick}
            disabled={running || blocked}
            aria-busy={running}
          >
            <Icon path={mdiPlay} size={22} />
            <span>{running ? de.editor.running : de.editor.run}</span>
          </button>
        )}
      </div>
      <SplitPane
        ratio={splitRatio}
        maximized={maximized}
        onRatioChange={setSplitRatio}
        onToggleMaximized={toggleMaximized}
        top={
          <CodeEditor
            initialDoc={initialDoc}
            language={language}
            label={
              isPython ? de.editor.pythonEditorLabel(tab.title) : de.editor.editorLabel(tab.title)
            }
            onChange={onChange}
            onRun={onRun}
            onView={onView}
          />
        }
        bottom={
          isPython ? (
            <PythonOutput tabId={tab.id} onShowLine={onShowLine} />
          ) : (
            <Results tabId={tab.id} onShowRange={onShowRange} />
          )
        }
      />
    </div>
  );
}
