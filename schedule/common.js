// Shared by /schedule and /personalparentcarmen: Pacific-time days, a made-up but steady plan, and the API.
(function () {
  var LIVE = "https://lucastang-dev-api.lucastang.workers.dev";
  // ?api= is for testing on this computer only, so a link can never send a code somewhere else.
  var local = /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
  var API = (local && new URLSearchParams(location.search).get("api")) || LIVE;
  var pad = function (n) { return String(n).padStart(2, "0"); };

  function today() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());
  }
  function addDays(date, n) {
    var d = new Date(date + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function dayName(date, style) {
    return new Date(date + "T12:00:00Z").toLocaleDateString("en-US", Object.assign({ timeZone: "UTC" }, style));
  }
  function minutes(hhmm) { return +hhmm.slice(0, 2) * 60 + +hhmm.slice(3); }
  function clock(total) {
    var t = ((total % 1440) + 1440) % 1440, h = Math.floor(t / 60);
    return (h % 12 || 12) + ":" + pad(t % 60) + (h < 12 ? " AM" : " PM");
  }
  function length(m) {
    var h = Math.floor(m / 60), r = m % 60;
    return (h ? h + " hr" : "") + (h && r ? " " : "") + (r ? r + " min" : "");
  }
  // The same date always gives the same numbers, so a refresh never changes the plan.
  function random(seed) {
    var h = 2166136261;
    for (var i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
    return function () {
      h = Math.imul(h ^ (h >>> 15), 2246822507);
      h = Math.imul(h ^ (h >>> 13), 3266489909);
      h ^= h >>> 16;
      return (h >>> 0) / 4294967296;
    };
  }
  function call(path, code, body) {
    var headers = {};
    if (code) headers["X-Code"] = code;
    if (body) headers["Content-Type"] = "application/json";
    return fetch(API + "/api/schedule/" + path, {
      method: body ? "POST" : "GET", headers: headers, body: body && JSON.stringify(body)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (data) {
        if (!r.ok) throw new Error(data.error && r.status !== 404 ? data.error : "The schedule service is not reachable.");
        return data;
      });
    }, function () { throw new Error("No connection. Nothing was sent."); });
  }
  // Fills a day <select> with the next two weeks.
  function fillDays(select) {
    for (var i = 0; i < 14; i++) {
      var d = addDays(today(), i), o = document.createElement("option");
      o.value = d;
      o.textContent = i === 0 ? "Today" : i === 1 ? "Tomorrow" : dayName(d, { weekday: "long", month: "short", day: "numeric" });
      select.appendChild(o);
    }
  }
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  window.Sched = { today: today, addDays: addDays, dayName: dayName, minutes: minutes, clock: clock,
                   length: length, random: random, call: call, fillDays: fillDays, el: el };
})();
