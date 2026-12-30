#!/usr/bin/env python3
"""launcher_template.src.html + rice-vault.js -> launcher_template.html (what the builder and the uploader use)."""
import os
HERE = os.path.dirname(os.path.abspath(__file__))
v = open(os.path.join(HERE, "..", "..", "games", "_shared", "rice-vault.js"), encoding="utf-8").read()
assert "</script" not in v.lower() and "<!--" not in v
s = open(os.path.join(HERE, "launcher_template.src.html"), encoding="utf-8").read()
open(os.path.join(HERE, "launcher_template.html"), "w", encoding="utf-8").write(s.replace("/*__VAULT__*/", v))
print("template ok", len(s) + len(v))
