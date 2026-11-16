/**
 * Python-Worker: lädt Pyodide beim ersten Lauf vom CDN und führt Programme aus.
 *
 * Jeder Lauf bekommt eine frische Kopie der aktiven Datenbank als Datei
 * `datenbank.sqlite`. Hat das Programm die Datei verändert (nach `commit()`),
 * geht sie zurück an den Haupt-Thread. Abbrechen heisst: der Haupt-Thread
 * beendet den ganzen Worker (`runner.ts`), darum braucht es hier nichts dafür.
 */
import driver from './driver.py?raw';
import type { PythonError, PythonStream, RunRequest, WorkerMessage } from './protocol';
import { PYTHON_DB_FILE } from './template';

/** Fest gewählte Version, damit sich das Verhalten nicht unbemerkt ändert. */
const PYODIDE_VERSION = '314.0.7';
const PYODIDE_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
const DB_PATH = `/home/pyodide/${PYTHON_DB_FILE}`;

/** Der Teil der Pyodide-API, den der Worker braucht. */
interface Pyodide {
  runPython(code: string, options?: { filename?: string }): unknown;
  setStdout(options: { batched(text: string): void }): void;
  setStderr(options: { batched(text: string): void }): void;
  globals: { get(name: string): unknown };
  FS: {
    writeFile(path: string, data: Uint8Array): void;
    readFile(path: string): Uint8Array;
    unlink(path: string): void;
  };
}

type LoadPyodide = (options: { indexURL: string }) => Promise<Pyodide>;

const scope = self as unknown as {
  postMessage(message: WorkerMessage): void;
  onmessage: ((event: MessageEvent<RunRequest>) => void) | null;
};

const post = (message: WorkerMessage): void => scope.postMessage(message);

/* ---------- Ausgabe ---------- */

// Ausgaben sammeln und gebündelt schicken: ein `print` in einer Schleife mit
// 10 000 Durchläufen soll nicht 10 000 Nachrichten erzeugen.
const FLUSH_CHARS = 8192;
const FLUSH_MS = 50;
let buffer = '';
let bufferStream: PythonStream = 'out';
let lastFlush = 0;

function flush(): void {
  if (buffer) post({ type: 'output', stream: bufferStream, text: buffer });
  buffer = '';
  lastFlush = performance.now();
}

function write(stream: PythonStream, line: string): void {
  if (stream !== bufferStream) {
    flush();
    bufferStream = stream;
  }
  buffer += `${line}\n`;
  if (buffer.length >= FLUSH_CHARS || performance.now() - lastFlush >= FLUSH_MS) flush();
}

/* ---------- Pyodide ---------- */

let pyodidePromise: Promise<Pyodide> | null = null;

async function load(): Promise<Pyodide> {
  const module = (await import(/* @vite-ignore */ `${PYODIDE_URL}pyodide.mjs`)) as {
    loadPyodide: LoadPyodide;
  };
  const pyodide = await module.loadPyodide({ indexURL: PYODIDE_URL });
  pyodide.setStdout({ batched: (text) => write('out', text) });
  pyodide.setStderr({ batched: (text) => write('err', text) });
  pyodide.runPython(driver, { filename: '<dmdb>' });
  return pyodide;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function removeIfExists(pyodide: Pyodide, path: string): void {
  try {
    pyodide.FS.unlink(path);
  } catch {
    // gibt es nicht
  }
}

scope.onmessage = async (event) => {
  const { code, db } = event.data;

  if (pyodidePromise === null) {
    post({ type: 'loading' });
    pyodidePromise = load();
  }
  let pyodide: Pyodide;
  try {
    pyodide = await pyodidePromise;
  } catch (error) {
    pyodidePromise = null;
    post({ type: 'loadFailed', message: error instanceof Error ? error.message : String(error) });
    return;
  }

  post({ type: 'running' });
  // Ein Journal eines abgebrochenen Laufs würde SQLite beim Öffnen zurückspielen.
  removeIfExists(pyodide, `${DB_PATH}-journal`);
  pyodide.FS.writeFile(DB_PATH, db);
  lastFlush = performance.now();

  const run = pyodide.globals.get('_dmdb_run') as (source: string) => string | undefined;
  const result = run(code);
  flush();
  const error = result === undefined ? undefined : (JSON.parse(result) as PythonError);

  let after: Uint8Array | undefined;
  try {
    after = pyodide.FS.readFile(DB_PATH);
  } catch {
    // Das Programm hat die Datei gelöscht; die Datenbank bleibt, wie sie war.
  }
  post({ type: 'done', db: after && !sameBytes(after, db) ? after : undefined, error });
};
