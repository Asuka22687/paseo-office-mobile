"""Use cases. Depends only on domain and ports; adapters are injected."""
import time
from .domain import Item, LoginError, Part, WCError, fold, match_folders, only

TYPE_CHECKING = False   # True only for type checkers; importing typing at runtime slows startup
if TYPE_CHECKING: from .ports import Source, Store


class Search:
    """Keeps replicas of server lists (parts and folders) in sync and searches them. Thread-safe."""

    def __init__(self, source: "Source", parts: "Store[Part]", items: "Store[Item]", *, notify=lambda message: None, max_age=300):
        self.source, self.parts, self.items, self.notify, self.max_age = source, parts, items, notify, max_age
        self._retry = {id(parts): 0.0, id(items): 0.0}

    def sync(self, store, age=None, full=False):
        """Syncs with the server if the replica is older than age seconds (max_age for parts, one day for folders). On failure, notifies and keeps the previous copy."""
        if age is None: age = max(self.max_age, 0 if store is self.parts else 86400)
        def fresh():   # Retry even after a recent failure when age is 0
            return checked and not full and (abs(now - checked) < age or before != checked >= asked or age and now < self._retry[id(store)])
        asked, before = now, checked = time.time(), store.checked()
        if fresh(): return
        try:
            with store.turn:   # Wait for any sync already in progress and reuse its result
                now, checked = time.time(), store.checked()
                if fresh(): return
                if checked == before and now - asked > 1: raise WCError("Earlier sync failed to reach the server")
                self._fetch(store, now, 0 if full else checked or 0)
        except Exception as e:
            if not checked or isinstance(e, LoginError): raise
            self._retry[id(store)] = now + min(self.max_age, 300)   # Back off before retrying
            self.notify(f"Refresh failed: {e} → using cache ({time.strftime('%Y-%m-%d %H:%M', time.localtime(checked))})")

    def _fetch(self, store, now, since):
        """Saves changes since `since`. Replaces everything if since is 0."""
        if not since: self.notify("Downloading full list... (~10s)")
        if store is self.parts: rows = list(self.source.parts(since))
        else: rows, since = list(self.source.folders(store.find([]) if since else [])), 0
        if since and now // 86400 != since // 86400:   # Reconcile once a day because deletions, renames, and version rollbacks do not update modified time
            mine, names = {p.number: (p.number, p.name, p.id) for p in (*store.find([]), *rows)}, set(self.source.names())
            if mine.keys() != {number for number, *_ in names} or not names.issuperset(mine.values()): return self._fetch(store, now, 0)
        if not rows and not since: raise WCError("Server returned an empty list")
        store.save(rows, now, not since)

    def _look(self, store, query):
        """Searches the replica; if not found, syncs and retries once (skipped if max_age is a day or longer)."""
        return self.sync(store) or query() or self.sync(store, 5 if self.max_age < 86400 else self.max_age) or query()

    def search(self, term: str, exact: bool = False, limit: int = 30) -> list[Part]:
        """Parts matching term in part number, part name, description, PARTNUMBER, or manufacturer; falls back to all-word match. If exact, matches part number exactly."""
        key = fold(term)
        return self._look(self.parts, lambda: self.parts.get([key]) if exact else self.parts.find([key], limit) or self.parts.find(key.split(), limit))

    def part(self, ident: str, rev: str = "") -> Part:
        """Part specified by part number, ID, or unique search term. Fetches rev from the server if given."""
        self.sync(self.parts)
        ident = ident.strip()
        hits = [self.source.part(ident)] if ident.startswith("OR:") else self.search(ident, True) or self.parts.find([fold(ident)])
        same = [p for p in hits if p.number == ident] or [p for p in hits if fold(p.partnumber) == fold(ident)]
        part = only(same or hits, f"Part '{ident}' not found")
        if not rev: return part
        key = fold(rev).removesuffix(" (design)") + " "   # Trailing view name may be omitted
        same = sorted((v for v in part.versions if (fold(v[0]) + " ").startswith(key)), key=lambda v: len(v[0]))
        return self.source.part(only(same[:1], f"Version {rev} not found (available: {', '.join(v[0] for v in part.versions)})")[-1])

    def related(self, part: Part) -> list[Part]:
        """Related parts linked via PARTNUMBER, DESCRIPTION, or trailing parentheses (such as display part number and actual assembly), including ones differing only by spaces."""
        near = self.parts.linked(["=" + part.key]) + self.parts.get([part.key, *part.aliases])
        return list({p.number: p for p in near if p.number != part.number}.values())

    def bom(self, ident: str, rev: str = "", depth: int = 0) -> tuple[Part, list[tuple[int, Part, str]]]:
        """(part, [(level, child part, quantity)]). depth=0 expands all levels."""
        def walk(node, above):
            found = {p.number: p for p in self.parts.get([fold(number) for number, _ in node.uses])}
            for number, count in node.uses:
                child = found.get(number, Part(number))
                yield len(above), child, count
                if child.uses and len(above) + 1 != depth and number not in above: yield from walk(child, (*above, number))
        part = self.part(ident, rev)
        return part, list(walk(part, ()))

    def parents(self, ident: str, depth: int = 1) -> list[tuple[int, Part, list[Item], bool]]:
        """[(level, parent part, project folders, duplicate)]. Expands once at the shallowest level; searches folders only when depth >= 2."""
        queue: list[tuple[tuple[str, ...], Part, bool]] = [((), self.part(ident), False)]
        seen = {queue[0][1].number}
        for path, part, again in queue:   # Breadth-first search appending to the queue
            if again or len(path) == depth: continue
            ups = {p.number: p for p in self.parts.linked([part.number, *(p.number for p in self.related(part))])}
            queue += [((*path, number), up, number in seen) for number, up in ups.items()]
            if len(path) + 1 < depth: seen.update(ups)
        if depth > 1 and queue[1:]:
            try: self.sync(self.items)
            except LoginError: raise
            except Exception as e: self.notify(f"Project name omitted: {e}")
        return [(len(path) - 1, up, self.items.linked([up.key]) if depth > 1 else [], again)
                for path, up, again in sorted(queue[1:], key=lambda row: row[0])]

    def folders(self, words: list[str]) -> list[Item]:
        """Project folders containing all words."""
        return self._look(self.items, lambda: self.items.find([*map(fold, words)]))

    def list_folder(self, term: str) -> tuple[Item, list[Item]]:
        """(folder, items inside it)"""
        folder = only(self._look(self.items, lambda: match_folders(self.items.find([]), term.strip())), f"Folder '{term}' not found")
        return folder, self.source.contents(folder.id)

    def cad(self, term: str, limit: int = 30) -> list[Item]: return self.source.cad(term.strip(), limit)
