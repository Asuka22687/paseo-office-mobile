"""Windchill implementation of the Source port. Network modules are imported only when a request is made."""
import binascii, os, time, zlib
from .domain import LABELS, Item, LoginError, Part, WCError, fold

URL = os.environ.get("WINDCHILL_URL", "")
PRODUCT = os.environ.get("WINDCHILL_PRODUCT", "")
HISTORY = "Version,State,LastModified,ModifiedBy,ID"
# Attributes that each site names itself. windchill.env can give another name, as WINDCHILL_FIELD_VENDOR=MAKER, or an empty one to do without it.
SITE = dict({role: role for role in "DESCRIPTION VENDOR PARTNUMBER DESIGNER MATERIAL FINISH".split()}, CUSTOMER="", PROJECT="", PROPOSED="")


def configure(env):
    for role in SITE: SITE[role] = env.get("WINDCHILL_FIELD_" + role, SITE[role]).strip()


def detail():
    names = ",".join(filter(None, (SITE.get(label, label) for label in LABELS)))
    return f"$select={names}&$expand=Uses($select=Quantity;$expand=Uses($select=Number)),Versions($select={HISTORY})"


# Columns of the folder page. Matches Item field order after parent.
COLUMNS = "type_icon number name version state description CUSTOMER PROJECT PROPOSED thePersistInfo_modifyStamp oid".split()


def cells(row, keys):
    """Visible text values. Values on the folder page (rows with oid) are HTML."""
    from html import unescape
    for key in keys:
        value = row.get(key) or ""
        if isinstance(value, dict): value = value.get("Display") or value.get("label") or (value.get("gui") or {}).get("export_value") or ""
        if "oid" in row: value = unescape(value.replace("<br>", " / "))
        value = " ".join(str(value).split())
        yield "" if value == "(Unassignable)" else value.removesuffix(" (Design)") if key in ("Version", "version") else value


def part(row):   # Keep part numbers as-is because some differ only by spaces
    uses = sorted(((use["Uses"] or {}).get("Number", "(part number unavailable)"), str(use["Quantity"])) for use in row["Uses"])
    return Part(row["Number"], *cells(row, [SITE.get(label, label) for label in LABELS[1:]]), tuple(uses), tuple(tuple(cells(v, HISTORY.split(","))) for v in row["Versions"]))


def item(row):   # Folders and objects store descriptions in different columns
    *rest, modified, ident = cells({**row, "description": row.get("description") or row.get("IBA|" + SITE["DESCRIPTION"])},
                                   ["IBA|" + SITE[key] if key in SITE else key for key in COLUMNS])
    return Item("", *rest, modified[:10], ident)


class Windchill:
    """Thread-safe."""

    def __init__(self, user, password, url=URL, product=PRODUCT):
        self._scheme, _, rest = url.strip().rstrip("/").rpartition("://")
        self._host, _, self._base = rest.partition("/")
        self._product, login = product, binascii.b2a_base64(f"{user}:{password}".encode(), newline=False).decode()
        self._headers = {"Authorization": "Basic " + login, "Cookie": "", "Accept-Encoding": "gzip", "Prefer": "odata.maxpagesize=2000"}
        # File created when login is rejected. Avoids retrying for 10 minutes to prevent account lockout
        self._denied = os.path.join(os.environ.get("TEMP") or "/tmp", f"windchill-denied-{zlib.crc32((self._host + login).encode()) % 1000}")

    def _http(self, path, headers=None):
        """GET request. Retries twice on dropped connections or server errors."""
        from http.client import HTTPConnection, HTTPSConnection
        from socket import timeout   # Separate exception from TimeoutError in Python 3.9
        from urllib.parse import quote
        status, headers = 500, headers or self._headers
        for wait in (0, 1, 2):
            if os.path.exists(self._denied) and abs(time.time() - os.path.getmtime(self._denied)) < 600: status = 401   # Also honors markers left by other processes
            if status < 500: break
            time.sleep(wait)
            conn = (HTTPSConnection if self._scheme == "https" else HTTPConnection)(self._host, timeout=5)
            try: conn.connect()
            except Exception as e: raise WCError(f"Windchill server not responding ({self._host})") from e
            try:
                conn.sock.settimeout(60)
                conn.request("GET", quote(f"/{self._base}{path}", "/%?&=$'(),;:"), headers=headers)
                reply = conn.getresponse()
                status, body = reply.status, reply.read()
                if body[:2] == b"\x1f\x8b": body = zlib.decompress(body, 47)
            except timeout as e: raise WCError(f"Windchill server did not respond within 60 seconds ({self._host})") from e
            except Exception as e: status, body = 500, repr(e).encode()
            finally: conn.close()
            if status == 401: open(self._denied, "w").close()
        if status == 401: raise LoginError("401 authentication failed: check username and password (will not retry the same password for 10 minutes to avoid locking the account)")
        if status >= 300:
            words = " ".join(piece.rpartition(">")[2] for piece in body[:3000].decode("utf-8", "replace").split("<")).split()   # Strip tags
            raise WCError(f"HTTP {status}: {' '.join(words)[:200]}")
        headers["Cookie"] = self._headers["Cookie"] = reply.getheader("Set-Cookie", headers["Cookie"]).partition(";")[0]
        return body

    def _json(self, path, headers=None):
        import json
        data = self._http(path, headers)
        if b'@odata.nextLink"' in data.replace(b'"@odata.nextLink"', b""): raise WCError("Partial response received")
        return json.loads(data)

    def _rows(self, path, skip=""):
        """Rows across all pages. nextLink unescapes special characters, so append only $skiptoken to the original URL."""
        page = self._json(f"/servlet/odata{path}{skip}")
        more = page.get("@odata.nextLink")
        return page["value"] + (self._rows(path, "&$skiptoken=" + more.split("$skiptoken=")[1]) if more else [])

    def _map(self, work, items):
        """Runs eight at a time in parallel and returns results in input order."""
        if len(items) < 2: return [work(item) for item in items]
        from concurrent.futures import ThreadPoolExecutor
        self._json("/servlet/odata/PTC/GetCSRFToken()")   # Concurrent logins with a wrong password can lock the account
        with ThreadPoolExecutor(8) as pool: return list(pool.map(work, items))

    def _parts(self, query, since=0):
        """Parts changed since `since`. The server compares Korean dates only, so querying in UTC overlaps by over 9 hours. Full sync fetches in 30-day chunks."""
        def after(at): return time.strftime("LastModified ge %Y-%m-%dT%H:%M:%SZ", time.gmtime(at))
        edges = [since, *(() if since else range(int(time.time()) - 36 * 2_592_000, int(time.time()), 2_592_000)), 4e9]   # Older ones at once, the last 3 years in chunks
        paths = [f"/ProdMgmt/Parts?$filter={after(a)} and not ({after(b)})&{query}" for a, b in zip(edges, edges[1:])]
        return sum(self._map(self._rows, paths), [])

    def parts(self, since):
        """If only an older revision matches, the server returns it, so replace with the latest revision."""
        found = {p.id: p for p in map(part, self._parts(detail(), since))}
        return [found.get(ident) or self.part(ident) for ident in {(p.versions or [(p.id,)])[0][-1] for p in found.values()}]

    def names(self): return [(row["Number"], *cells(row, ["Name", "ID"])) for row in self._parts("$select=Number,Name,ID")]
    def part(self, ident): return part(self._json(f"/servlet/odata/ProdMgmt/Parts('{ident}')?{detail()}"))

    def cad(self, term, limit):
        from urllib.parse import quote
        keys, value = ("Number", "Name", "FileName"), quote(term.replace("'", "''"), "")
        query = " or ".join(f"contains({key},'{value}')" for key in keys)
        rows = self._rows(f"/CADDocumentMgmt/CADDocuments?$filter={query}&$select=ID,Version,State,{','.join(keys)}&$top={limit}")
        return [Item("", "", "", *cells(row, ["FileName", "Version", "State"]), id=row["ID"])
                for row in rows if fold(term) in fold("\t".join(cells(row, keys)))]   # Server treats ? and [ ] as wildcards

    def folders(self, known):
        """Reuse folders with unchanged modified time; read attributes for the rest from their parent folder page."""
        base, query = f"/DataAdmin/Containers('{self._product}')/Folders", "$select=ID,Name,LastModified"
        cabinet = {row["Name"]: row["ID"] for row in self._rows(f"{base}?{query}")}["Default"]
        roots = self._rows(f"{base}('{cabinet}')/Folders?{query}&$filter=Name eq 'Products'&$expand=Folders({query};$levels=max)")
        queue = [("", "/Default", row) for row in roots]
        for _, path, row in queue:   # Iterates while appending to the end
            queue += [(row["ID"], f"{path}/{row['Name']}", child) for child in row.get("Folders", ())]
        stamps = {row["ID"]: row["LastModified"] for _, _, row in queue}
        found = {f.id: f for f in known if f.stamp == stamps.get(f.id)}
        stale = {up for up, _, row in queue if up and row["ID"] not in found}
        found.update((i.id, i) for items in self._map(self.contents, stale) for i in items)
        return [found.get(row["ID"], Item("", "Folder", id=row["ID"]))._replace(parent=path, name=row["Name"], stamp=stamps[row["ID"]] * (row["ID"] in found))
                for _, path, row in queue]   # Clear stamp for folders missing from the page so they are re-read next time

    def contents(self, ident):
        """First chunk embedded in the folder page and subsequent chunks."""
        import json
        headers = dict(self._headers)   # Chunk numbers start at 1 per session; switching to another thread's session returns the wrong folder
        page = self._http(f"/ptc1/comp/folderbrowser_table?ContainerOid={self._product}&oid={ident}"
                          "&u8=1&portlet=poppedup&rightPaneOnly=true", headers).decode("utf-8", "replace")
        chunks, rows = [json.JSONDecoder().raw_decode(page.partition("ExtJSONTableConfig.chunk =")[2])[0]], []
        for _ in range(600):
            for chunk in chunks: rows += chunk.get("data") or []
            if chunk["transmissionState"] not in ("OPEN", "CLOSED"): break   # OPEN means building, CLOSED means ready to fetch
            if not any(chunk.get("data") for chunk in chunks): time.sleep(0.1)
            chunks = self._json(f"/ptc1/ds?ids={chunk['id']}&jsonSupport=true", headers)
        if chunk["transmissionState"] == "COMPLETED" and len(rows) >= chunk["totalCount"]: return sorted(map(item, rows))
        raise WCError(f"Partial folder list received ({len(rows)} rows)")
