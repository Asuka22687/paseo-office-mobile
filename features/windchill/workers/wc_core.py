"""Read-only Windchill API. Search rules and the local replica live in engine; credentials, transport, and downloads live here. Reads credentials from the file saved by plugin settings, or .env beside this module."""
from contextlib import contextmanager, nullcontext, suppress
from functools import cache
from pathlib import Path
import os, re, sys, threading, time
from engine import Item, LoginError, Part, Search, WCError
from engine.domain import fold
from engine.odata import PRODUCT, SITE, URL, Windchill, cells, configure
from engine.replica import Replica

HERE = os.path.dirname(os.path.abspath(__file__))


def load_env(path):
    env = {}
    try:
        with open(path, encoding="utf-8-sig") as f:
            for line in f:
                key, sep, value = line.strip().partition("=")
                if not sep or key.startswith("#"): continue
                value = value.strip()
                if len(value) >= 2 and value[0] in "'\"" and value[0] == value[-1]: value = value[1:-1]
                env[key.strip()] = value
    except FileNotFoundError: pass
    except (OSError, UnicodeError) as e: raise WCError(f"Cannot read config file. Check UTF-8 encoding and permissions → {path}") from e
    return env


# Beside the plugin and not in it, so that an update keeps them.
HOME = os.path.join(os.environ.get("LOCALAPPDATA") or HERE, "paseo-office")
KEPT = os.path.join(HOME, "settings", "windchill.env")
LOCAL = os.path.join(HERE, ".env")
SAVED = " ".join(str(os.path.getmtime(path)) for path in (KEPT, LOCAL) if os.path.exists(path))
ENV = load_env(KEPT) or load_env(LOCAL)
configure(ENV)
# Tells the next process which SAVED account Windchill refused. Each try with a wrong password counts towards locking the account.
REFUSED = Path(KEPT + ".refused")


def refused_lately():
    try: return REFUSED.read_text() == SAVED and 0 <= time.time() - REFUSED.stat().st_mtime < 1800
    except (OSError, ValueError): return False


@contextmanager
def one_process():
    """The app and each CLI are processes of their own. Whoever comes second learns whether the account was refused. One that dies lets go of it."""
    import msvcrt
    # Finding the server and hearing its no can take that one 23 seconds.
    lock, until = None, time.monotonic() + 30
    try:
        REFUSED.parent.mkdir(parents=True, exist_ok=True)
        lock = os.open(f"{REFUSED}.lock", os.O_RDWR | os.O_CREAT)
        while True:
            try: msvcrt.locking(lock, msvcrt.LK_NBLCK, 1); break
            except OSError:
                if time.monotonic() > until: break
                time.sleep(.03)
    except OSError: pass
    try: yield
    finally:
        if lock is not None:
            with suppress(OSError): msvcrt.locking(lock, msvcrt.LK_UNLCK, 1)
            os.close(lock)


# ============================================================ Values ===
def text(row, key):
    """What Windchill shows for this field of an answer."""
    return next(cells(row, [key]))


def day(stamp):
    """The date where this PC is. OData has the time in UTC, which in Korea is another day until nine in the morning."""
    from datetime import datetime
    try: return datetime.fromisoformat((stamp or "").replace("Z", "+00:00")).astimezone().date().isoformat()
    except (ValueError, OSError, OverflowError): return (stamp or "")[:10]


def amount(quantity):
    """OData may write a whole number as 1000.0, and a phone would cut that to 100."""
    return "" if quantity == "None" else re.sub(r"\.0+$", "", quantity)


# A pair is one emoji. Any other escape is taken as a whole, so that the text \\ud83d is left as it is.
HALVES = re.compile(rb"\\u[dD][89abAB]..\\u[dD][c-fC-F]..|(\\u[dD][89a-fA-F]..|\xed[\xa0-\xbf].)|\\.", re.S)
def whole(answer):
    """Half an emoji, where Windchill cut a text, is no UTF-8. SQLite takes none, and one would cost all others their place in the list."""
    return HALVES.sub(lambda found: b"?" if found[1] else found[0], answer) if re.search(rb"\\u[dD][89a-fA-F]|\xed[\xa0-\xbf]", answer) else answer


def quoted(value):
    """For between the quotes of a filter."""
    from urllib.parse import quote
    return quote(value.replace("'", "''"), safe="")


# ============================================================ Network ===
def origin(url):
    from urllib.parse import urlsplit
    try:
        u = urlsplit(url)
        if u.scheme not in ("http", "https") or not u.hostname: raise ValueError
        return u.scheme, u.hostname, u.port or (443 if u.scheme == "https" else 80), u.path
    except ValueError as e: raise WCError("Invalid Windchill URL format") from e


def stream_file(response, target, watch=None):
    """Writes downloads in chunks; restarts the temp file on retry. watch is called per chunk and may raise to abort."""
    import gzip
    compressed = response.headers.get("Content-Encoding", "").lower() == "gzip"
    source = gzip.GzipFile(fileobj=response, mode="rb") if compressed else response
    expected = 0 if compressed else int(response.headers.get("Content-Length") or 0)
    try:
        with open(target, "wb") as out:
            while chunk := source.read(256 * 1024):
                out.write(chunk)
                if watch: watch(chunk, out.tell(), expected)
            if expected and out.tell() != expected: raise EOFError("Download size mismatch")
    except OSError as e:
        if e.filename or isinstance(e, PermissionError):
            raise WCError(f"Failed to save temp file: {e}") from e
        raise


class PluginClient(Windchill):
    """The engine's questions, sent with this PC's account: never a wrong password twice, and only to the Windchill that was set."""
    def __init__(self):
        self.url = (ENV.get("WINDCHILL_URL") or URL).rstrip("/")
        super().__init__("", "", self.url, ENV.get("WINDCHILL_PRODUCT") or PRODUCT)
        self._stored = self.user, self._password
        # `trial`: this process only tries an account, which may be the refused one, unlocked since.
        # `hurried`: someone is waiting, so it fails sooner than the CLI and lets the person try again.
        self.refused, self.trial, self.hurried = None, False, False
        self._turn, self._alone, self._proven, self._down = threading.Lock(), threading.Lock(), (None, 0), (0, "")
        self._thread, self._opener = threading.local(), None

    user = property(lambda self: ENV.get("WINDCHILL_USER"))
    _password = property(lambda self: ENV.get("WINDCHILL_PASS"))

    def local(self, url):
        """Scopes the account to the configured Windchill, also where that sends it elsewhere."""
        *server, path = origin(self.url)
        if origin(url)[:3] != tuple(server) or not origin(url)[3].startswith(path + "/"): raise WCError("Refusing to send authenticated request outside Windchill")
        return url

    def reachable(self, timeout=5):
        import socket
        try: socket.create_connection(origin(self.url)[1:3], timeout).close(); return True
        except OSError: return False

    def open(self, request, timeout):
        import urllib.request
        if not self._opener:
            local = self.local
            class Redirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, req, fp, code, msg, headers, newurl):
                    try: local(newurl)
                    except WCError as e: raise WCError(f"HTTP {code}: redirected to another server") from e
                    again = super().redirect_request(req, fp, code, msg, headers, newurl)
                    for name in ("Authorization", "Cookie"): again.add_unredirected_header(name, req.get_header(name, ""))
                    return again
            self._opener = urllib.request.build_opener(Redirect()).open
        return self._opener(request, timeout=timeout)

    def send(self, url, session, timeout, tries, target=None, watch=None):
        """Sent again where the line or the server fails, as nothing is asked here but to read. `session` has the cookie, and gets the new one."""
        import base64, gzip, urllib.error, urllib.request, zlib
        from http.client import HTTPException
        sign = "Basic " + base64.b64encode(f"{self.user}:{self._password}".encode()).decode()
        request = urllib.request.Request(url, headers={"Accept-Encoding": "identity" if target else "gzip", "Prefer": self._headers["Prefer"]})
        for name, value in (("Authorization", sign), ("Cookie", session["Cookie"])): request.add_unredirected_header(name, value)
        for i in range(tries):
            try:
                with self.open(request, timeout) as response:
                    if target: answer = stream_file(response, target, watch)
                    else:
                        answer = response.read()
                        if response.headers.get("Content-Encoding", "").lower() == "gzip": answer = gzip.decompress(answer)
                    if given := response.headers.get("Set-Cookie"): session["Cookie"] = given.partition(";")[0]
                    return answer
            except urllib.error.HTTPError as e:
                with e:
                    if e.code < 500 or i == tries - 1:
                        page = "" if e.code == 401 else e.read(3000).decode("utf-8", "replace")
                        raise WCError(f"HTTP {e.code}: {' '.join(re.sub(r'<[^>]+>', ' ', page).split())[:200]}") from e
            except (OSError, HTTPException, EOFError, zlib.error) as e:
                if i == tries - 1 or isinstance(getattr(e, "reason", e), TimeoutError): raise WCError(f"Connection failed: {e or type(e).__name__}") from e
            time.sleep(2 * (i + 1))

    def allowed(self, account):
        """Fails for an account that Windchill has refused, here or in another process."""
        if account == self.refused or account == self._stored and not self.trial and refused_lately():
            raise LoginError("401 authentication failed: paused for 30 minutes to prevent account lockout → update and save credentials in .env or Paseo settings to retry immediately")

    def prove(self, account, timeout, tries):
        """Everything that is asked at once would send a wrong password, and each time counts towards locking the account. So one small request
        goes ahead of the others, and again after a pause, unless there are no others: True tells that this one is alone until it is answered."""
        asked = time.monotonic()
        with self._turn:
            known = account == self._proven[0]
            # Also right after an answer: it may have been asked for before the password was changed.
            self.allowed(account)
            if known and asked - self._proven[1] < 2: return False
            if known and self._alone.acquire(blocking=False): return True
            # Who waited for one that found no server does not look for it once more.
            if self._down[0] > asked: raise WCError(self._down[1])
            # A session that has ended may be refused as well. Only a new one tells of the account.
            session = {"Cookie": ""}
            with nullcontext() if self.trial else one_process():
                self.allowed(account)
                try:
                    if not self.reachable(): raise WCError(f"Windchill server not responding ({origin(self.url)[1]}) — it may be under maintenance. Try again shortly (contact the server admin if other PCs fail too)")
                    self.send(self.url + "/servlet/odata/PTC/GetCSRFToken()", session, min(timeout, 18), tries)
                except WCError as e:
                    if str(e).startswith("HTTP 401"):
                        self.refused = account
                        if account == self._stored:
                            with suppress(OSError):
                                REFUSED.parent.mkdir(parents=True, exist_ok=True)
                                REFUSED.write_text(SAVED)
                        raise LoginError("401 authentication failed: check username and password") from e
                    if not str(e).startswith("HTTP "):
                        self._down = time.monotonic(), str(e)
                        raise
            if account == self._stored:
                with suppress(OSError): REFUSED.unlink()
            self._proven = account, time.monotonic()
            self._headers["Cookie"] = self._headers["Cookie"] or session["Cookie"]
            return False

    def http(self, url, session=None, *, page=False, timeout=None, tries=None, target=None, watch=None):
        """The answer to one address, or a file in `target`. A session is one for all, unless a page needs its own."""
        account, session = (self.user, self._password), self._headers if session is None else session
        # The account goes along with every request, so a server without HTTPS has to be allowed by hand.
        if not self.url.startswith(("https://", "http://") if ENV.get("WINDCHILL_ALLOW_HTTP") == "1" else "https://") or not self._product.strip():
            raise WCError("Set an HTTPS WINDCHILL_URL and WINDCHILL_PRODUCT in windchill.env")
        if not all(account): raise LoginError("Set WINDCHILL_USER / WINDCHILL_PASS in .env (or enter credentials under per-PC features in Paseo settings)")
        slow = not self.hurried or getattr(self._thread, "patient", False)
        timeout, tries = timeout or (60 if slow else 18), tries or (3 if slow else 1)
        self.local(url)
        alone = self.prove(account, timeout, tries)
        try:
            for last in (False, True):
                kept = session["Cookie"]
                try:
                    answer = self.send(url, session, timeout, tries, target, watch)
                    # The login page of a server that ended the session. Only a folder is a page itself.
                    if not target and (b"ExtJSONTableConfig.chunk =" not in answer if page else answer[:4096].lstrip().startswith(b"<")): raise WCError("HTTP 200: login page")
                    break
                except WCError as e:
                    if not str(e).startswith("HTTP "): raise
                    # A session that ended is told in many ways. If it is neither that nor the account, it is this page.
                    for one in (session, self._headers):
                        if one["Cookie"] == kept: one["Cookie"] = ""
                    if str(e).startswith("HTTP 401"):
                        self._proven = None, 0
                        self.prove(account, timeout, tries)
                    # What follows the first piece of a folder is only in the session that this began in.
                    if last or not kept or session is not self._headers and not page: raise
        finally:
            if alone: self._alone.release()
        self._proven = account, time.monotonic()
        return answer

    # ------------------------------------------------ what the engine asks
    def _http(self, path, headers=None):
        from urllib.parse import quote
        return whole(self.http(self.url + quote(path, "/%?&=$'(),;:"), headers, page=path.startswith("/ptc1/comp/")))

    def rows(self, path, limit=None): return self._rows(path)[:limit]
    def call(self, path): return self._json("/servlet/odata" + path)

    def cabinet_id(self):
        found = next((row["ID"] for row in self.rows(f"/DataAdmin/Containers('{self._product}')/Folders?$select=ID,Name") if row["Name"] == "Default"), None)
        if not found: raise WCError("Root folder not found")
        return found

    @contextmanager
    def patiently(self):
        """Nobody waits for a list of all there is."""
        self._thread.patient = True
        try: yield
        finally: self._thread.patient = False

    def parts(self, since):
        with nullcontext() if since else self.patiently(): return super().parts(since)

    def names(self):
        with self.patiently(): return super().names()

    def folders(self, known):
        before = {folder.id: folder for folder in known}
        with self.patiently(): found = super().folders(known)
        # What was known of one that could not be read now still counts. Without its stamp it is read again the next time.
        return [folder if folder.stamp or folder.id not in before else before[folder.id]._replace(parent=folder.parent, name=folder.name, stamp="") for folder in found]

    def _map(self, work, items):
        patient, failed = getattr(self._thread, "patient", False), []
        def each(item):
            self._thread.patient = patient
            try: return work(item)
            except WCError as e:
                # Of all folders, one that this account may not see, or that fails, says nothing of the others. Many do.
                failed.append(item)
                if work != self.contents or len(failed) > 20 or not str(e).startswith("HTTP "): raise
                return []
        return super()._map(each, items)


client = PluginClient()
DATA = Path(HOME, "windchill")


@cache
def connect(max_age=300):
    """The engine's search in what this PC has of Windchill, which is brought up to date when it is older than `max_age` seconds."""
    import zlib
    try:
        DATA.mkdir(parents=True, exist_ok=True)
        # Those of an account, a server or an engine before this one.
        for file in DATA.iterdir():
            # Another process may have removed it since, as SQLite does with a journal each time a list is written.
            with suppress(OSError):
                if file.name.startswith((".", "Part-", "Item-")) and time.time() - file.stat().st_mtime > 30 * 86400: file.unlink()
    except OSError as e: raise WCError(f"Cannot write to data folder: {DATA} ({e})") from e
    key = zlib.crc32(repr((client.user, client.url, Part._fields, Item._fields)).encode())
    stores = (Replica(kind, str(DATA / f"{kind.__name__}-{key:08x}.db")) for kind in (Part, Item))
    return Search(client, *stores, notify=lambda message: print("[wc]", message, file=sys.stderr), max_age=max_age)


def update(app, store, age=0):
    """Has the list no older than `age`, or fails. By itself the engine goes on with an old one, and says so where only the CLI can be read."""
    before = store.checked()
    if before and abs(time.time() - before) < age: return
    try:
        app.sync(store, 0)
        if store.checked() == before: raise WCError("Failed to sync with Windchill")
    except WCError:
        # Who waited for another process that was refused is only told that it failed.
        client.allowed((client.user, client._password))
        raise
