/**
 * Läufe der Python-Scratch-Books, pro Tab. Es läuft höchstens ein Programm
 * zur selben Zeit, weil es nur einen Python-Worker gibt.
 */
import { create } from 'zustand';
import { translateThrown, type TranslatedError } from '@/db';
import type { PythonError, PythonStream } from '@/python/protocol';
import { createWorkerRunner, type PythonRunner } from '@/python/runner';
import { useDbStore } from './dbStore';
import { useUiStore } from './uiStore';

/** Ab dieser Länge wird die Ausgabe abgeschnitten (Endlosschleife mit `print`). */
export const MAX_OUTPUT_CHARS = 200_000;

export interface OutputChunk {
  stream: PythonStream;
  text: string;
}

export interface PythonTabState {
  /** `loading`: Pyodide wird geladen; `running`: das Programm läuft. */
  phase: 'idle' | 'loading' | 'running';
  output: OutputChunk[];
  outputChars: number;
  truncated: boolean;
  /** ISO-Zeitstempel des letzten abgeschlossenen Laufs. */
  ranAt?: string;
  ms?: number;
  /** Wie der letzte Lauf endete. */
  outcome?: 'finished' | 'stopped' | 'loadFailed';
  error?: PythonError;
  /** Was mit Änderungen an der Datenbank geschah. */
  db?: 'saved' | 'conflict' | 'invalid';
  /** Gesetzt, wenn das Speichern der veränderten Datenbank scheiterte. */
  persistError?: TranslatedError;
}

export interface PythonState {
  byTab: Record<string, PythonTabState>;
  /** Tab, dessen Programm gerade läuft, sonst `null`. */
  runningTabId: string | null;
  run(tabId: string, code: string): Promise<void>;
  stop(): void;
}

const EMPTY: PythonTabState = { phase: 'idle', output: [], outputChars: 0, truncated: false };

let runner: PythonRunner | null = null;
/** Stopp vor dem Start des Runners (während des Snapshots) darf nicht verloren gehen. */
let stopRequested = false;
const getRunner = (): PythonRunner => (runner ??= createWorkerRunner());

/** Nur für Tests: einen anderen Runner verwenden. */
export function setPythonRunnerForTests(next: PythonRunner): void {
  runner = next;
  usePythonStore.setState({ byTab: {}, runningTabId: null });
}

/** Hängt Text an; gleicher Kanal wird zusammengefasst, zu lange Ausgabe abgeschnitten. */
export function appendOutput(
  tab: PythonTabState,
  stream: PythonStream,
  text: string,
): Pick<PythonTabState, 'output' | 'outputChars' | 'truncated'> {
  if (tab.truncated) return tab;
  const room = MAX_OUTPUT_CHARS - tab.outputChars;
  const piece = text.length > room ? text.slice(0, room) : text;
  const last = tab.output.at(-1);
  const output =
    last?.stream === stream
      ? [...tab.output.slice(0, -1), { stream, text: last.text + piece }]
      : [...tab.output, { stream, text: piece }];
  return { output, outputChars: tab.outputChars + piece.length, truncated: piece !== text };
}

export const usePythonStore = create<PythonState>()((set, get) => {
  function patch(tabId: string, next: Partial<PythonTabState>): void {
    set((state) => ({
      byTab: { ...state.byTab, [tabId]: { ...(state.byTab[tabId] ?? EMPTY), ...next } },
    }));
  }

  return {
    byTab: {},
    runningTabId: null,

    async run(tabId, code) {
      if (get().runningTabId !== null) return;
      set({ runningTabId: tabId });
      stopRequested = false;
      patch(tabId, { ...EMPTY, phase: 'running' });
      const started = performance.now();
      const done = (next: Partial<PythonTabState>) => {
        patch(tabId, {
          phase: 'idle',
          ranAt: new Date().toISOString(),
          ms: performance.now() - started,
          ...next,
        });
        set({ runningTabId: null });
      };

      try {
        const snapshot = await useDbStore.getState().snapshotActive();
        if (stopRequested) {
          done({ outcome: 'stopped' });
          return;
        }
        const result = await getRunner().run(code, snapshot.bytes, {
          onPhase: (phase) => patch(tabId, { phase }),
          onOutput: (stream, text) =>
            patch(tabId, appendOutput(get().byTab[tabId] ?? EMPTY, stream, text)),
        });
        if (result.kind !== 'done') {
          done({ outcome: result.kind });
          return;
        }
        let db: PythonTabState['db'];
        let persistError: TranslatedError | undefined;
        if (result.db) {
          const replaced = await useDbStore.getState().replaceActive(snapshot, result.db);
          db = replaced.status;
          if (replaced.status === 'saved') persistError = replaced.persist.error;
        }
        done({ outcome: 'finished', error: result.error, db, persistError });
      } catch (error) {
        // Unerwartet (z. B. keine Datenbank offen): als Speicherfehler zeigen.
        done({ outcome: 'finished', persistError: translateThrown(error) });
      }
    },

    stop() {
      if (get().runningTabId === null) return;
      stopRequested = true;
      getRunner().stop();
    },
  };
});

// Geschlossene Tabs vergessen ihre Ausgabe (wie in `resultStore`).
function dropClosedTabs(): void {
  const open = new Set(useUiStore.getState().tabs.map((tab) => tab.id));
  const { byTab, runningTabId } = usePythonStore.getState();
  const stale = Object.keys(byTab).filter((id) => !open.has(id) && id !== runningTabId);
  if (stale.length === 0) return;
  const next = { ...byTab };
  for (const id of stale) delete next[id];
  usePythonStore.setState({ byTab: next });
}

useUiStore.subscribe((state, previous) => {
  if (state.tabs !== previous.tabs) dropClosedTabs();
});

usePythonStore.subscribe((state, previous) => {
  if (state.byTab !== previous.byTab) dropClosedTabs();
});

/** Leerer Zustand für Tabs ohne Lauf (stabile Referenz für Selektoren). */
export const EMPTY_PYTHON_TAB = EMPTY;
