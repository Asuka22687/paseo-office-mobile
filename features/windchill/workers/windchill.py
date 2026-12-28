"""Windchill for the app: answers one JSON request a line until its input ends."""
from concurrent.futures import ThreadPoolExecutor
from functools import cache
from pathlib import Path
from threading import Lock
import base64, json, os, re, sys, time, urllib.parse

# Python -I omits the script directory. The CLI and this worker share one API.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import wc_core as wc

CAD = "/CADDocumentMgmt/CADDocuments"
# What the site calls the description.
ABOUT = wc.SITE["DESCRIPTION"]
CAD_ID = re.compile(r"OR:wt\.epm\.EPMDocument:\d+")
PART_ID = re.compile(r"OR:wt\.part\.WTPart:\d+")
FOLDER_ID = re.compile(r"OR:wt\.folder\.(?:SubFolder|Cabinet):[0-9]+")
FORMATS = (".step", ".stp", ".dwg", ".dxf", ".pdf")
LIMIT = 200 * 1024 * 1024
KEEP = 3 * 86400
# Seconds. Whoever opens or looks for something asks for what was changed since, but not again for each step on the way.
AGE, DAY = 10, 86400
# Threads for the parts of one answer: as many as the app asks about items at a time.
ASIDE = ThreadPoolExecutor(6)


def url(s):
    return wc.client.local(urllib.parse.quote(s, safe=":/?&=%"))

def info_of(folder):
    return " · ".join(filter(None, (folder.customer, folder.project, folder.proposed)))

def item(n, name, version, state, kind, key="", vendor="", modified="", description=""):
    return dict(number=n, name=name or n, version=version, state=state, kind=kind, key=key, vendor=vendor, modified=wc.day(modified), description=description)

def part_item(p):
    return item(p.number.strip(), p.description, p.version, p.state, "Part", p.id, p.vendor, p.modified, p.description)


def tree(refresh):
    """Every folder below Products: path, id, info, modified, description."""
    app = wc.connect(AGE)
    # Those of yesterday are good enough where the new ones do not come.
    if refresh or not app.items.checked(): wc.update(app, app.items)
    else: app.sync(app.items, DAY)
    # Named as in a list of one folder, which has single spaces.
    return [("/".join(" ".join(name.split()) for name in folder.path.split("/")), folder.id, info_of(folder), folder.modified, folder.description) for folder in app.items.find([])]

def folder(key):
    if key == "/Default": key = wc.client.cabinet_id()
    elif key == "/Default/Products":
        # Asked for by its path until the PC has read the tree, which has its ID.
        key = next((x["id"] for x in folder("/Default")["folders"] if x["name"] == "Products"), None)
        if not key: raise wc.WCError("Products folder not found")
    if not FOLDER_ID.fullmatch(key): raise ValueError("folder")
    rows = wc.client.contents(key)
    folders = [dict(id=x.id, name=x.name, info=info_of(x), description=x.description, modified=x.modified) for x in rows if x.type == "Folder" and x.name and FOLDER_ID.fullmatch(x.id)]
    items = [item(x.number, x.description or x.name, x.version, x.state, x.type or "Document", x.id, modified=x.modified, description=x.description) for x in rows if x.number]
    return dict(folders=folders, items=items)

def parts():
    """The search of the engine, which knows all parts as they are in Windchill now."""
    app = wc.connect(AGE)
    wc.update(app, app.parts, AGE)
    return app

@cache
def ahead():
    """Whoever looks into a folder often looks for a part next. The first time that takes ten seconds, and on a new day two."""
    ASIDE.submit(parts)

def cad(filter_, limit=40):
    return wc.client.rows(f"{CAD}?$filter={filter_}&$select=ID,Number,FileName,Version,{ABOUT and ABOUT + ','}State,LastModified&$top={limit}", limit)

def bom(number, key):
    """Resolve a single WTPart revision. Never guess by a partial description."""
    app, exact = parts(), PART_ID.fullmatch(key)
    bare = lambda name: re.sub(r"\.(?:iam|ipt|asm|prt|idw|dwg|step|stp)$", "", name.strip(), flags=re.I)
    if not exact: number = bare(number)
    near = app.parts.get([wc.fold(number)])
    # The number of a drawing out of a folder's list has single spaces, whatever its part has. Where several parts differ only there, Windchill tells its own.
    if len(near) > 1 and CAD_ID.fullmatch(key): number = bare(models_of(number, key)[0]["Number"])
    found = [p for p in near if (p.id == key if exact else p.number.strip().casefold() == number.strip().casefold())] or ([] if exact else near)
    # Only the latest revision of each is known here.
    if exact and not found: found = [wc.client.part(key)]
    if len(found) != 1: return dict(root=None, rows=[])
    [root] = found
    below = {p.number: p for p in app.parts.get([wc.fold(n) for n, _ in root.uses])}
    rows = [(p.id, p.number.strip(), p.description, p.version, p.vendor, wc.amount(quantity)) for n, quantity in root.uses for p in [below.get(n) or wc.Part(n)]]
    return dict(root=dict(number=root.number.strip(), version=root.version), rows=rows)

def search(q):
    if q.startswith("="):
        app = parts()
        return [part_item(p) for n in dict.fromkeys(wc.fold(n) for n in q[1:].split(",") if n.strip()) for p in app.search(n, exact=True)]
    k = wc.quoted(q)
    models = ASIDE.submit(cad, f"contains(Number,'{k}') or contains(FileName,'{k}')" + (ABOUT and f" or contains({ABOUT},'{k}')"))
    app = parts()
    # The engine goes by the alphabet, and 50 others that tell of this number may come before it.
    results = [part_item(p) for p in list(dict.fromkeys([*app.parts.get([wc.fold(q)]), *app.search(q, limit=50)]))[:50]]
    for x in models.result():
        desc = wc.text(x, ABOUT)
        # Windchill takes ? and [ ] for any letter.
        if wc.fold(q) in "\n".join(map(wc.fold, (x["Number"], x["FileName"], desc))):
            results.append(item(x["Number"], desc or x["FileName"], wc.text(x, "Version"), wc.text(x, "State"), "CAD", x["ID"], modified=x.get("LastModified"), description=desc))
    return sorted(results, key=lambda r: r["number"].lower() != q.lower())


def models_of(n, key):
    if CAD_ID.fullmatch(key):
        # A folder's list has the number with single spaces.
        return [wc.client.call(f"{CAD}('{key}')?$select=ID,Number,FileName,Version")]
    # That of a part may so be the number of another one, or of none. The PC knows the part by its ID, but for one that is newer than its list.
    if PART_ID.fullmatch(key) and " " in n: n = (next((p for p in wc.connect(AGE).parts.get([wc.fold(n)]) if p.id == key), None) or wc.client.part(key)).number.strip()
    # "PIN 3" also finds "PIN 3.5" and all others that go on after a dot. Its own are not to be cut off behind them.
    k = wc.quoted(n)
    models = cad(f"Number eq '{k}' or startswith(Number,'{k}.')", 200)
    # Only the file's own ending may follow the number: "PIN 3.5" is not a file of "PIN 3".
    ending = lambda x: Path(x["FileName"]).suffix.lower()
    models = [x for x in models if x["Number"].casefold() in (n.casefold(), n.casefold() + ending(x))]
    return sorted(models, key=lambda x: ending(x) not in (".iam", ".ipt", ".prt", ".asm"))

def reps(key):
    if not CAD_ID.fullmatch(key): raise ValueError("cad")
    return wc.client.rows(f"{CAD}('{key}')/Representations")

def representation(key):
    rs = reps(key)
    return next((r for r in rs if r.get("DefaultRepresentation")), rs[0] if rs else {})

def offered(key, r, hints):
    """The files the app can open. `hints` gets where they are, which saves a download from asking for it again."""
    files = [f for f in r.get("AdditionalFiles") or [] if Path(f["FileName"]).suffix.lower() in FORMATS]
    hints.extend(dict(key=key, file={k: f.get(k) for k in ("ID", "FileName", "FileSize", "LastModified", "URL")}) for f in files)
    return [dict(id=str(f["ID"]), name=f["FileName"], size=int(f.get("FileSize") or 0)) for f in files]

def drawings(items, hints):
    def files(x):
        keys = [x["id"]] if CAD_ID.fullmatch(x["id"]) else [m["ID"] for m in models_of(x["number"], x["id"])]
        return [dict(shown, id=key, file=shown["id"], stale=bool(r.get("OutOfDate"))) for key in keys for r in [representation(key)] for shown in offered(key, r, hints)]
    def each(x):
        try: return files(x)
        except wc.LoginError: raise
        except (wc.WCError, ValueError, KeyError): return None  # the others are still worth having
    return list(ASIDE.map(each, items))

def thumbnail(r):
    link = (r.get("TwoDThumbnailURL") or {}).get("URL")
    try: b = wc.client.http(url(link)) if link else b""
    except wc.LoginError: raise
    except (ValueError, wc.WCError): b = b""
    if len(b) >= 750000 or not b.startswith((b"\xff\xd8", b"\x89PNG")): return ""
    return "data:image/" + ("png" if b.startswith(b"\x89") else "jpeg") + ";base64," + base64.b64encode(b).decode()

def preview(n, key, hints):
    import struct, zlib
    from ol_preview import decode
    look = lambda key: ASIDE.submit(representation, key)
    # A drawing is looked into while its name is read.
    ahead = [look(key)] if CAD_ID.fullmatch(key) else []
    models, out, failed = models_of(n, key), [], []
    # Start the first usable mesh while other representations and pictures are in flight.
    for m, r in zip(models, ahead or [look(m["ID"]) for m in models]):
        try: r = r.result()
        except wc.LoginError: raise
        except wc.WCError as e:
            # It stands there without a picture and files, and the others with theirs.
            r = {"Failed": True}
            failed.append(e)
        if not r: continue
        picture, mesh = ASIDE.submit(thumbnail, r), None
        lightweight = (r.get("ThreeDThumbnailURL") or {}).get("URL")
        if lightweight and not any(row["mesh"] for row in out):
            try: mesh = decode(wc.client.http(url(lightweight), timeout=6))
            except wc.LoginError: raise
            except (ValueError, IndexError, struct.error, OverflowError, zlib.error, wc.WCError): pass
        out.append(dict(id=m["ID"], name=m["FileName"], version=wc.text(m, "Version"), stale=bool(r.get("OutOfDate")), failed="Failed" in r, picture=picture, mesh=mesh, files=offered(m["ID"], r, hints)))
    if failed and len(failed) == len(models): raise failed[0]
    for row in out: row["picture"] = row["picture"].result()
    return out


def asset(key, ident, hint=None):
    # The server supplies its own short-lived preview metadata, never client URLs.
    if hint and str(hint["ID"]) == ident:
        try: return download(key, ident, hint)
        except wc.LoginError: raise
        except (ValueError, OSError, wc.WCError): pass  # expired download URL
    f = next((f for r in reps(key) for f in r.get("AdditionalFiles") or [] if str(f["ID"]) == ident), None)
    if not f: raise ValueError("missing")
    return download(key, ident, f)

def download(key, ident, f):
    import hashlib, tempfile
    ext, size, old = Path(f["FileName"]).suffix.lower(), int(f.get("FileSize") or 0), time.time() - KEEP
    if ext not in FORMATS: raise ValueError("format")
    if size > LIMIT: raise OverflowError()
    root = Path(os.environ["LOCALAPPDATA"]) / "paseo-office" / "windchill"
    root.mkdir(parents=True, exist_ok=True)
    for file in root.glob("wc-*"):
        try:
            if file.is_file() and file.stat().st_mtime < old: file.unlink()
        except OSError: pass
    stamp = json.dumps([wc.client.url, wc.client.user, key, ident, f.get("LastModified"), size])
    path = root / ("wc-" + hashlib.sha256(stamp.encode()).hexdigest() + ext)
    # The sweep above has just removed an old one.
    if size and path.is_file() and path.stat().st_size == size: return path.as_posix()
    report_at = 0
    def watch(block, received, declared):
        nonlocal report_at
        if max(received, declared) > LIMIT: raise OverflowError()
        if received == len(block):
            if declared and size and declared != size: raise ValueError("size")
            # A sign-in page is not a drawing. STEP and DXF may start with a byte order mark or a comment.
            if not block.removeprefix(b"\xef\xbb\xbf").lstrip()[:9].upper().startswith((b"ISO-10303", b"/*", b"AC10", b"%PDF", b"0", b"999", b"AUTOCAD")): raise ValueError("format")
        now = time.monotonic()
        if now >= report_at or received == (size or declared):
            print("bytes", received, size or declared, file=sys.stderr, flush=True)
            report_at = now + 0.1
    handle, name = tempfile.mkstemp(dir=root, prefix="wc-")
    os.close(handle)
    tmp = Path(name)
    try:
        print("partial", tmp.as_posix(), file=sys.stderr, flush=True)
        wc.client.http(url(f["URL"]), timeout=40, target=tmp, watch=watch)
        received = tmp.stat().st_size
        if not received or (size and received != size): raise ValueError("size")
        tmp.replace(path)
    finally: tmp.unlink(missing_ok=True)
    return path.as_posix()


def lookup(a, hints):
    op = a["op"]
    if op in ("tree", "folder"): ahead()
    if op == "tree": return tree(a["refresh"])
    if op == "folder": return folder(a["id"])
    if op == "search": return search(a["q"])
    if op == "bom": return bom(a["number"], a["id"])
    if op == "preview": return preview(a["number"], a["id"], hints)
    if op == "drawings": return drawings(a["items"], hints)
    if op == "login":
        # Not in the file yet. This worker is asked for nothing else.
        wc.ENV.update(WINDCHILL_USER=a["user"], WINDCHILL_PASS=a["pass"])
        wc.client.trial = True
        return bool(wc.client.rows("/ProdMgmt/Parts?$top=1&$select=Number")) or True
    if op == "asset": return asset(a["id"], a["file"], a.get("hint"))
    if op == "ready": return True
    raise ValueError("op")

def answer(a):
    hints = []
    try: return {"value": lookup(a, hints), "hints": hints}
    except OverflowError: return {"error": "Cannot preview files larger than 200 MB."}
    except wc.LoginError: return {"error": "Check your Windchill credentials.", "login": True}
    except wc.WCError: return {"error": "Could not read from Windchill. Check this PC's intranet connection and permissions."}
    except Exception: return {"error": "Could not read the file. Please try again."}

def line(reply):
    # Node ends a line at these two as well. Half an emoji, where Windchill cut a text, is no UTF-8.
    return json.dumps(reply, ensure_ascii=False, separators=(",", ":")).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029").encode("utf-8", "replace") + b"\n"

def serve(source, write):
    """Keeps the login between the answers. The plugin asks for three things at a time, and for the tree besides."""
    gate = Lock()
    def handle(request):
        a = json.loads(request)
        reply = line({"id": a["at"], **answer(a)})
        with gate: write(reply)
    with ThreadPoolExecutor(5) as pool:
        for request in source: pool.submit(handle, request)

if __name__ == "__main__":
    out = sys.stdout.buffer
    # The path of a partial download, which can have the user's name in it.
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    def send(data):
        out.write(data)
        out.flush()
    wc.client.hurried = True
    serve(sys.stdin.buffer, send)
