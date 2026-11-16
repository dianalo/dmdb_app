import { mdiAlertCircleOutline, mdiCheckCircleOutline, mdiCrosshairsGps, mdiStop } from '@mdi/js';
import { useEffect, useRef } from 'react';
import { ErrorBox } from '@/components/Results/ErrorBox';
import { Icon } from '@/components/Shell/Icon';
import { de } from '@/i18n/de';
import type { PythonError } from '@/python/protocol';
import { EMPTY_PYTHON_TAB, usePythonStore, type PythonTabState } from '@/store/pythonStore';
import styles from '@/components/Results/Results.module.css';

interface PythonOutputProps {
  tabId: string;
  /** Markiert eine Zeile (1-basiert) im Editor. */
  onShowLine?: (line: number) => void;
}

/** Kurzer Status für Screenreader; Fehler sind selbst `role="alert"`. */
function announcement(tab: PythonTabState): string {
  if (tab.phase === 'loading') return de.python.loading;
  if (tab.phase === 'running') return de.editor.running;
  if (tab.outcome === 'stopped') return de.python.stopped;
  if (tab.outcome === 'finished' && !tab.error) return de.python.finished;
  return '';
}

/**
 * Ausgabe eines Python-Scratch-Books, wie die Konsole in WebTigerPython:
 * stdout normal, stderr und Fehler rot, darunter der Status des Laufs.
 */
export function PythonOutput({ tabId, onShowLine }: PythonOutputProps) {
  const tab = usePythonStore((state) => state.byTab[tabId] ?? EMPTY_PYTHON_TAB);
  const scrollRef = useRef<HTMLElement>(null);
  const running = tab.phase !== 'idle';

  // Neue Ausgabe ans Ende scrollen, solange das Programm läuft.
  useEffect(() => {
    const element = scrollRef.current;
    if (element && running) element.scrollTop = element.scrollHeight;
  }, [tab.output, running]);

  const started = running || tab.ranAt !== undefined;

  return (
    <section
      ref={scrollRef}
      className={styles.output}
      aria-label={de.results.label}
      aria-busy={running}
    >
      <p className={styles.srOnly} role="status">
        {announcement(tab)}
      </p>
      {!started && <p className={styles.empty}>{de.python.empty}</p>}
      {tab.phase === 'loading' && <p className={styles.empty}>{de.python.loading}</p>}

      {tab.output.length > 0 && (
        <pre className={styles.console}>
          {tab.output.map((chunk, index) => (
            <span key={index} data-stream={chunk.stream}>
              {chunk.text}
            </span>
          ))}
        </pre>
      )}
      {tab.truncated && <p className={styles.note}>{de.python.truncated}</p>}

      {tab.error && (
        <PythonErrorBox
          error={tab.error}
          onShow={
            onShowLine && tab.error.line !== null
              ? () => onShowLine(tab.error?.line ?? 1)
              : undefined
          }
        />
      )}
      {tab.outcome === 'loadFailed' && (
        <ErrorBox
          error={{ title: de.python.loadFailed, hint: de.python.loadFailedHint, original: '' }}
          afterOthers={false}
        />
      )}
      {tab.persistError && (
        <ErrorBox
          error={{
            ...tab.persistError,
            title: de.results.persistFailed,
            hint: tab.persistError.title,
          }}
          afterOthers={false}
        />
      )}
      {(tab.db === 'conflict' || tab.db === 'invalid') && (
        <p className={styles.note}>
          {tab.db === 'conflict' ? de.python.conflict : de.python.invalidDb}
        </p>
      )}

      {tab.phase === 'idle' && tab.ranAt !== undefined && tab.outcome !== 'loadFailed' && (
        <p className={styles.summary}>
          <Icon path={tab.outcome === 'stopped' ? mdiStop : mdiCheckCircleOutline} size={18} />
          <span className={styles.summaryText}>
            {tab.outcome === 'stopped'
              ? de.python.stopped
              : tab.output.length === 0 && !tab.error
                ? de.python.noOutput
                : de.python.finished}
          </span>
          {tab.ms !== undefined && (
            <span className={styles.duration}>{de.results.duration(tab.ms)}</span>
          )}
        </p>
      )}
      {tab.db === 'saved' && !tab.persistError && (
        <p className={styles.dbSaved}>{de.python.dbSaved}</p>
      )}
    </section>
  );
}

/** Roter Fehlerblock eines Python-Fehlers mit Traceback und Sprung zur Zeile. */
function PythonErrorBox({ error, onShow }: { error: PythonError; onShow?: () => void }) {
  return (
    <div className={styles.error} role="alert" onClick={onShow}>
      <p className={styles.errorTitle}>
        <Icon path={mdiAlertCircleOutline} size={20} />
        <span>{de.python.errorTitle(error.type, error.line)}</span>
      </p>
      {error.message && <p className={styles.errorText}>{error.message}</p>}
      <details className={styles.errorDetails} onClick={(event) => event.stopPropagation()}>
        <summary>{de.python.traceback}</summary>
        <code>{error.traceback}</code>
      </details>
      {onShow && (
        <button
          type="button"
          className={styles.errorShow}
          onClick={(event) => {
            event.stopPropagation();
            onShow();
          }}
        >
          <Icon path={mdiCrosshairsGps} size={18} />
          <span>{de.results.errorShow}</span>
        </button>
      )}
    </div>
  );
}
