/* Riceology offline runtime. Serves a game's files from data packed inside this one HTML file,
   so the game runs from file:// with no network. */
(function () {
  "use strict";
  var top = window;
  var VB = "http://rvfs.local/";          // virtual origin used only for path math
  var files = {};                          // path -> {b: base64, t: mime}
  var bytesCache = {}, urlCache = {};

  function loadIndex() {
    var els = document.querySelectorAll('script[type="x-rvfs"]');
    for (var i = 0; i < els.length; i++) {
      var e = els[i];
      files[e.getAttribute("data-p")] = { b: e.textContent, t: e.getAttribute("data-t") || "" };
    }
  }

  function bytes(p) {
    if (bytesCache[p]) return bytesCache[p];
    var s = atob(files[p].b), n = s.length, u = new Uint8Array(n);
    for (var i = 0; i < n; i++) u[i] = s.charCodeAt(i);
    files[p].b = null;                     // free the base64 copy
    return (bytesCache[p] = u);
  }
  function text(p) { return new TextDecoder().decode(bytes(p)); }
  function dirOf(p) { var i = p.lastIndexOf("/"); return i < 0 ? "" : p.slice(0, i + 1); }

  // Turn any URL the game uses into a packed path, or null if it is not ours.
  function resolve(u, dir) {
    if (u == null) return null;
    u = String(u).trim();
    if (!u || /^(data:|blob:|javascript:|about:|mailto:|#)/i.test(u)) return null;
    var here = location.href.split(/[?#]/)[0];
    var hereDir = here.slice(0, here.lastIndexOf("/") + 1);
    if (u.indexOf(hereDir) === 0) u = u.slice(hereDir.length), dir = "";
    else if (/^file:/i.test(u)) return null;
    var r;
    try { r = new URL(u, VB + (dir || "")); } catch (e) { return null; }
    if (r.origin + "/" !== VB) {
      // absolute web URL: map same-path files if we packed them (eg games.lucastang.dev/<slug>/x)
      var guess = r.pathname.replace(/^\/+/, "");
      var slug = (top.__rvfsSlug || "") + "/";
      if (guess.indexOf(slug) === 0 && files[guess.slice(slug.length)]) return guess.slice(slug.length);
      return null;
    }
    var p = decodeURIComponent(r.pathname.replace(/^\/+/, ""));
    if (files[p]) return p;
    var slug2 = (top.__rvfsSlug || "") + "/";
    if (p.indexOf(slug2) === 0 && files[p.slice(slug2.length)]) return p.slice(slug2.length);
    var hit = bySuffix(p);
    if (!hit && !/\/$/.test(p) && p) { (top.__rvfsMiss = top.__rvfsMiss || []).push(p); }
    return hit;
  }

  // Engines that guess their own folder sometimes ask for "x.js" when the file is "scripts/x.js".
  var suffixCache = {};
  function bySuffix(p) {
    if (!p || p in suffixCache) return suffixCache[p] || null;
    var hit = null, n = 0;
    for (var k in files) if (k === p || k.slice(-(p.length + 1)) === "/" + p) { hit = k; n++; }
    if (n !== 1) {
      // paths glued to the page name, e.g. "game.html" + "audio/x.flac": take the longest packed folder path that ends it
      hit = null;
      for (var j in files) if (j.indexOf("/") > 0 && p.length > j.length && p.slice(-j.length) === j && (!hit || j.length > hit.length)) hit = j;
      return (suffixCache[p] = hit);
    }
    return (suffixCache[p] = hit);
  }

  // Workers run in their own world, so give them a tiny lookup table for their own loads.
  function workerUrl(p) { return workerFrom(bytes(p), dirOf(p)); }
  function workerFrom(code, dir) {
    var map = {};
    for (var k in files) map[k] = blobUrl(k);
    var here = location.href.split(/[?#]/)[0], hd = here.slice(0, here.lastIndexOf("/") + 1);
    var pre = "(function(M,D,H){var V='http://rvfs.local/';function U(u){try{u=String(u);if(u.indexOf(H)===0)u=V+u.slice(H.length);var r=new URL(u,V+D);" +
      "if(r.origin+'/'!==V)return u;var q=decodeURIComponent(r.pathname.slice(1));if(M[q])return M[q];" +
      "for(var k in M)if(k.slice(-(q.length+1))==='/'+q)return M[k];}catch(e){}return u}" +
      "var oi=self.importScripts;self.importScripts=function(){return oi.apply(self,[].map.call(arguments,U))};" +
      "var of=self.fetch;self.fetch=function(i,o){if(i instanceof URL)i=i.href;return of.call(self,typeof i==='string'?U(i):i,o)};})(" +
      JSON.stringify(map) + "," + JSON.stringify(dir) + "," + JSON.stringify(hd) + ");\n";
    return URL.createObjectURL(new Blob([pre, code], { type: "text/javascript" }));
  }

  function blobUrl(p) {
    if (urlCache[p]) return urlCache[p];
    var f = files[p], data = bytes(p), t = f.t;
    if (/css/.test(t)) data = cssRewrite(text(p), dirOf(p));
    return (urlCache[p] = URL.createObjectURL(new Blob([data], { type: t })));
  }

  function cssRewrite(css, dir) {
    css = css.replace(/@import\s+(["'])([^"']+)\1/g, function (m, q, u) {
      var p = resolve(u, dir); return p ? '@import "' + blobUrl(p) + '"' : m;
    });
    return css.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, function (m, q, u) {
      var p = resolve(u, dir); return p ? 'url("' + blobUrl(p) + '")' : m;
    });
  }

  var LT = String.fromCharCode(60);
  var RE_CLOSE = new RegExp(LT + "/script", "gi"), RE_CMT = new RegExp(LT + "!--", "g");
  function escScript(s) { return s.replace(RE_CLOSE, LT + "\\/script"); }
  var RE_OPEN = new RegExp(LT + "script", "i");
  // an HTML comment opener followed later by a script opener traps the HTML parser so the script never ends;
  // such files are loaded by blob URL instead of inline.
  var RE_CMT1 = new RegExp(LT + "!--");
  function inlineSafe(t) { return !(RE_CMT1.test(t) && RE_OPEN.test(t)); }
  function attr(tag, name) {
    var m = tag.match(new RegExp("\\s" + name + "\\s*=\\s*(\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i"));
    return m ? (m[2] != null ? m[2] : m[3] != null ? m[3] : m[4]) : null;
  }
  function dropAttr(tag, name) {
    return tag.replace(new RegExp("\\s" + name + "\\s*=\\s*(\"[^\"]*\"|'[^']*'|[^\\s>]+)", "i"), "");
  }
  function setAttrVal(tag, name, val) {
    return tag.replace(new RegExp("(\\s" + name + "\\s*=\\s*)(\"[^\"]*\"|'[^']*'|[^\\s>]+)", "i"),
      function (m, a) { return a + '"' + val.replace(/"/g, "&quot;") + '"'; });
  }
  function htmlAttrEsc(s) { return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;"); }

  // Rewrite an HTML page so every file it references comes from the pack.
  function transform(html, dir) {
    html = html.replace(/<script[^>]*riceology-chrome\.js[^>]*>\s*<\/script>/gi, "");
    // external scripts -> inline (keeps load order, no blob base-path surprises).
    // Every script is set aside so the HTML rewrites below never touch JavaScript text.
    var keep = [], late = [];
    function stash(x) { keep.push(x); return "\u0001RVFS" + (keep.length - 1) + "\u0001"; }
    html = html.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, function (m, a, body) {
      var src = attr(a, "src");
      if (!src) return stash(m);
      var p = resolve(src, dir);
      if (!p) return stash(m);
      if (/type\s*=\s*["']?module/i.test(a) || !inlineSafe(text(p))) return stash("<script" + setAttrVal(a, "src", blobUrl(p)) + "></script>");
      var out = "<script" + dropAttr(dropAttr(dropAttr(a, "src"), "async"), "defer") + ">" + escScript(text(p)) + "\n</script>";
      if (/\s(defer|async)\b/i.test(a)) { late.push(out); return ""; }  // run after the page is parsed, like defer
      return stash(out);
    });
    html = html.replace(/<link\b[^>]*>/gi, function (tag) {
      var href = attr(tag, "href"), p = resolve(href, dir);
      if (!p) return tag;
      if (/stylesheet/i.test(attr(tag, "rel") || "")) return "<style>" + cssRewrite(text(p), dirOf(p)) + "</style>";
      return setAttrVal(tag, "href", blobUrl(p));
    });
    html = html.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, function (m, a, css) {
      return "<style" + a + ">" + cssRewrite(css, dir) + "</style>";
    });
    html = html.replace(/<(img|audio|video|source|embed|input|track)\b[^>]*>/gi, function (tag) {
      ["src", "poster", "data-src"].forEach(function (n) {
        var p = resolve(attr(tag, n), dir); if (p) tag = setAttrVal(tag, n, blobUrl(p));
      });
      return tag;
    });
    html = html.replace(/<object\b[^>]*>/gi, function (tag) {
      var p = resolve(attr(tag, "data"), dir); return p ? setAttrVal(tag, "data", blobUrl(p)) : tag;
    });
    html = html.replace(/<iframe\b[^>]*>/gi, function (tag) {
      var p = resolve(attr(tag, "src"), dir);
      if (!p || !/html/.test(files[p].t)) return tag;
      var sd = '<iframe srcdoc="' + htmlAttrEsc(child(p)) + '"';
      return dropAttr(tag, "src").replace(/^<iframe/i, function () { return sd; });
    });
    html = html.replace(/\sstyle\s*=\s*"([^"]*url\([^"]*)"/gi, function (m, css) {
      return ' style="' + cssRewrite(css.replace(/&quot;/g, '"'), dir).replace(/"/g, "&quot;") + '"';
    });
    html = html.replace(/\u0001RVFS(\d+)\u0001/g, function (m, i) { return keep[+i]; });
    return late.length ? html + late.join("") : html;
  }

  // A nested page (iframe) gets the same patches, served from this window's pack.
  function child(p) {
    var boot = LT + "script>parent.__rvfsInstall(window," + JSON.stringify(dirOf(p)) + ")" + LT + "/script>";
    var h = transform(text(p), dirOf(p));
    return /<head[^>]*>/i.test(h) ? h.replace(/<head[^>]*>/i, function (m) { return m + boot; }) : boot + h;
  }

  // Patch a window (this one or a nested frame) so runtime loads come from the pack.
  function install(w, dir) {
    if (top.__rvfsMuteSrc && w !== top) { try { w.eval(top.__rvfsMuteSrc); } catch (e) {} }
    if (top.__rvfsMuteSrc) {  // test builds: collect errors for the smoke test
      var E = top.__rvfsErr = top.__rvfsErr || [];
      w.addEventListener("error", function (e) { E.push(String(e.message || (e.target && (e.target.src || e.target.href)) || "error").slice(0, 200)); }, true);
      w.addEventListener("unhandledrejection", function (e) { E.push("rejection: " + String(e.reason && (e.reason.message || e.reason)).slice(0, 200)); });
    }
    function R(u) { return resolve(u, dir); }
    function U(u) { var p = R(u); return p ? blobUrl(p) : u; }
    w.__rvfsResolve = R;
    var of = w.fetch;
    w.fetch = function (input, init) {
      var u = typeof input === "string" ? input : input instanceof w.URL || input instanceof URL ? input.href : input && input.url;
      var p = R(u);
      if (p) return Promise.resolve(new w.Response(bytes(p), { status: 200, headers: { "Content-Type": files[p].t } }));
      return of.apply(this, arguments);
    };
    var XO = w.XMLHttpRequest.prototype.open;
    w.XMLHttpRequest.prototype.open = function (m, u) {
      var a = Array.prototype.slice.call(arguments); a[1] = U(u);
      return XO.apply(this, a);
    };
    function patchProp(C, name) {
      if (!C) return;
      var d = Object.getOwnPropertyDescriptor(C.prototype, name);
      if (!d || !d.set) return;
      Object.defineProperty(C.prototype, name, {
        configurable: true, enumerable: d.enumerable, get: d.get,
        set: function (v) {
          if (name === "src" && C === w.HTMLIFrameElement) {
            var p = R(v);
            if (p && /html/.test(files[p].t)) { this.srcdoc = child(p); return; }
          }
          d.set.call(this, U(v));
        }
      });
    }
    patchProp(w.HTMLImageElement, "src"); patchProp(w.HTMLScriptElement, "src");
    patchProp(w.HTMLMediaElement, "src"); patchProp(w.HTMLSourceElement, "src");
    patchProp(w.HTMLLinkElement, "href"); patchProp(w.HTMLIFrameElement, "src");
    patchProp(w.HTMLEmbedElement, "src"); patchProp(w.HTMLObjectElement, "data");
    patchProp(w.HTMLVideoElement, "poster"); patchProp(w.HTMLInputElement, "src");
    var SA = w.Element.prototype.setAttribute;
    w.Element.prototype.setAttribute = function (n, v) {
      var ln = String(n).toLowerCase();
      if ((ln === "src" || ln === "href" || ln === "data" || ln === "poster") && R(v)) {
        if (ln === "src" && this.tagName === "IFRAME" && /html/.test(files[R(v)].t)) { this.srcdoc = child(R(v)); return; }
        if (ln === "href" && this.tagName === "A") return SA.call(this, n, v);
        return SA.call(this, n, U(v));
      }
      return SA.apply(this, arguments);
    };
    if (w.Audio) {
      var A = w.Audio;
      w.Audio = function (u) { return u === undefined ? new A() : new A(U(u)); };
      w.Audio.prototype = A.prototype;
    }
    if (w.Worker) {
      var Wk = w.Worker;
      w.Worker = function (u, o) {
        var p = R(u);
        if (p && !(o && o.type === "module")) return new Wk(workerUrl(p), o);
        var su = String(u);
        if (/^blob:/i.test(su) && !(o && o.type === "module")) {
          // a worker the game built itself: read it back and give it the lookup table too
          try {
            var x = new w.XMLHttpRequest(); x.open("GET", su, false); x.send();
            if (x.responseText) return new Wk(workerFrom(x.responseText, ""), o);
          } catch (e) {}
        }
        return new Wk(U(u), o);
      };
      w.Worker.prototype = Wk.prototype;
    }
    if (w.FontFace) {
      var FF = w.FontFace;
      w.FontFace = function (n, s, d) {
        if (typeof s === "string") s = cssRewrite(s, dir);
        return new FF(n, s, d);
      };
      w.FontFace.prototype = FF.prototype;
    }
    try {
      if (w.navigator.serviceWorker) w.navigator.serviceWorker.register = function () { return Promise.reject(new Error("offline")); };
    } catch (e) {}
    // elements created from HTML strings (innerHTML etc.) skip the setters above; fix them as they appear
    var ATTRS = ["src", "poster", "data"];
    function fixEl(el) {
      if (!el || el.nodeType !== 1) return;
      for (var i = 0; i < ATTRS.length; i++) {
        var v = el.getAttribute(ATTRS[i]);
        if (v && !/^(blob|data):/i.test(v) && R(v)) {
          if (el.tagName === "IFRAME" && ATTRS[i] === "src") { el.setAttribute("src", v); continue; }
          el.setAttribute(ATTRS[i], v);
        }
      }
      if (el.tagName === "LINK") { var h = el.getAttribute("href"); if (h && !/^(blob|data):/i.test(h) && R(h)) el.setAttribute("href", h); }
    }
    try {
      if (/[?&]rvfs=nomo/.test(location.search)) throw 0;   // debug switch
      new w.MutationObserver(function (list) {
        list.forEach(function (m) {
          if (m.type === "attributes") return fixEl(m.target);
          m.addedNodes.forEach(function (n) {
            if (n.nodeType !== 1) return;
            if (n.tagName === "STYLE" && /url\(|@import/.test(n.textContent)) {
              var css = cssRewrite(n.textContent, dir); if (css !== n.textContent) n.textContent = css;
            }
            fixEl(n);
            if (n.querySelectorAll) n.querySelectorAll("[src],[poster],[data],link[href]").forEach(fixEl);
          });
        });
      }).observe(w.document, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "poster", "data"] });
    } catch (e) {}
    // pages that document.write their own <script src> / <link> tags
    var D = w.document, DP = w.Document.prototype;
    if (!/[?&]rvfs=nodw/.test(location.search)) D.write = function () { return DP.write.call(D, transform(Array.prototype.join.call(arguments, ""), dir)); };
    if (!/[?&]rvfs=nodw/.test(location.search)) D.writeln = function () { return DP.writeln.call(D, transform(Array.prototype.join.call(arguments, ""), dir)); };
    // links to other packed pages open from the pack too
    w.document.addEventListener("click", function (e) {
      var a = e.target && e.target.closest && e.target.closest("a[href]");
      if (!a || a.target === "_blank") return;
      var p = R(a.getAttribute("href"));
      if (p && /html/.test(files[p].t)) { e.preventDefault(); w.document.open(); w.Document.prototype.write.call(w.document, transform(text(p), dirOf(p))); w.document.close(); }
    }, true);
  }

  top.__rvfsInstall = install;
  top.__rvfsBoot = function (entry, slug) {
    top.__rvfsSlug = slug;
    loadIndex();
    // document.open only replaces the page once parsing is done
    window.addEventListener("load", function () { setTimeout(function () {
      var html = transform(text(entry), dirOf(entry));
      document.open();
      install(window, dirOf(entry));
      Document.prototype.write.call(document, html);
      document.close();
    }, 0); });
  };
})();
