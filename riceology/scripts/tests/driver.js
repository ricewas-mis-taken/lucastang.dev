// Test-only. Injected into game pages by scripts/dev-server.py (never uploaded). Lets the test harness
// "play" a game with scripted input, watch for errors, and read the game's storage through RiceVault.
(function () {
  "use strict";
  if (window.__riceDriver) return; window.__riceDriver = true;
  var T = { errors: [], netfail: [], raf: 0, t0: Date.now(), kids: {} };
  function push(a, v) { if (a.length < 12 && a.indexOf(v) === -1) a.push(v); }
  addEventListener("error", function (e) {
    var el = e.target;
    if (el && el !== window && (el.src || el.href)) push(T.netfail, "load " + String(el.src || el.href).slice(0, 160));
    else push(T.errors, String(e.message || "error").slice(0, 160) + (e.filename ? " @" + String(e.filename).split("/").slice(-1)[0] + ":" + e.lineno : ""));
  }, true);
  addEventListener("unhandledrejection", function (e) { push(T.errors, "rejection: " + String(e.reason && e.reason.message || e.reason).slice(0, 160)); });
  // timers.js (loaded just before this file) already drives animation frames from a worker; just count them.
  Object.defineProperty(T, "raf", { get: function () { return window.__riceRaf || 0; }, set: function () {} });
  var of = window.fetch;
  if (of) window.fetch = function (u) { var url = String(u && u.url || u); return of.apply(this, arguments).then(function (r) { if (!r.ok && r.status !== 0) push(T.netfail, r.status + " " + url.slice(0, 160)); return r; }, function (e) { push(T.netfail, "ERR " + url.slice(0, 160)); throw e; }); };
  var xo = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) { var x = this, url = String(u); x.addEventListener("loadend", function () { if (x.status >= 400 || (x.status === 0 && !/^(data|blob):/.test(url))) push(T.netfail, (x.status || "ERR") + " " + url.slice(0, 160)); }); return xo.apply(this, arguments); };

  function stage() {
    var best = null, area = 0, els = document.querySelectorAll("canvas,ruffle-player,ruffle-embed,ruffle-object,embed,object,iframe,video");
    for (var i = 0; i < els.length; i++) { var r = els[i].getBoundingClientRect(), a = r.width * r.height; if (a > area && r.width > 40 && r.height > 40) { area = a; best = els[i]; } }
    return best || document.body || document.documentElement;
  }
  function fireMouse(el, type, x, y) {
    var init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons: /down|move/.test(type) ? 1 : 0, pointerId: 1, pointerType: "mouse", isPrimary: true };
    try { el.dispatchEvent(/^pointer/.test(type) ? new PointerEvent(type, init) : new MouseEvent(type, init)); } catch (e) {}
  }
  function fireTouch(el, type, x, y) {
    try { var t = new Touch({ identifier: 1, target: el, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y }); el.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: type === "touchend" ? [] : [t], targetTouches: type === "touchend" ? [] : [t], changedTouches: [t] })); } catch (e) {}
  }
  var KEYS = [["ArrowRight", "ArrowRight", 39], ["ArrowUp", "ArrowUp", 38], [" ", "Space", 32], ["Enter", "Enter", 13], ["ArrowLeft", "ArrowLeft", 37], ["ArrowDown", "ArrowDown", 40], ["w", "KeyW", 87], ["d", "KeyD", 68], ["a", "KeyA", 65], ["s", "KeyS", 83], ["z", "KeyZ", 90], ["x", "KeyX", 88], ["Escape", "Escape", 27]];
  function fireKey(type, k) {
    var init = { key: k[0], code: k[1], keyCode: k[2], which: k[2], charCode: type === "keypress" ? k[0].charCodeAt(0) : 0, bubbles: true, cancelable: true, composed: true, view: window };
    [stage(), document.activeElement || document.body, document, window].forEach(function (t, i, all) { if (t && all.indexOf(t) === i) { try { t.dispatchEvent(new KeyboardEvent(type, init)); } catch (e) {} } });
  }
  var wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  async function play(round) {
    var el = stage(), r = el.getBoundingClientRect(), W = Math.max(r.width, 50), H = Math.max(r.height, 50);
    // click a 4x3 grid (shifted each round so menus/buttons anywhere get hit) plus the centre and common button spots
    var pts = [[0.5, 0.5], [0.5, 0.62], [0.5, 0.75], [0.5, 0.85]];
    for (var gy = 0; gy < 3; gy++) for (var gx = 0; gx < 4; gx++) pts.push([(gx + 0.5 + ((round % 3) - 1) * 0.22) / 4, (gy + 0.5 + ((round % 2) ? 0.2 : -0.1)) / 3]);
    for (var i = 0; i < pts.length; i++) {
      var x = r.left + pts[i][0] * W, y = r.top + pts[i][1] * H, hit = document.elementFromPoint(x, y) || el;
      if (hit.id === "riceology-save-btn" || (hit.closest && hit.closest("#riceology-chrome-bar"))) continue;
      fireMouse(hit, "pointermove", x, y); fireMouse(hit, "mousemove", x, y); fireMouse(hit, "pointerdown", x, y); fireMouse(hit, "mousedown", x, y); fireTouch(hit, "touchstart", x, y);
      await wait(35);
      fireMouse(hit, "pointerup", x, y); fireMouse(hit, "mouseup", x, y); fireTouch(hit, "touchend", x, y); fireMouse(hit, "click", x, y);
      await wait(45);
    }
    for (var k = 0; k < KEYS.length; k++) { fireKey("keydown", KEYS[k]); if (KEYS[k][0].length === 1) fireKey("keypress", KEYS[k]); await wait(60); fireKey("keyup", KEYS[k]); await wait(25); }
    // hold right + jump for a moment: moves most platformers/racers forward
    fireKey("keydown", KEYS[0]); fireKey("keydown", KEYS[1]); await wait(700); fireKey("keyup", KEYS[1]); fireKey("keyup", KEYS[0]);
    try { el.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 120, clientX: r.left + W / 2, clientY: r.top + H / 2 })); } catch (e) {}
    forward({ cmd: "play", round: round });
    return true;
  }
  function forward(body) { for (var i = 0; i < window.frames.length; i++) { try { window.frames[i].postMessage(Object.assign({ type: "rt-child" }, body), "*"); } catch (e) {} } }
  function info() {
    var s = stage(), r = s.getBoundingClientRect(), cv = document.querySelectorAll("canvas");
    return { title: document.title.slice(0, 60), state: document.readyState, stage: s.tagName.toLowerCase(), stageSize: [Math.round(r.width), Math.round(r.height)], canvases: cv.length,
      ruffle: !!document.querySelector("ruffle-player,ruffle-embed,ruffle-object") || !!window.RufflePlayer, unity: !!(window.unityInstance || window.gameInstance || window.createUnityInstance || window.UnityLoader || window.Module && window.Module.SystemInfo),
      text: (document.body && document.body.innerText || "").replace(/\s+/g, " ").slice(0, 120), raf: T.raf, age: Date.now() - T.t0, errors: T.errors.slice(), netfail: T.netfail.slice(), bar: !!document.getElementById("riceology-chrome-bar"),
      panic: (function () { try { var p = document.querySelector("ruffle-player,ruffle-embed,ruffle-object"); var sr = p && p.shadowRoot; var el = sr && sr.querySelector("#panic"); return el ? (el.textContent || "").replace(/\s+/g, " ").slice(0, 140) : ""; } catch (e) { return ""; } })(),
      muted: !!window.__riceMuted, kids: Object.keys(T.kids).map(function (k) { return T.kids[k]; }) };
  }
  function vault() { return window.RiceVault ? Promise.resolve(window.RiceVault) : new Promise(function (res, rej) { var s = document.createElement("script"); s.src = "/_shared/rice-vault.js"; s.onload = function () { res(window.RiceVault); }; s.onerror = function () { rej(new Error("vault script failed to load")); }; document.documentElement.appendChild(s); }); }
  var top = window.parent === window || !/-rice\.localhost$/.test(location.hostname) ? true : false, isChild = false;
  try { isChild = window.parent !== window && window.parent.location.host === location.host; } catch (e) { isChild = false; }   // same-origin parent => we are a nested game frame
  // Flash pages call document.open(), which silently removes every event listener. Re-adding the same function is a no-op
  // when it is still attached, so just keep re-attaching.
  setInterval(function () { addEventListener("message", onMsg); }, 400);
  addEventListener("message", onMsg);
  async function onMsg(ev) {
    var m = ev.data; if (!m) return;
    if (m.type === "rt-child" && ev.source === window.parent) { if (m.cmd === "play") play(m.round); return; }
    if (m.type === "rt-kid" && m.info) { T.kids[m.path] = m.info; if (isChild) try { window.parent.postMessage(m, "*"); } catch (e) {} return; }
    if (m.type !== "rt" || ev.source !== window.parent) return;
    try {
      var r;
      if (m.cmd === "info") r = info();
      else if (m.cmd === "play") r = await play(m.round || 0);
      else if (m.cmd === "dump") r = await (await vault()).dump();
      else if (m.cmd === "summary") { var d = await (await vault()).dump(); r = { fp: d.fp, stats: d.stats, problems: d.problems, extra: d.extra, lsKeys: Object.keys(d.ls).slice(0, 40), dbs: d.idb.map(function (x) { return x.name + ":" + x.stores.map(function (s) { return s.name + "=" + s.entries.length; }).join(","); }) }; }
      else throw new Error("unknown cmd");
      ev.source.postMessage({ type: "rt:reply", id: m.id, result: r }, "*");
    } catch (e) { ev.source.postMessage({ type: "rt:reply", id: m.id, error: String(e && e.message || e) }, "*"); }
  }
  if (isChild) setInterval(function () { try { var i = info(); i.kids = []; window.parent.postMessage({ type: "rt-kid", path: location.pathname, info: i }, "*"); } catch (e) {} }, 2000);
  else if (window.parent !== window) {      // poll instead of listening for DOMContentLoaded: pages that call document.open() early drop listeners
    var said = false, rdT = setInterval(function () { if (!said && document.readyState !== "loading") { said = true; clearInterval(rdT); window.parent.postMessage({ type: "rt:ready" }, "*"); } }, 150);
  }
})();
