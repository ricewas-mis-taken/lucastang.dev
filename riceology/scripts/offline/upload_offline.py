#!/usr/bin/env python3
"""Upload each built game (Riceology-Offline/games/<slug>.html) to R2 as _offline/<slug>.html, then a manifest with
hashes so the launcher can tell when a copy changed. Only changed files are re-sent (state in .upload-state.json).
Files over 290 MiB exceed wrangler's single-upload limit, so they are uploaded as _offline/<slug>.html.p0, .p1 ... (200 MiB each);
the picker joins the parts in the browser.
usage: upload_offline.py [--jobs 4]"""
import hashlib, json, os, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
HERE = os.path.dirname(os.path.abspath(__file__))
BUNDLE = os.path.abspath(os.path.join(HERE, "..", "..", "..", "..", "riceology-unforked", "Riceology-Offline"))
WORKER = os.path.abspath(os.path.join(HERE, "..", "..", "..", "games-worker"))
STATE = os.path.join(HERE, ".upload-state.json")
LIMIT = 290 * 1048576
PART = 200 * 1048576

def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for c in iter(lambda: f.read(1 << 20), b""):
            h.update(c)
    return h.hexdigest()[:16]

def put(key, path, ctype):
    if os.environ.get("R2_KEY"):   # direct S3 upload (needs boto3; much more reliable than wrangler for big files)
        try:
            import boto3
            from botocore.config import Config
            from boto3.s3.transfer import TransferConfig
            c = boto3.client("s3", endpoint_url="https://%s.r2.cloudflarestorage.com" % os.environ["R2_ACCOUNT"],
                aws_access_key_id=os.environ["R2_KEY"], aws_secret_access_key=os.environ["R2_SECRET"], region_name="auto",
                config=Config(retries={"max_attempts": 8, "mode": "adaptive"}, connect_timeout=20, read_timeout=120))
            c.upload_file(path, "riceology-games", key, ExtraArgs={"ContentType": ctype}, Config=TransferConfig(multipart_threshold=32 << 20, multipart_chunksize=32 << 20, max_concurrency=2))
            return True, ""
        except Exception as e:
            return False, str(e)[:300]
    r = subprocess.run(["npx", "wrangler", "r2", "object", "put", "riceology-games/" + key, "--file=" + path,
                        "--content-type=" + ctype, "--remote"], cwd=WORKER, capture_output=True, text=True)
    return r.returncode == 0, (r.stderr or r.stdout)[-300:]


def main():
    jobs = int(sys.argv[sys.argv.index("--jobs") + 1]) if "--jobs" in sys.argv else 4
    state = json.load(open(STATE)) if os.path.exists(STATE) else {}
    mf = json.load(open(os.path.join(HERE, "games-manifest.json")))
    todo, man = [], {}
    cards0 = {c["s"]: c for c in json.load(open(os.path.join(HERE, "offline-cards.json")))}
    for slug in sorted(mf):
        p = os.path.join(BUNDLE, "games", slug + ".html")
        if cards0.get(slug, {}).get("k") == "big":      # online-only: listed in the picker, nothing to upload here
            man[slug] = {"mb": mf[slug]["mb"], "h": ""}
            continue
        if not os.path.isfile(p):
            continue
        size = os.path.getsize(p)
        h = sha(p)
        man[slug] = {"mb": mf[slug]["mb"], "h": h}
        if size > LIMIT:
            man[slug]["parts"] = -(-size // PART)
        if state.get(slug) != h:
            todo.append((slug, p, h))
    print(f"{len(todo)} to upload, {len(man)-len(todo)} unchanged/local", flush=True)
    def one(t):
        slug, p, h = t
        if man[slug].get("parts"):
            ok, err = True, ""
            with open(p, "rb") as f:
                for i in range(man[slug]["parts"]):
                    tf = tempfile.NamedTemporaryFile(delete=False, suffix=".part")
                    tf.write(f.read(PART)); tf.close()
                    ok, err = put("_offline/%s.html.p%d" % (slug, i), tf.name, "application/octet-stream")
                    os.unlink(tf.name)
                    if not ok: break
        else:
            ok, err = put("_offline/" + slug + ".html", p, "text/html; charset=utf-8")
        if ok:
            state[slug] = h
            json.dump(state, open(STATE, "w"))
        print(("ok   " if ok else "FAIL ") + slug + ("" if ok else " " + err), flush=True)
        return ok
    with ThreadPoolExecutor(jobs) as ex:
        res = list(ex.map(one, todo))
    if not all(res):
        print("some uploads failed; run again to retry"); sys.exit(1)
    cards = {c["s"]: c for c in json.load(open(os.path.join(HERE, "offline-cards.json")))}
    games = []
    for slug, m in man.items():
        c = cards.get(slug)
        if c:
            games.append({**c, "h": m.get("h", ""), "local": False, **({"parts": m["parts"]} if m.get("parts") else {})})
    ver = hashlib.sha256(json.dumps(games, sort_keys=True).encode()).hexdigest()[:12]
    tmp = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
    json.dump({"version": ver, "games": games}, tmp); tmp.close()
    vt = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
    rv = os.path.join(HERE, "revoked-ids.txt")  # one download ID per line; leaked copies stop opening once they are online
    revoked = [l.strip() for l in open(rv)] if os.path.exists(rv) else []
    json.dump({"version": ver, "games": {g["s"]: g.get("h", "") for g in games}, "revoked": [r for r in revoked if r and not r.startswith("#")]}, vt); vt.close()
    okv, ev = put("_offline/version.json", vt.name, "application/json")
    print("version.json", "ok" if okv else "FAIL " + ev)
    ok1, e1 = put("_offline/launcher-template.html", os.path.join(HERE, "launcher_template.html"), "text/html; charset=utf-8")
    ok, err = put("_offline/manifest.json", tmp.name, "application/json")
    print("manifest", "ok" if ok and ok1 else "FAIL " + err + e1, "version", ver)

if __name__ == "__main__":
    main()
