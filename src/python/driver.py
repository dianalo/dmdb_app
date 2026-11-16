# Läuft einmal pro Worker, bevor das erste Programm startet (siehe worker.ts).
# Die Programme der Schüler:innen laufen unter dem Dateinamen «<exec>», dieser
# Code unter «<dmdb>», damit Tracebacks nur Zeilen aus dem Programm zeigen.
import gc
import json
import os
import sqlite3
import sys
import traceback

_sqlite_connect = sqlite3.connect


def _connect(*args, **kwargs):
    # Wie in den SQL-Tabs: Fremdschlüssel werden geprüft.
    connection = _sqlite_connect(*args, **kwargs)
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


_connect.__doc__ = _sqlite_connect.__doc__
sqlite3.connect = _connect


def _no_input(prompt=""):
    raise RuntimeError("input() geht hier nicht. Schreibe die Werte direkt ins Programm.")


def _dmdb_run(code):
    """Führt ein Programm aus; liefert None oder den Fehler als JSON."""
    os.chdir("/home/pyodide")
    namespace = {"__name__": "__main__", "input": _no_input}
    try:
        exec(compile(code, "<exec>", "exec"), namespace)
    except SystemExit:
        # exit() beendet nur das Programm, nicht Python im Worker.
        pass
    except BaseException as error:
        tb = error.__traceback__
        while tb is not None and tb.tb_frame.f_code.co_filename != "<exec>":
            tb = tb.tb_next
        line = None
        if isinstance(error, SyntaxError) and error.filename == "<exec>":
            line = error.lineno
        for frame in traceback.extract_tb(tb):
            if frame.filename == "<exec>":
                line = frame.lineno
        return json.dumps(
            {
                "type": type(error).__name__,
                "message": error.msg if isinstance(error, SyntaxError) else str(error),
                "line": line,
                "traceback": "".join(traceback.format_exception(type(error), error, tb)).rstrip(),
            }
        )
    finally:
        sys.stdout.flush()
        sys.stderr.flush()
        # Nicht geschlossene Verbindungen schliessen (offene Transaktionen werden
        # dabei zurückgerollt), bevor der Worker die Datei zurückliest.
        namespace.clear()
        gc.collect()
    return None
