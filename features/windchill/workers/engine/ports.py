"""Contract with the outside world. Structural typing; no inheritance required."""
from typing import ContextManager, Iterable, Optional, Protocol, TypeVar
from .domain import Item, Part

Record = TypeVar("Record", Part, Item)


class Source(Protocol):
    """Part server. Any exception signals failure; WCError messages are shown directly to the user. Signal login failures with LoginError and avoid retrying for a while."""
    def parts(self, since: float) -> Iterable[Part]: """Parts changed since `since` (Unix time); returning earlier ones is allowed. 0 for full list."""
    def names(self) -> Iterable[tuple[str, str, str]]: """(part number, name, ID) for all current parts. Used to detect deletions and renames."""
    def folders(self, known: list[Item]) -> Iterable[Item]: """All folders. known is the previously fetched list and may be reused."""
    def part(self, ident: str) -> Part: """Part looked up by ID. Older versions are allowed."""
    def contents(self, ident: str) -> list[Item]: """Items inside a folder."""
    def cad(self, term: str, limit: int) -> list[Item]: """CAD documents matching term."""


class Store(Protocol[Record]):
    """Replica of one record kind (Part or Item), indexed by (unique name, key, text, targets) from record.index()."""
    turn: ContextManager   # Lock held while syncing with the server. threading.Lock() suffices within a single process
    def get(self, keys: list[str]) -> list[Record]: """Records whose key is in keys."""
    def linked(self, targets: list[str]) -> list[Record]: """Records pointing to any target in targets."""
    def find(self, words: list[str], limit: int = -1) -> list[Record]: """Records whose text contains all words (both pre-folded). Ordered by key; returns all if words is empty or limit is -1."""
    def checked(self) -> Optional[float]: """Last saved checked timestamp, or None."""
    def save(self, rows: list[Record], checked: float, replace: bool) -> None: """Upsert by unique name. If replace is True, clears previous rows first."""
