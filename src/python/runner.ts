/**
 * Haupt-Thread-Seite des Python-Workers: ein Worker, ein Lauf zur selben Zeit.
 *
 * Abbrechen beendet den Worker. Der nächste Lauf startet einen neuen; Pyodide
 * kommt dann aus dem Browser-Cache und ist nach ein, zwei Sekunden bereit.
 */
import type { PythonError, PythonStream, RunRequest, WorkerMessage } from './protocol';

export interface RunHandlers {
  /** `loading`: Pyodide wird geladen; `running`: das Programm läuft. */
  onPhase(phase: 'loading' | 'running'): void;
  onOutput(stream: PythonStream, text: string): void;
}

export type RunResult =
  | { kind: 'done'; db?: Uint8Array; error?: PythonError }
  | { kind: 'stopped' }
  | { kind: 'loadFailed'; message: string };

export interface PythonRunner {
  run(code: string, db: Uint8Array, handlers: RunHandlers): Promise<RunResult>;
  /** Bricht den laufenden Lauf ab; er endet mit `{ kind: 'stopped' }`. */
  stop(): void;
}

export function createWorkerRunner(): PythonRunner {
  let worker: Worker | null = null;
  let pending: { handlers: RunHandlers; resolve(result: RunResult): void } | null = null;

  function finish(result: RunResult): void {
    const current = pending;
    pending = null;
    current?.resolve(result);
  }

  function discardWorker(): void {
    worker?.terminate();
    worker = null;
  }

  function onMessage(event: MessageEvent<WorkerMessage>): void {
    const message = event.data;
    const handlers = pending?.handlers;
    switch (message.type) {
      case 'loading':
      case 'running':
        handlers?.onPhase(message.type);
        break;
      case 'output':
        handlers?.onOutput(message.stream, message.text);
        break;
      case 'done':
        finish({ kind: 'done', db: message.db, error: message.error });
        break;
      case 'loadFailed':
        discardWorker();
        finish({ kind: 'loadFailed', message: message.message });
        break;
    }
  }

  function ensureWorker(): Worker {
    if (worker === null) {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = onMessage;
      // Z. B. das Worker-Script selbst liess sich nicht laden.
      worker.onerror = (event) => {
        event.preventDefault();
        discardWorker();
        finish({ kind: 'loadFailed', message: event.message || 'worker error' });
      };
    }
    return worker;
  }

  return {
    run(code, db, handlers) {
      if (pending) return Promise.resolve({ kind: 'stopped' });
      return new Promise<RunResult>((resolve) => {
        pending = { handlers, resolve };
        const request: RunRequest = { type: 'run', code, db };
        ensureWorker().postMessage(request);
      });
    },

    stop() {
      if (!pending) return;
      discardWorker();
      finish({ kind: 'stopped' });
    },
  };
}
