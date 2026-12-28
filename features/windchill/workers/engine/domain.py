"""Models and rules. Independent of files, network, and UI."""
from collections import namedtuple

LABELS = "Number Version State DESCRIPTION VENDOR PARTNUMBER Source DESIGNER MATERIAL FINISH ModifiedBy LastModified ID Name".split()


class WCError(Exception): """Error whose message can be shown directly to the user."""
class LoginError(WCError): """Wrong username or password. Retrying can lock the account, so report immediately instead of serving cached data."""


def fold(text): return " ".join(text.split()).casefold()   # Comparison key ignoring case and whitespace differences
def line(*values): return " | ".join(filter(None, values))
def short(path): return path.split("/", 4)[-1]   # Path without "/Default/Products/<category>/"


def inner(name):
    """Key of the part number in trailing parentheses of a name, or empty string."""
    _, found, tail = name.rstrip().rpartition("(")
    return fold(tail[:-1]) if found and tail.endswith(")") else ""


class Part(namedtuple("Part", "number version state description vendor partnumber source designer material finish "
                              "modified_by modified id name uses versions",
                      defaults=["", "", "", "", "", "", "", "", "", "", "", "", "", (), ()])):   # Shortening with multiplication breaks mypy
    """Part. uses is (part number, quantity) pairs, versions is newest-first (version, state, modified time, modifier, ID) tuples, and the rest are strings."""
    key = property(lambda self: fold(self.number))   # Part numbers differing only in spaces can collide
    aliases = property(lambda self: {fold(self.partnumber), inner(self.number)} - {"", self.key})   # Display part number → actual assembly

    def __str__(self): return line(self.number.strip(), *self[1:5])

    def index(self):
        """(unique name, key, searchable text, targets) for the store. Aliases are prefixed with = to distinguish them from child part numbers."""
        return (self.number, self.key, [*map(fold, (self.number, self.name, *self[3:6]))],
                {number for number, _ in self.uses} | {"=" + key for key in {fold(self.description), *self.aliases}})


class Item(namedtuple("Item", "parent type number name version state description customer project proposed "
                              "modified id stamp", defaults=["", "", "", "", "", "", "", "", "", "", "", "", ""])):
    """Folder, object in a folder, or CAD document. All values are strings."""
    path = property(lambda self: f"{self.parent}/{self.name}")

    def __str__(self):
        return line(short(self.parent), self.type != "Folder" and self.type, self.number, self.name.lower() != self.number.lower() and self.name,
                    *self[4:7], *(value and label + value for label, value in zip(("customer=", "project=", "proposal="), self[7:10])), self.modified)

    def index(self):
        """A project folder points to the assembly named in its title."""
        return (self.path, fold(self.path), [*map(fold, (self.path.partition("/Products/")[2], *self[4:11]))],
                {inner(self.name) or fold(self.name)} if self.customer or self.project else ())


def only(hits, missing):
    """Single matching candidate. Raises missing if none."""
    if len(hits) == 1: return hits[0]
    raise WCError("\n  ".join([f"{len(hits)} candidates, please be more specific:", *(str(getattr(hit, "path", hit)) for hit in hits[:50])]) if hits else missing)


def match_folders(folders, term):
    """Folders matching by ID or path suffix, otherwise by name containing term. Also accepts IDs outside the list."""
    key = ("/" + fold(term.replace("\\", "/"))).rpartition("/default/")[2].strip("/")   # Git Bash rewrites a leading / to its install path
    hits = [f for f in folders if f.id == term or fold(f.path).endswith("/" + key)] or [f for f in folders if key in fold(f.name)]
    return sorted(hits, key=lambda f: len(f.path)) or [Item("", name=term, id=term)] * term.startswith("OR:")
