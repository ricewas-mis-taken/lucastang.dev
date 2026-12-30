#!/usr/bin/env python3
"""Build the offline Riceology folder: Riceology.html (launcher) + games/<slug>.html (one file per game).

usage: build_bundle.py [out_dir] [--only slug,slug] [--mute] [--jobs N]
Default out_dir: riceology-unforked/Riceology-Offline
"""
import base64, html, json, os, re, subprocess, sys, tempfile
from concurrent.futures import ProcessPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
RICE = os.path.abspath(os.path.join(HERE, "..", ".."))                # lucastang.dev/riceology
GAMES = os.path.join(RICE, "games")
UNFORKED = os.path.abspath(os.path.join(RICE, "..", "..", "riceology-unforked"))
LAUNCHER = os.path.join(UNFORKED, "launcher.html")
sys.path.insert(0, HERE)
import pack  # noqa: E402


VER_URL = "https://games.lucastang.dev/_offline/version.json"
MANIFEST = json.load(open(os.path.join(HERE, "games-manifest.json"))) if os.path.exists(os.path.join(HERE, "games-manifest.json")) else {}


def load_games():
    src = open(LAUNCHER, encoding="utf-8").read()
    m = re.search(r"const games = (\[.*?\n\]);", src, re.S)
    return json.loads(m.group(1))


BIG_BYTES = 350 * 1048576   # a game folder over this is not packed: one offline file that large is too heavy for a Chromebook to open or the picker to hold in memory


def dir_bytes(path):
    return sum(os.path.getsize(os.path.join(r, f)) for r, _, fs in os.walk(path) for f in fs if f != ".DS_Store" and f != "_test-index.html")


def thumb_path(g, slug):
    t = g.get("thumb") or ""
    name = t.rsplit("/", 1)[-1]
    for p in (os.path.join(RICE, "thumbnails", name), os.path.join(UNFORKED, "thumbs", name),
              os.path.join(UNFORKED, "thumbs", slug + ".jpg")):
        if name and os.path.isfile(p):
            return p
    return None


def small_thumb(path):
    """Shrink to ~240px JPEG with macOS sips; return a data: URI."""
    with tempfile.TemporaryDirectory() as d:
        out = os.path.join(d, "t.jpg")
        r = subprocess.run(["sips", "-s", "format", "jpeg", "-s", "formatOptions", "70", "-Z", "240", path, "--out", out],
                           capture_output=True)
        if r.returncode or not os.path.isfile(out):
            return None
        return "data:image/jpeg;base64," + base64.b64encode(open(out, "rb").read()).decode()


def _sha(path):
    import hashlib
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for c in iter(lambda: f.read(1 << 20), b""):
            h.update(c)
    return h.hexdigest()[:16]


def build_one(args):
    slug, entry, out_games, mute = args
    try:
        return pack.pack(GAMES, slug, out_games, None, mute, entry)
    except BaseException as e:  # keep going; report at the end
        return {"slug": slug, "error": str(e)}


def launcher_html(cards, total_mb, cfg=None):
    subprocess.run([sys.executable, os.path.join(HERE, "make_template.py")], check=True, capture_output=True)
    tpl = open(os.path.join(HERE, "launcher_template.html"), encoding="utf-8").read()
    data = json.dumps(cards, separators=(",", ":")).replace("</", "<\\/")
    size = f"{total_mb/1024:.1f} GB" if total_mb >= 1024 else f"{total_mb:.0f} MB"
    return (tpl.replace("__DATA__", data).replace("__CFG__", json.dumps(cfg or {"fetchBase": ""}))
               .replace("__COUNT__", str(len(cards))).replace("__MB__", size))


def main():
    a = sys.argv[1:]
    mute = "--mute" in a
    only = None
    jobs = 6
    if "--only" in a:
        only = set(a[a.index("--only") + 1].split(","))
    if "--jobs" in a:
        jobs = int(a[a.index("--jobs") + 1])
    pos = [x for i, x in enumerate(a) if not x.startswith("--") and (i == 0 or a[i - 1] not in ("--only", "--jobs"))]
    out = os.path.abspath(pos[0]) if pos else os.path.join(UNFORKED, "Riceology-Offline")
    out_games = os.path.join(out, "games")
    os.makedirs(out_games, exist_ok=True)

    games, seen = [], set()
    for g in load_games():
        if not g.get("url"):
            continue  # external sites can't work offline
        slug, _, entry = g["url"].partition("/")
        if slug in seen or not os.path.isdir(os.path.join(GAMES, slug)):
            continue
        if only and slug not in only:
            continue
        seen.add(slug)
        games.append((g, slug, entry or None))

    results = {}
    launcher_only = "--launcher-only" in a
    if launcher_only:
        for _, s, _e in games:
            results[s] = {"slug": s, "out": int(MANIFEST.get(s, {}).get("mb", 0) * 1048576)}
    big = {s for _, s, _e in games if dir_bytes(os.path.join(GAMES, s)) > BIG_BYTES}
    for s in big:   # online-only: listed in the picker, never packed
        results[s] = {"slug": s, "out": dir_bytes(os.path.join(GAMES, s)), "big": True}
    games_to_build = [(s, e) for _, s, e in games if s not in big]
    with ProcessPoolExecutor(jobs) as ex:
        for r in ([] if launcher_only else ex.map(build_one, [(s, e, out_games, mute) for s, e in games_to_build])):
            results[r["slug"]] = r
            print(("FAIL " if "error" in r else "ok   ") + r["slug"] + ("  " + r["error"] if "error" in r else ""), flush=True)

    cards, total = [], 0
    for g, slug, _ in games:
        r = results.get(slug, {})
        if "error" in r:
            continue
        total += r.get("out", 0)
        tp = thumb_path(g, slug)
        mf = MANIFEST.get(slug, {})
        gp = os.path.join(out_games, slug + ".html")
        gh = _sha(gp) if os.path.isfile(gp) else ""
        cards.append({"s": slug, "n": g["name"], "t": small_thumb(tp) if tp else None, "k": "big" if r.get("big") or mf.get("net") == "big" else mf.get("net", "offline"),
                      "m": mf.get("mb", round(r.get("out", 0) / 1048576, 1)), "r": bool(mf.get("rec")), "w": mf.get("warn", ""), "h": gh})
    json.dump(cards, open(os.path.join(HERE, "offline-cards.json"), "w"), separators=(",", ":"))   # feeds the online picker's manifest
    with open(os.path.join(out, "Riceology.html"), "w", encoding="utf-8") as f:
        f.write(launcher_html(cards, total / 1048576, {"fetchBase": "", "verUrl": VER_URL}))
    if not launcher_only:
        json.dump(results, open(os.path.join(out, "build-report.json"), "w"), indent=1)
    if not mute:
        import shutil
        shutil.copy(os.path.join(HERE, "HOW-TO-USE.txt"), os.path.join(out, "HOW-TO-USE.txt"))
    fails = [s for s, r in results.items() if "error" in r]
    print(f"\n{len(cards)} games built, {len(fails)} failed {fails}, total {total/1073741824:.2f} GB -> {out}")


if __name__ == "__main__":
    main()
