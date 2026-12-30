#!/usr/bin/env python3
"""Write games-manifest.json: per game name, size (MB), needs-online flag, recommended flag.
Online = talks to its own multiplayer server (WebSocket). Eaglercraft is 'partial': singleplayer works offline."""
import json, os, re, sys
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import build_bundle as b

ONLINE_EXACT = {"territorial-io", "agar-io-lite", "paper-io-2", "ducklings-io", "among-us", "1v1-lol", "baseball-bros",
                "basketbros", "football-bros", "karate-bros", "soccer-bros", "wrestle-bros", "cleanup-io", "yohoho-io"}
PARTIAL = re.compile(r"^eaglercraft")
WARN = {}
RECOMMENDED = {"2048", "tetris", "celeste", "slope", "run3", "retrobowl", "bitlife", "helix-jump", "n-gon", "adarkroom",
               "geometry-dash", "pac-man", "flappy-bird", "doodle-jump", "minesweeper", "chess", "cookie-clicker",
               "subway", "templerun2", "fireboy-and-watergirl", "bloons-td", "eaglercraft-1-8-wasm"}

def main(report):
    rep = json.load(open(report))
    out = {}
    for g in b.load_games():
        if not g.get("url"):
            continue
        slug = g["url"].split("/")[0]
        r = rep.get(slug)
        if not r or "error" in r:
            continue
        net = "big" if r.get("big") else "online" if slug in ONLINE_EXACT else "partial" if PARTIAL.match(slug) else "offline"
        out[slug] = {"name": g["name"], "mb": max(0.1, round(r["out"] / 1048576, 1)), "net": net, "rec": slug in RECOMMENDED and slug not in WARN, "warn": WARN.get(slug, "")}
    json.dump(out, open(os.path.join(HERE, "games-manifest.json"), "w"), indent=1)
    tot = sum(v["mb"] for v in out.values())
    print(len(out), "games", round(tot / 1024, 2), "GB;", {k: sum(1 for v in out.values() if v["net"] == k) for k in ("offline", "partial", "online")})

if __name__ == "__main__":
    main(sys.argv[1])
