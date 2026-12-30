#!/usr/bin/env python3
"""Pack one Riceology game folder into a single self-contained HTML file that runs offline from file://.

usage: pack.py <games_dir> <slug> <out_dir> [title]
"""
import base64, gzip, html, json, mimetypes, os, re, sys, zlib

HERE = os.path.dirname(os.path.abspath(__file__))
SKIP_NAMES = {".DS_Store", "Thumbs.db"}
SKIP_EXT = {".map", ".md", ".txt~"}
EXTRA_MIME = {
    ".wasm": "application/wasm", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json",
    ".data": "application/octet-stream", ".unityweb": "application/octet-stream", ".mem": "application/octet-stream",
    ".swf": "application/x-shockwave-flash", ".ttf": "font/ttf", ".otf": "font/otf", ".woff": "font/woff",
    ".woff2": "font/woff2", ".ogg": "audio/ogg", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav",
    ".webp": "image/webp", ".svg": "image/svg+xml", ".html": "text/html", ".htm": "text/html", ".css": "text/css",
    ".epk": "application/octet-stream", ".gz": "application/octet-stream", ".br": "application/octet-stream",
}

try:
    import brotli  # optional, for Unity .br builds
except Exception:
    brotli = None


def mime(path):
    ext = os.path.splitext(path)[1].lower()
    return EXTRA_MIME.get(ext) or mimetypes.guess_type(path)[0] or "application/octet-stream"


def maybe_decompress(rel, data):
    """Servers normally send Unity .gz/.br files with Content-Encoding so the browser unpacks them.
    From file:// nothing does that, so store them already unpacked."""
    if rel.endswith(".gz") and data[:2] == b"\x1f\x8b":
        try:
            return gzip.decompress(data)
        except Exception:
            return data
    if rel.endswith(".br") and brotli:
        try:
            return brotli.decompress(data)
        except Exception:
            return data
    return data


def collect(game_dir):
    out = {}
    for root, dirs, names in os.walk(game_dir):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for n in names:
            if n in SKIP_NAMES or os.path.splitext(n)[1].lower() in SKIP_EXT:
                continue
            full = os.path.join(root, n)
            rel = os.path.relpath(full, game_dir).replace(os.sep, "/")
            with open(full, "rb") as f:
                out[rel] = f.read()
    # GameDistribution games swap their ad/analytics scripts for a placeholder that isn't shipped; an empty one
    # keeps the game from stalling on its splash screen when it is packed.
    if "@gamedistribution/null.json" in out and "@gamedistribution/null.js" not in out:
        out["@gamedistribution/null.js"] = b"/* placeholder */"
    return out


def shared_refs(files, games_dir):
    """Pull in ../_shared/* helpers a game references (except the online-only save bar)."""
    extra = {}
    pat = re.compile(rb"_shared/([A-Za-z0-9_.-]+)")
    for rel, data in files.items():
        if not rel.endswith((".html", ".htm", ".js")):
            continue
        for m in pat.finditer(data):
            name = m.group(1).decode()
            if name.startswith(("riceology-chrome", "rice-vault", "rice-legacy", "save-widget", "test-harness")):
                continue
            p = os.path.join(games_dir, "_shared", name)
            if os.path.isfile(p):
                extra["_shared/" + name] = open(p, "rb").read()
    return extra


def mute_js():
    dv = open(os.path.join(HERE, "..", "dev-server.py"), encoding="utf-8").read()
    return re.search(r'MUTE = b"""<script[^>]*>(.*?)</script>"""', dv, re.S).group(1)


CHROME_TAG = re.compile(rb'<script[^>]*riceology-chrome\.js[^>]*>\s*</script>', re.I)


def pack(games_dir, slug, out_dir, title=None, mute=False, entry=None):
    game_dir = os.path.join(games_dir, slug)
    files = collect(game_dir)
    files.pop("_test-index.html", None)
    if entry and entry not in files:
        entry = None
    os.makedirs(out_dir, exist_ok=True)
    only = [k for k in files if k.endswith((".html", ".htm"))]
    if len(files) == 1 and only:
        # Already one self-contained page: copy it, minus the online-only save bar.
        out_path = os.path.join(out_dir, slug + ".html")
        with open(out_path, "wb") as o:
            if mute:
                collector = ("window.__rvfsErr=[];addEventListener('error',function(e){__rvfsErr.push(String(e.message||(e.target&&(e.target.src||e.target.href))||'error').slice(0,160))},true);"
                             "addEventListener('unhandledrejection',function(e){__rvfsErr.push('rejection: '+String(e.reason&&(e.reason.message||e.reason)).slice(0,160))});")
                o.write(b"<script>" + mute_js().encode() + collector.encode() + b"</script>")
            o.write(CHROME_TAG.sub(b"", files[only[0]]))
        return {"slug": slug, "entry": only[0], "files": 1, "raw": len(files[only[0]]), "out": os.path.getsize(out_path), "mode": "copy"}
    files.update(shared_refs(files, games_dir))
    entry = entry or ("index.html" if "index.html" in files else ("game.html" if "game.html" in files else None))
    if not entry:
        htmls = sorted(k for k in files if k.endswith(".html") and "/" not in k)
        if not htmls:
            raise SystemExit(f"{slug}: no entry page")
        entry = htmls[0]
    title = title or slug
    rt = open(os.path.join(HERE, "rvfs.js"), encoding="utf-8").read()
    assert "<!--" not in rt, "rvfs.js must not contain an HTML comment opener"
    os.makedirs(out_dir, exist_ok=True)
    out_path = os.path.join(out_dir, slug + ".html")
    raw = 0
    with open(out_path, "w", encoding="ascii") as o:
        o.write("<!doctype html><html><head><meta charset=\"utf-8\">"
                "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                f"<title>{html.escape(title)}</title></head>"
                "<body style=\"margin:0;background:#0b0d12;color:#e8ecf4;font:16px system-ui,sans-serif\">"
                "<div style=\"position:fixed;inset:0;display:grid;place-items:center\">"
                f"<div>Loading {html.escape(title)}&hellip;</div></div>\n")
        for rel in sorted(files):
            data = maybe_decompress(rel, files[rel])
            raw += len(data)
            b64 = base64.b64encode(data).decode("ascii")
            o.write(f"<script type=\"x-rvfs\" data-p=\"{html.escape(rel, quote=True)}\" data-t=\"{mime(rel)}\">")
            o.write(b64)
            o.write("</script>\n")
        if mute:  # test builds only: silence everything, in every frame
            ms = mute_js()
            o.write("<script>window.__rvfsMuteSrc=" + json.dumps(ms).replace("</", "<\\/") + ";eval(window.__rvfsMuteSrc);</script>\n")
        o.write("<script>" + rt.replace("</script", "<\\/script") + "\n__rvfsBoot("
                + json.dumps(entry) + "," + json.dumps(slug) + ");</script>\n</body></html>\n")
    return {"slug": slug, "entry": entry, "files": len(files), "raw": raw, "out": os.path.getsize(out_path), "mode": "pack"}


if __name__ == "__main__":
    a = [x for x in sys.argv[1:] if x != "--mute"]
    print(json.dumps(pack(a[0], a[1], a[2], a[3] if len(a) > 3 else None, "--mute" in sys.argv)))
