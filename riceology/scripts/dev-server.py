#!/usr/bin/env python3
"""Local test server for Riceology games.

  python3 scripts/dev-server.py [port]        (default 8797)

Serves games/ for ANY hostname, so every game can be opened on its own origin exactly like production:
  http://<slug>-rice.localhost:8797/<slug>/index.html      (browsers resolve *.localhost to this machine)
  http://localhost:8797/<slug>/index.html                  (stands in for the old shared games.lucastang.dev origin)

Every HTML page gets a script injected before anything else that makes the page SILENT
(audio still "plays" as far as the game can tell, at zero volume), so tests never make a sound.
"""
import http.server, os, sys, socketserver, json

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "games")
TESTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tests")
MUTE = b"""<script data-rice-test-mute>(function(){try{
var mp=HTMLMediaElement.prototype,play=mp.play,vd=Object.getOwnPropertyDescriptor(mp,"volume"),md=Object.getOwnPropertyDescriptor(mp,"muted");
function hush(el){try{md.set.call(el,true);vd.set.call(el,0);}catch(e){}}
mp.play=function(){hush(this);return play.apply(this,arguments);};
Object.defineProperty(mp,"volume",{configurable:true,get:function(){return this.__rv===undefined?1:this.__rv;},set:function(v){this.__rv=v;vd.set.call(this,0);}});
Object.defineProperty(mp,"muted",{configurable:true,get:function(){return !!this.__rm;},set:function(v){this.__rm=!!v;md.set.call(this,true);}});
document.addEventListener("play",function(e){hush(e.target);},true);document.addEventListener("playing",function(e){hush(e.target);},true);
var AN=window.AudioNode&&AudioNode.prototype;if(AN){var conn=AN.connect;AN.connect=function(dst){try{if(dst&&window.AudioDestinationNode&&dst instanceof AudioDestinationNode){var c=dst.context;if(!c.__riceZero){c.__riceZero=c.createGain();c.__riceZero.gain.value=0;conn.call(c.__riceZero,dst);}
var a=Array.prototype.slice.call(arguments);a[0]=c.__riceZero;return conn.apply(this,a);}}catch(e){}return conn.apply(this,arguments);};}
if(window.speechSynthesis){try{speechSynthesis.speak=function(){};}catch(e){}}
window.__riceMuted=true;}catch(e){}})();</script>"""
DRIVER = b'<script src="/__test/timers.js"></script><script src="/__test/driver.js" data-rice-test-driver></script>'
RESULTS = os.path.join(TESTS, "results")

class H(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def __init__(self, *a, **k): super().__init__(*a, directory=ROOT, **k)
    def log_message(self, *a): pass
    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()
    def do_GET(self):
        clean = self.path.split("?", 1)[0].split("#", 1)[0]
        path = self.translate_path(clean)
        if clean.startswith("/__test/"):                      # test-only pages live outside games/ so they are never uploaded
            path = os.path.join(TESTS, os.path.basename(clean))
            if not os.path.isfile(path): self.send_error(404); return
            data = open(path, "rb").read()
            ctype = "text/html; charset=utf-8" if path.endswith(".html") else "text/javascript; charset=utf-8"
            self.send_response(200); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data); return
        if clean.startswith("/_list/"):                          # same answer the games server gives: every file of one game plus the shared files
            slug = os.path.basename(clean.rstrip("/")); files = []
            if slug.replace("-", "").isalnum():
                for base in (slug, "_shared"):
                    for root, _d, names in os.walk(os.path.join(ROOT, base)):
                        for n in names:
                            fp = os.path.join(root, n); files.append({"p": "/" + os.path.relpath(fp, ROOT).replace(os.sep, "/"), "s": os.path.getsize(fp)})
            data = json.dumps({"files": files, "bytes": sum(f["s"] for f in files)}).encode()
            self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data); return
        if os.path.isdir(path): path = os.path.join(path, "index.html")
        if path.lower().endswith((".html", ".htm")) and os.path.isfile(path):
            data = open(path, "rb").read()
            inj = MUTE if "/_shared/" in clean else MUTE + DRIVER      # the test driver goes into game pages only
            # Inject right after the doctype (before any <base>, which would redirect our script URLs to another host).
            low = data[:2048].lower().lstrip(); skip = len(data[:2048]) - len(data[:2048].lstrip())
            j = skip + (data[skip:].find(b">") + 1 if low.startswith(b"<!doctype") else 0)
            data = data[:j] + inj + data[j:]
            self.send_response(200); self.send_header("Content-Type", "text/html; charset=utf-8"); self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data); return
        return super().do_GET()

    def do_POST(self):                                           # test harness appends one JSON line per result
        if not self.path.startswith("/__test/result/"): self.send_error(404); return
        name = "".join(c for c in os.path.basename(self.path) if c.isalnum() or c in "-_")[:60] or "run"
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        os.makedirs(RESULTS, exist_ok=True)
        with open(os.path.join(RESULTS, name + ".jsonl"), "ab") as f: f.write(body.replace(b"\n", b" ") + b"\n")
        self.send_response(204); self.send_header("Content-Length", "0"); self.end_headers()
    def do_OPTIONS(self):
        self.send_response(204); self.send_header("Access-Control-Allow-Methods", "POST, GET"); self.send_header("Access-Control-Allow-Headers", "content-type"); self.send_header("Content-Length", "0"); self.end_headers()

class S(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True; allow_reuse_address = True

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8797
    print(f"serving {os.path.abspath(ROOT)} silently on http://localhost:{port} and http://<slug>-rice.localhost:{port}", flush=True)
    S(("127.0.0.1", port), H).serve_forever()
