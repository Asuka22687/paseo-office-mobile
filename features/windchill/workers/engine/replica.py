"""SQLite implementation of the Store port. Safe across threads and processes."""
import _thread, marshal, sqlite3
from .domain import WCError

TABLES = """
    CREATE TABLE IF NOT EXISTS entry(uid PRIMARY KEY, key, text, data);
    CREATE INDEX IF NOT EXISTS entry_key ON entry(key, text);
    CREATE TABLE IF NOT EXISTS link(uid, target, PRIMARY KEY(uid, target)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS link_target ON link(target);
    CREATE TABLE IF NOT EXISTS sync(id PRIMARY KEY, checked)"""


class Turn:
    """Cross-process lock. Released automatically if the holding process dies."""
    def __init__(self, path): self._path = path
    def __exit__(self, *_): self._db.close()
    def __enter__(self):
        db = sqlite3.connect(self._path, timeout=99, isolation_level=None, check_same_thread=False)
        db.execute("BEGIN EXCLUSIVE")
        self._db = db


class Replica:
    """Stores records of kind (Part or Item) at path, or in memory if path is omitted."""

    def __init__(self, kind, path=":memory:"):
        self._kind, self._path, self._db, self._lock = kind, path, None, _thread.allocate_lock()
        self.turn = _thread.allocate_lock() if path == ":memory:" else Turn(path + ".lock")
        self._run(lambda db: db.executescript(TABLES))

    def _run(self, work):
        """Runs one operation at a time. Clears the file and returns None if corrupt so the next sync reloads from scratch."""
        with self._lock:
            try:
                self._db = self._db or sqlite3.connect(self._path, timeout=30, check_same_thread=False)
                with self._db: return work(self._db)
            except sqlite3.DatabaseError as e:
                if type(e) is not sqlite3.DatabaseError: raise WCError(f"Cannot write store file ({e}): {self._path}") from e
                open(self._path, "w").close()
                self._db.executescript(TABLES)

    def _select(self, where, args):
        sql = "SELECT data FROM entry WHERE " + where.format(",".join("?" * len(args)))
        rows = self._run(lambda db: db.execute(sql, args).fetchall())
        if rows is None: raise WCError("Stored list was corrupted and cleared. Run again to reload from scratch.")
        return [self._kind._make(marshal.loads(data)) for data, in rows]

    def get(self, keys): return self._select("key IN ({})", keys)
    def linked(self, targets): return self._select("uid IN (SELECT uid FROM link WHERE target IN ({}))", targets)
    def find(self, words, limit=-1):
        return self._select("instr(text, ?) AND " * len(words) + "1 ORDER BY key LIMIT ?", [*words, limit])

    def checked(self): return self._run(lambda db: db.execute("SELECT max(checked) FROM sync").fetchone()[0])

    def save(self, rows, checked, replace):
        def work(db):
            for table in ("entry", "link") if replace else (): db.execute("DELETE FROM " + table)
            for row in rows:
                uid, key, texts, links = row.index()
                db.execute("REPLACE INTO entry VALUES(?, ?, ?, ?)", (uid, key, "\t".join(texts), marshal.dumps(tuple(row))))
                db.execute("DELETE FROM link WHERE uid = ?", [uid])
                db.executemany("INSERT INTO link VALUES(?, ?)", [(uid, target) for target in links])
            db.execute("REPLACE INTO sync VALUES(1, ?)", [checked])
        self._run(work)
