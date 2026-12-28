"""Decode Windchill DIV-OL08BL thumbnail geometry to the existing WebGL frame layout."""
import base64, gzip, math, struct, zlib

PLAIN = (166, 183, 201)

def records(blob):
    if not blob.startswith(b"DIV-OL08BL") or len(blob) > 2_000_000: raise ValueError("unsupported preview")
    stream = zlib.decompressobj(31)
    raw = stream.decompress(blob[blob.index(b"\x1f\x8b\x08", 10, 1024):], 4_000_000)
    if not stream.eof: raise ValueError("oversize or incomplete")
    offset = 0
    while offset < len(raw):
        tag, size = struct.unpack_from("<II", raw, offset)
        offset += 8 + size
        if offset > len(raw): raise ValueError("record")
        yield tag, size, memoryview(raw)[offset - size:offset]

def triangles(blob):
    """Corner points, given a number the first time each is used, and the triangles between them with their color."""
    colors, points, color, numbers, faces = [], [], PLAIN, {}, []
    for tag, size, data in records(blob):
        if tag == 5:
            # Lift very dark finishes so shading remains legible on a small screen.
            colors.append(tuple(round(128 + min(1, max(0, c)) * 118) for c in struct.unpack_from("<3f", data)))
        elif tag == 0x1000016:
            mode, count = struct.unpack_from("<BI", data)
            if mode != 0 or size != 5 + count * 12 or count > 60000: raise ValueError("coordinates")
            points = list(struct.iter_unpack("<fff", data[5:]))
        elif tag == 0x1000018:
            material = struct.unpack_from("<i", data, 4)[0]
            color = colors[material] if 0 <= material < len(colors) else PLAIN
        elif tag in (25, 26, 27):
            # Fans, alternating triangle strips, and independent triangles.
            if size % 4 or (tag == 27 and size % 12): raise ValueError("topology")
            ids = [numbers.setdefault(points[i], len(numbers)) for i, in struct.iter_unpack("<I", data)]
            for j in range(2, len(ids), 3 if tag == 27 else 1):
                a, b, c = ids[0 if tag == 25 else j - 2], ids[j - 1], ids[j]
                if tag == 26 and j % 2: a, b = b, a
                if a != b and b != c and a != c: faces.append((a, b, c, color))
            if len(faces) > 21000: raise ValueError("preview too dense")
        elif tag not in (0, 7, 9, 205, 0x1000002, 0x1000008, 0x1000017):
            raise ValueError("unknown thumbnail record")
    return list(numbers), faces

def decode(blob):
    points, faces = triangles(blob)
    if not faces: raise ValueError("no surface")
    if not all(math.isfinite(x) and abs(x) < 1e6 for point in points for x in point): raise ValueError("limits")
    axes = list(zip(*points))
    low, high = list(map(min, axes)), list(map(max, axes))
    bbox = [round(x * 1000, 5) for x in low + high]
    scale = [65535 / (b - a) if b > a else 0 for a, b in zip(low, high)]
    placed = [struct.pack("<3H", *(round((x - a) * s) for x, a, s in zip(point, low, scale))) for point in points]
    # Corners of a flat area are the same vertex. A line is drawn where two faces meet at an angle.
    vertices, index, edges, looks = {}, [], {}, {}
    for a, b, c, rgb in faces:
        (ax, ay, az), (bx, by, bz), (cx, cy, cz) = points[a], points[b], points[c]
        u, v, w, x, y, z = bx - ax, by - ay, bz - az, cx - ax, cy - ay, cz - az
        nx, ny, nz = v * z - w * y, w * x - u * z, u * y - v * x
        length = math.sqrt(nx * nx + ny * ny + nz * nz)
        if not length: continue
        normal = nx, ny, nz = round(nx * 127 / length), round(ny * 127 / length), round(nz * 127 / length)
        look = looks.get((normal, rgb)) or looks.setdefault((normal, rgb), struct.pack("<3b3B", *normal, *rgb))
        i, j, k = (vertices.setdefault(placed[point] + look, len(vertices)) for point in (a, b, c))
        index += i, j, k
        for key, line in (((a, b) if a < b else (b, a), (i, j)), ((b, c) if b < c else (c, b), (j, k)), ((a, c) if a < c else (c, a), (k, i))):
            before = edges.get(key)
            if not before: edges[key] = normal, line
            elif before[1] and abs(nx * before[0][0] + ny * before[0][1] + nz * before[0][2]) > 14000: edges[key] = before[0], ()
    if not index: raise ValueError("empty")
    lines = [i for _, line in edges.values() for i in line]
    count, corners, drawn = len(vertices), len(index), len(index) + len(lines)
    packed = b"".join((*vertices, struct.pack("<%dH" % drawn, *index, *lines)))
    part = dict(id=0, name="Windchill", bbox=bbox, color=list(PLAIN), triangles=corners // 3, ranges=[[0, count, 0, corners, corners, len(lines)]])
    meta = dict(format="paseo-step-mesh", version=1, unit="mm", bbox=bbox, vertex=dict(offset=0, count=count, stride=12),
                index=dict(offset=count * 12, count=drawn), parts=[part], tree=dict(name="Windchill", parts=[0], children=[]))
    small = gzip.compress(packed, 6)
    return dict(meta=meta, unpacked=len(packed), bytes=len(small), data=base64.b64encode(small).decode())
