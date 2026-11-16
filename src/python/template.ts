/**
 * Anfangsinhalt eines neuen Python-Scratch-Books.
 *
 * `datenbank.sqlite` ist eine Kopie der aktiven Datenbank im Dateisystem des
 * Python-Workers (siehe `worker.ts`). Die Abfrage passt zur Beispieldatenbank.
 */
export const PYTHON_DB_FILE = 'datenbank.sqlite';

export const PYTHON_TEMPLATE = `# SQL aus einem Python-Programm ausführen.
# Die Datei «${PYTHON_DB_FILE}» ist die oben ausgewählte Datenbank.
import sqlite3

verbindung = sqlite3.connect("${PYTHON_DB_FILE}")

# fetchall() liefert das Resultat als Liste von Tupeln: ein Tupel pro Zeile.
zeilen = verbindung.execute(
    "SELECT titel, dauer_sek FROM song ORDER BY dauer_sek DESC LIMIT 5"
).fetchall()
print(zeilen)

# Mit der Liste geht es in Python weiter, zum Beispiel in einer Schleife:
for titel, dauer_sek in zeilen:
    minuten = dauer_sek // 60
    sekunden = dauer_sek % 60
    print(f"{titel}: {minuten}:{sekunden:02d}")

# Nach INSERT, UPDATE oder DELETE die Änderungen mit commit() speichern:
# verbindung.commit()
verbindung.close()
`;
