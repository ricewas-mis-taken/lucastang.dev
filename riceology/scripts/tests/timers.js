// Test-only. Browsers slow timers to 1 per second (later 1 per minute) and stop animation frames in a page that is not
// visible. The test tab is often not visible, so here timers and frames are driven by a Worker, which is not slowed down.
(function () {
  "use strict";
  if (window.__riceTimers) return; window.__riceTimers = true;
  var src = "var t={};onmessage=function(e){var d=e.data;if(d.c==='s'){t[d.id]=setTimeout(function(){delete t[d.id];postMessage(d.id)},d.ms)}else if(d.c==='i'){t[d.id]=setInterval(function(){postMessage(d.id)},d.ms)}else{clearTimeout(t[d.id]);clearInterval(t[d.id]);delete t[d.id]}};setInterval(function(){postMessage(0)},16);";
  var W; try { W = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" }))); } catch (e) { return; }
  var cbs = {}, nid = 1e7, nST = window.setTimeout, nSI = window.setInterval, nCT = window.clearTimeout, nCI = window.clearInterval, rafQ = [], rafId = 0, cancelled = {};
  W.onmessage = function (e) {
    var id = e.data;
    if (id === 0) {                                    // frame tick
      if (!rafQ.length) return; var q = rafQ; rafQ = []; var now = performance.now();
      for (var i = 0; i < q.length; i++) { if (cancelled[q[i].id]) { delete cancelled[q[i].id]; continue; } try { q[i].fn(now); } catch (err) { nST(function () { throw err; }, 0); } }
      return;
    }
    var c = cbs[id]; if (!c) return; if (!c.rep) delete cbs[id];
    try { c.fn.apply(window, c.args); } catch (err) { nST(function () { throw err; }, 0); }
  };
  window.setTimeout = function (fn, ms) { if (typeof fn !== "function") return nST.apply(window, arguments); var id = ++nid; cbs[id] = { fn: fn, args: Array.prototype.slice.call(arguments, 2) }; W.postMessage({ c: "s", id: id, ms: Math.max(4, +ms || 0) }); return id; };   // 4 ms floor, like a browser: without it a setTimeout(0) loop (Doom) floods the page and nothing else can load
  window.setInterval = function (fn, ms) { if (typeof fn !== "function") return nSI.apply(window, arguments); var id = ++nid; cbs[id] = { fn: fn, args: Array.prototype.slice.call(arguments, 2), rep: true }; W.postMessage({ c: "i", id: id, ms: Math.max(4, +ms || 0) }); return id; };
  window.clearTimeout = window.clearInterval = function (id) { if (cbs[id]) { delete cbs[id]; W.postMessage({ c: "c", id: id }); } else { nCT.call(window, id); nCI.call(window, id); } };
  window.requestAnimationFrame = function (fn) { var id = ++rafId; rafQ.push({ id: id, fn: fn }); window.__riceRaf = (window.__riceRaf || 0) + 1; return id; };
  window.cancelAnimationFrame = function (id) { cancelled[id] = 1; };
  try { Object.defineProperty(document, "hidden", { configurable: true, get: function () { return false; } }); Object.defineProperty(document, "visibilityState", { configurable: true, get: function () { return "visible"; } }); } catch (e) {}
})();
