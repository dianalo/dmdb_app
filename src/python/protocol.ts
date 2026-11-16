/**
 * Nachrichten zwischen Haupt-Thread (`runner.ts`) und Python-Worker (`worker.ts`).
 */

/** Ausgabekanal: `out` = stdout, `err` = stderr. */
export type PythonStream = 'out' | 'err';

/** Ein Python-Fehler, für die Anzeige aufbereitet (siehe `driver.py`). */
export interface PythonError {
  /** Name der Exception, z. B. `NameError`. */
  type: string;
  /** Letzte Zeile der Meldung ohne den Typ, z. B. «name 'x' is not defined». */
  message: string;
  /** Zeile im Editor (1-basiert) oder `null`, wenn sie nicht im Programm liegt. */
  line: number | null;
  /** Traceback ohne die Frames von Pyodide und `driver.py`. */
  traceback: string;
}

export interface RunRequest {
  type: 'run';
  code: string;
  /** Die aktive Datenbank als SQLite-Datei. */
  db: Uint8Array;
}

export type WorkerMessage =
  /** Pyodide wird geladen (nur beim ersten Lauf eines Workers). */
  | { type: 'loading' }
  /** Pyodide ist bereit, das Programm läuft. */
  | { type: 'running' }
  | { type: 'output'; stream: PythonStream; text: string }
  /**
   * Lauf beendet. `db` ist nur gesetzt, wenn sich die Datenbankdatei verändert hat,
   * auch nach einem Fehler: Was vorher mit `commit()` gespeichert wurde, bleibt.
   */
  | { type: 'done'; db?: Uint8Array; error?: PythonError }
  /** Pyodide konnte nicht geladen werden (z. B. offline). */
  | { type: 'loadFailed'; message: string };
