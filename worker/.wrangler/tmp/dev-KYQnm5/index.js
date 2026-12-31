var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/schedule.js
var FAMILY_SHA = "dc1495a2db67f18a4369b5def9e411579a4b18fa785bdd1500d1356b59a26593";
var OWNER_SHA = "c9fd6523416b5cb02215d0e5136d54b4ddf65d28dd5f10ae8ccbfe2a394fcb06";
var TYPES = ["breakfast", "lunch", "dinner", "appointment"];
var KEEP_SECONDS = 45 * 24 * 3600;
var PER_HOUR = 20;
var MAX_WAITING = 60;
async function sha(text2) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text2));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
__name(sha, "sha");
function reply(request, body, status = 200) {
  const origin = request.headers.get("Origin") || "";
  const ok = origin === "https://lucastang.dev" || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": ok ? origin : "https://lucastang.dev",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, X-Code",
      Vary: "Origin"
    }
  });
}
__name(reply, "reply");
var text = /* @__PURE__ */ __name((value, max) => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : "", "text");
function when(body) {
  const { date, start } = body;
  const minutes = Number(body.minutes);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "") || !/^([01]\d|2[0-3]):[0-5]\d$/.test(start || "")) return null;
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 480) return null;
  const day = Date.parse(date + "T12:00:00Z");
  if (!(Math.abs(day - Date.now()) < 40 * 24 * 3600 * 1e3)) return null;
  return { date, start, minutes };
}
__name(when, "when");
async function entries(env) {
  const found = [];
  let cursor;
  for (let page = 0; page < 3; page++) {
    const list = await env.RSVP_ENTRIES.list({ prefix: "s:", cursor });
    list.keys.forEach((k) => k.metadata && found.push(k.metadata));
    if (list.list_complete) break;
    cursor = list.cursor;
  }
  return found.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
}
__name(entries, "entries");
var save = /* @__PURE__ */ __name((env, entry) => env.RSVP_ENTRIES.put("s:" + entry.id, "1", { metadata: entry, expirationTtl: KEEP_SECONDS }), "save");
async function tooMany(request, env) {
  const key = "srl:" + (await sha(request.headers.get("CF-Connecting-IP") || "local")).slice(0, 16) + ":" + Math.floor(Date.now() / 36e5);
  const used = Number(await env.RSVP_ENTRIES.get(key)) || 0;
  if (used >= PER_HOUR) return true;
  await env.RSVP_ENTRIES.put(key, String(used + 1), { expirationTtl: 3600 });
  return false;
}
__name(tooMany, "tooMany");
async function handleSchedule(request, env, url) {
  if (request.method === "OPTIONS") return reply(request, null, 204);
  if (!env.RSVP_ENTRIES) return reply(request, { error: "storage is not set up" }, 503);
  const route = request.method + " " + url.pathname.slice("/api/schedule/".length);
  const code = await sha(request.headers.get("X-Code") || "");
  const family = code === FAMILY_SHA;
  const owner = code === OWNER_SHA;
  if (route === "GET busy") {
    const busy = (await entries(env)).filter((e) => e.from === "public" && e.status !== "declined").map(({ date, start, minutes }) => ({ date, start, minutes }));
    return reply(request, { busy });
  }
  if (route === "GET family") {
    if (!family) return reply(request, { error: "wrong link" }, 403);
    return reply(request, { entries: (await entries(env)).filter((e) => e.from === "family") });
  }
  if (route === "GET inbox") {
    if (!owner) return reply(request, { error: "forbidden" }, 403);
    return reply(request, { entries: await entries(env) });
  }
  let body;
  try {
    const raw = await request.text();
    if (raw.length > 2e3) throw new Error("too big");
    body = JSON.parse(raw);
    if (!body || typeof body !== "object") throw new Error("not an object");
  } catch {
    return reply(request, { error: "bad request" }, 400);
  }
  if (route === "POST answer") {
    if (!owner) return reply(request, { error: "forbidden" }, 403);
    const entry2 = (await entries(env)).find((e) => e.id === body.id);
    if (!entry2) return reply(request, { error: "not found" }, 404);
    const answered = { ...entry2, status: body.accept === true ? "accepted" : "declined" };
    await save(env, answered);
    return reply(request, { entry: answered });
  }
  if (route !== "POST family" && route !== "POST book") return reply(request, { error: "not found" }, 404);
  if (route === "POST family" && !family) return reply(request, { error: "wrong link" }, 403);
  const time = when(body);
  if (!time) return reply(request, { error: "Pick a day in the next month, a time and a length." }, 400);
  if (await tooMany(request, env)) return reply(request, { error: "Too many at once. Try again in an hour." }, 429);
  const entry = { id: crypto.randomUUID(), ...time };
  if (route === "POST family") {
    if (!TYPES.includes(body.type)) return reply(request, { error: "Pick what it is." }, 400);
    Object.assign(entry, { from: "family", status: "accepted", type: body.type, note: text(body.note, 80) });
  } else {
    const name = text(body.name, 40);
    const what = text(body.what, 80);
    if (!name || !what) return reply(request, { error: "Say who you are and what it is for." }, 400);
    const all = await entries(env);
    if (all.filter((e) => e.from === "public" && e.status === "pending").length >= MAX_WAITING) {
      return reply(request, { error: "Too many requests are waiting. Try later." }, 429);
    }
    const [from, to] = span(entry);
    if (all.some((e) => e.from === "public" && e.status !== "declined" && span(e)[0] < to && from < span(e)[1])) {
      return reply(request, { error: "That time is already booked." }, 409);
    }
    Object.assign(entry, { from: "public", status: "pending", name, what });
  }
  await save(env, entry);
  return reply(request, { entry });
}
__name(handleSchedule, "handleSchedule");
function span(e) {
  const from = Date.parse(e.date + "T" + e.start + ":00Z") / 6e4;
  return [from, from + e.minutes];
}
__name(span, "span");

// src/index.js
var ALLOWED_ORIGIN = "https://lucastang.dev";
var REPO = "ricewas-mis-taken/lucastang.dev";
var CACHE_TTL_SECONDS = 900;
var LEADERBOARD_BRANCH = "leaderboard-data";
var LEADERBOARD_PATH = "leaderboard.json";
var LEADERBOARD_CONTENTS_URL = `https://api.github.com/repos/${REPO}/contents/${LEADERBOARD_PATH}`;
var LEADERBOARD_MAX_ENTRIES = 100;
var LEADERBOARD_NAME_MAX = 5;
var LEADERBOARD_MAX_ATTEMPTS = 3;
var ANALYTICS_BRANCH = "analytics-data";
var ANALYTICS_PATH = "analytics.json";
var ANALYTICS_CONTENTS_URL = `https://api.github.com/repos/${REPO}/contents/${ANALYTICS_PATH}`;
var ANALYTICS_MAX_ATTEMPTS = 3;
var ANALYTICS_GAME_KEYS = ["pacman", "galaga", "frogger", "roadgame", "tetris"];
var ANALYTICS_MAX_PLAY_SECONDS_PER_BEAT = 1800;
var ANALYTICS_MAX_COUNT_PER_BEAT = 20;
var ANALYTICS_MAX_VISITORS = 2e4;
function emptyAnalytics() {
  const perGame = {};
  for (const key of ANALYTICS_GAME_KEYS) perGame[key] = { starts: 0, completions: 0 };
  return {
    totalSessions: 0,
    totalPlaySeconds: 0,
    uniqueVisitors: [],
    arcadeEntries: 0,
    bossWins: 0,
    competeRuns: 0,
    perGame,
    lastUpdated: null
  };
}
__name(emptyAnalytics, "emptyAnalytics");
function sanitizeAnalytics(raw) {
  const base = emptyAnalytics();
  if (!raw || typeof raw !== "object") return base;
  const clean = { ...base };
  if (Number.isFinite(raw.totalSessions)) clean.totalSessions = Math.max(0, Math.floor(raw.totalSessions));
  if (Number.isFinite(raw.totalPlaySeconds)) clean.totalPlaySeconds = Math.max(0, Math.floor(raw.totalPlaySeconds));
  if (Number.isFinite(raw.arcadeEntries)) clean.arcadeEntries = Math.max(0, Math.floor(raw.arcadeEntries));
  if (Number.isFinite(raw.bossWins)) clean.bossWins = Math.max(0, Math.floor(raw.bossWins));
  if (Number.isFinite(raw.competeRuns)) clean.competeRuns = Math.max(0, Math.floor(raw.competeRuns));
  if (Array.isArray(raw.uniqueVisitors)) {
    clean.uniqueVisitors = raw.uniqueVisitors.filter((id) => typeof id === "string").slice(0, ANALYTICS_MAX_VISITORS);
  }
  if (raw.perGame && typeof raw.perGame === "object") {
    for (const key of ANALYTICS_GAME_KEYS) {
      const g = raw.perGame[key];
      clean.perGame[key] = {
        starts: g && Number.isFinite(g.starts) ? Math.max(0, Math.floor(g.starts)) : 0,
        completions: g && Number.isFinite(g.completions) ? Math.max(0, Math.floor(g.completions)) : 0
      };
    }
  }
  if (typeof raw.lastUpdated === "string") clean.lastUpdated = raw.lastUpdated;
  return clean;
}
__name(sanitizeAnalytics, "sanitizeAnalytics");
function clampCount(n) {
  return Math.max(0, Math.min(ANALYTICS_MAX_COUNT_PER_BEAT, Math.floor(Number(n) || 0)));
}
__name(clampCount, "clampCount");
function applyAnalyticsDelta(stats, body, visitorId) {
  const playSeconds = Math.max(0, Math.min(ANALYTICS_MAX_PLAY_SECONDS_PER_BEAT, Math.floor(Number(body.playSecondsDelta) || 0)));
  stats.totalPlaySeconds += playSeconds;
  if (body.sessionNew) stats.totalSessions += 1;
  if (visitorId && stats.uniqueVisitors.length < ANALYTICS_MAX_VISITORS && !stats.uniqueVisitors.includes(visitorId)) {
    stats.uniqueVisitors.push(visitorId);
  }
  stats.arcadeEntries += clampCount(body.arcadeEnteredDelta);
  stats.bossWins += clampCount(body.bossWinsDelta);
  stats.competeRuns += clampCount(body.competeRunsDelta);
  if (body.gameStarts && typeof body.gameStarts === "object") {
    for (const key of ANALYTICS_GAME_KEYS) {
      if (body.gameStarts[key] != null) stats.perGame[key].starts += clampCount(body.gameStarts[key]);
    }
  }
  if (body.gameCompletions && typeof body.gameCompletions === "object") {
    for (const key of ANALYTICS_GAME_KEYS) {
      if (body.gameCompletions[key] != null) stats.perGame[key].completions += clampCount(body.gameCompletions[key]);
    }
  }
  stats.lastUpdated = (/* @__PURE__ */ new Date()).toISOString();
  return stats;
}
__name(applyAnalyticsDelta, "applyAnalyticsDelta");
async function handleAnalyticsGet(env) {
  try {
    const res = await fetch(`${ANALYTICS_CONTENTS_URL}?ref=${ANALYTICS_BRANCH}`, {
      headers: githubHeaders(env.GITHUB_TOKEN)
    });
    if (res.status === 404) {
      return new Response(JSON.stringify(emptyAnalytics()), {
        status: 200,
        headers: { "Content-Type": "application/json", ...corsHeaders() }
      });
    }
    if (!res.ok) throw new Error(`contents fetch ${res.status}`);
    const file = await res.json();
    const stats = sanitizeAnalytics(JSON.parse(base64ToUtf8(file.content)));
    const { uniqueVisitors, ...publicStats } = stats;
    return new Response(JSON.stringify({ ...publicStats, uniqueVisitorCount: uniqueVisitors.length }), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=30",
        ...corsHeaders()
      }
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: "analytics_unavailable" }), {
      status: 503,
      headers: { "Content-Type": "application/json", ...corsHeaders() }
    });
  }
}
__name(handleAnalyticsGet, "handleAnalyticsGet");
async function handleAnalyticsPost(request, env) {
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }
  const visitorId = typeof body?.visitorId === "string" ? body.visitorId.slice(0, 100) : null;
  const headers = githubHeaders(env.GITHUB_TOKEN);
  try {
    let putRes;
    for (let attempt = 0; attempt < ANALYTICS_MAX_ATTEMPTS; attempt++) {
      let stats = emptyAnalytics();
      let sha2;
      const getRes = await fetch(`${ANALYTICS_CONTENTS_URL}?ref=${ANALYTICS_BRANCH}`, { headers });
      if (getRes.ok) {
        const file = await getRes.json();
        sha2 = file.sha;
        stats = sanitizeAnalytics(JSON.parse(base64ToUtf8(file.content)));
      } else if (getRes.status !== 404) {
        throw new Error(`github get ${getRes.status}`);
      }
      applyAnalyticsDelta(stats, body, visitorId);
      putRes = await fetch(ANALYTICS_CONTENTS_URL, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "analytics: record usage beat",
          content: utf8ToBase64(JSON.stringify(stats, null, 2)),
          branch: ANALYTICS_BRANCH,
          ...sha2 ? { sha: sha2 } : {}
        })
      });
      if (putRes.ok) break;
      if (putRes.status !== 409 || attempt === ANALYTICS_MAX_ATTEMPTS - 1) {
        throw new Error(`github put ${putRes.status}`);
      }
    }
  } catch (e) {
    return new Response(null, { status: 503, headers: corsHeaders() });
  }
  return new Response(null, { status: 204, headers: corsHeaders() });
}
__name(handleAnalyticsPost, "handleAnalyticsPost");
function githubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    "User-Agent": "lucastang-dev-worker",
    Accept: "application/vnd.github+json"
  };
}
__name(githubHeaders, "githubHeaders");
function sanitizeEntries(entries2) {
  if (!Array.isArray(entries2)) return [];
  return entries2.filter((e) => e && typeof e.name === "string" && Number.isFinite(e.score));
}
__name(sanitizeEntries, "sanitizeEntries");
function utf8ToBase64(str) {
  return btoa(unescape(encodeURIComponent(str)));
}
__name(utf8ToBase64, "utf8ToBase64");
function base64ToUtf8(b64) {
  return decodeURIComponent(escape(atob(b64.replace(/\n/g, ""))));
}
__name(base64ToUtf8, "base64ToUtf8");
function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  };
}
__name(corsHeaders, "corsHeaders");
function relativeTime(isoDate) {
  const diffMs = Date.now() - new Date(isoDate).getTime();
  const minutes = Math.floor(diffMs / 6e4);
  if (minutes < 60) return `${Math.max(minutes, 1)}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}
__name(relativeTime, "relativeTime");
async function fetchGithubJson(url, token) {
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      "User-Agent": "lucastang-dev-worker",
      Accept: "application/vnd.github+json"
    }
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status} for ${url}`);
  return res.json();
}
__name(fetchGithubJson, "fetchGithubJson");
async function buildGithubPayload(env) {
  const [commitsRaw, repoRaw] = await Promise.all([
    fetchGithubJson(`https://api.github.com/repos/${REPO}/commits?per_page=3`, env.GITHUB_TOKEN),
    fetchGithubJson(`https://api.github.com/repos/${REPO}`, env.GITHUB_TOKEN)
  ]);
  const commits = commitsRaw.slice(0, 3).map((c) => ({
    sha: c.sha.slice(0, 7),
    message: c.commit.message.split("\n")[0],
    relativeTime: relativeTime(c.commit.committer.date)
  }));
  let contributions = [];
  try {
    const owner = REPO.split("/")[0];
    const contribRes = await fetch(`https://github-contributions-api.jogruber.de/v4/${owner}?y=last`);
    if (contribRes.ok) {
      const contribJson = await contribRes.json();
      contributions = contribJson.contributions || [];
    }
  } catch (e) {
    contributions = [];
  }
  return {
    commits,
    stars: repoRaw.stargazers_count,
    forks: repoRaw.forks_count,
    contributions
  };
}
__name(buildGithubPayload, "buildGithubPayload");
async function handleGithub(request, env, ctx) {
  const cache = caches.default;
  const cacheKey = new Request(request.url, request);
  const cached = await cache.match(cacheKey);
  if (cached) return cached;
  let payload;
  try {
    payload = await buildGithubPayload(env);
  } catch (e) {
    return new Response(JSON.stringify({ error: "upstream_failure" }), {
      status: 502,
      headers: { "Content-Type": "application/json", ...corsHeaders() }
    });
  }
  const response = new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}`,
      ...corsHeaders()
    }
  });
  ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return response;
}
__name(handleGithub, "handleGithub");
async function handleLeaderboardGet(env) {
  try {
    const res = await fetch(`${LEADERBOARD_CONTENTS_URL}?ref=${LEADERBOARD_BRANCH}`, {
      headers: githubHeaders(env.GITHUB_TOKEN)
    });
    if (res.status === 404) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json", ...corsHeaders() }
      });
    }
    if (!res.ok) throw new Error(`contents fetch ${res.status}`);
    const file = await res.json();
    const entries2 = sanitizeEntries(JSON.parse(base64ToUtf8(file.content)));
    return new Response(JSON.stringify(entries2), {
      status: 200,
      headers: { "Content-Type": "application/json", ...corsHeaders() }
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: "leaderboard_unavailable" }), {
      status: 503,
      headers: { "Content-Type": "application/json", ...corsHeaders() }
    });
  }
}
__name(handleLeaderboardGet, "handleLeaderboardGet");
async function handleLeaderboardPost(request, env) {
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: "invalid_json" }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...corsHeaders() }
    });
  }
  const name = typeof body?.name === "string" ? body.name.trim().slice(0, LEADERBOARD_NAME_MAX) : "";
  const score = Number(body?.score);
  if (!name || !Number.isFinite(score)) {
    return new Response(JSON.stringify({ error: "invalid_entry" }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...corsHeaders() }
    });
  }
  const headers = githubHeaders(env.GITHUB_TOKEN);
  let trimmed;
  try {
    let putRes;
    for (let attempt = 0; attempt < LEADERBOARD_MAX_ATTEMPTS; attempt++) {
      let entries2 = [];
      let sha2;
      const getRes = await fetch(`${LEADERBOARD_CONTENTS_URL}?ref=${LEADERBOARD_BRANCH}`, { headers });
      if (getRes.ok) {
        const file = await getRes.json();
        sha2 = file.sha;
        entries2 = sanitizeEntries(JSON.parse(base64ToUtf8(file.content)));
      } else if (getRes.status !== 404) {
        throw new Error(`github get ${getRes.status}`);
      }
      entries2.push({ name, score });
      entries2.sort((a, b) => b.score - a.score);
      trimmed = entries2.slice(0, LEADERBOARD_MAX_ENTRIES);
      putRes = await fetch(LEADERBOARD_CONTENTS_URL, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: `leaderboard: add ${name} (${score})`,
          content: utf8ToBase64(JSON.stringify(trimmed, null, 2)),
          branch: LEADERBOARD_BRANCH,
          ...sha2 ? { sha: sha2 } : {}
        })
      });
      if (putRes.ok) break;
      if (putRes.status !== 409 || attempt === LEADERBOARD_MAX_ATTEMPTS - 1) {
        throw new Error(`github put ${putRes.status}`);
      }
    }
  } catch (e) {
    return new Response(JSON.stringify({ error: "leaderboard_unavailable" }), {
      status: 503,
      headers: { "Content-Type": "application/json", ...corsHeaders() }
    });
  }
  return new Response(JSON.stringify(trimmed), {
    status: 200,
    headers: { "Content-Type": "application/json", ...corsHeaders() }
  });
}
__name(handleLeaderboardPost, "handleLeaderboardPost");
var RSVP_BRANCH = "rsvp-data";
var RSVP_PATH = "rsvp.json";
var RSVP_CONTENTS_URL = `https://api.github.com/repos/${REPO}/contents/${RSVP_PATH}`;
var RSVP_PLATFORMS = ["windows", "mac", "chrome", "firefox", "iphone"];
var RSVP_MAX_IDS = 2e4;
var RSVP_MAX_ATTEMPTS = 3;
function emptyRsvp() {
  const platforms = {};
  for (const key of RSVP_PLATFORMS) platforms[key] = 0;
  return { total: 0, platforms, ids: [] };
}
__name(emptyRsvp, "emptyRsvp");
function sanitizeRsvp(raw) {
  const clean = emptyRsvp();
  if (!raw || typeof raw !== "object") return clean;
  clean.ids = Array.isArray(raw.ids) ? raw.ids.filter((id) => typeof id === "string").slice(0, RSVP_MAX_IDS) : [];
  for (const key of RSVP_PLATFORMS) clean.platforms[key] = Math.max(0, Math.floor(Number(raw.platforms?.[key]) || 0));
  clean.total = clean.ids.length;
  return clean;
}
__name(sanitizeRsvp, "sanitizeRsvp");
function publicRsvp(stats) {
  return { total: stats.total, platforms: stats.platforms };
}
__name(publicRsvp, "publicRsvp");
async function handleRsvpGet(env) {
  try {
    const res = await fetch(`${RSVP_CONTENTS_URL}?ref=${RSVP_BRANCH}`, { headers: githubHeaders(env.GITHUB_TOKEN) });
    const stats = res.status === 404 ? emptyRsvp() : sanitizeRsvp(JSON.parse(base64ToUtf8((await res.json()).content)));
    if (!res.ok && res.status !== 404) throw new Error(`contents fetch ${res.status}`);
    return new Response(JSON.stringify(publicRsvp(stats)), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=20", ...corsHeaders() }
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: "rsvp_unavailable" }), {
      status: 503,
      headers: { "Content-Type": "application/json", ...corsHeaders() }
    });
  }
}
__name(handleRsvpGet, "handleRsvpGet");
var RSVP_PRICES = ["free", "under-3", "3-5", "5-8", "8-12", "12-plus"];
var RSVP_MODELS = ["subscription", "one-time", "either"];
function cleanRsvpEntry(body, wants) {
  const text2 = /* @__PURE__ */ __name((v, n) => typeof v === "string" ? v.trim().slice(0, n) : "", "text");
  const email = text2(body?.contact?.email, 120);
  const phone = text2(body?.contact?.phone, 30);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { error: "bad_email" };
  if (phone && (!/^[+()\d\s.-]{7,30}$/.test(phone) || phone.replace(/\D/g, "").length < 7)) return { error: "bad_phone" };
  const price = RSVP_PRICES.includes(body?.price) ? body.price : "";
  const model = RSVP_MODELS.includes(body?.payModel) ? body.payModel : "";
  const payPlatforms = Array.isArray(body?.payPlatforms) ? [...new Set(body.payPlatforms.filter((p) => RSVP_PLATFORMS.includes(p)))] : [];
  return { value: { email, phone, price, payModel: model, payPlatforms, wantPlatforms: [...new Set(wants)], struggle: text2(body?.struggle, 400) } };
}
__name(cleanRsvpEntry, "cleanRsvpEntry");
async function handleRsvpExport(request, env, url) {
  const auth = request.headers.get("Authorization") || "";
  if (!env.ADMIN_TOKEN || auth !== `Bearer ${env.ADMIN_TOKEN}` || !env.RSVP_ENTRIES) {
    return new Response("Forbidden", { status: 403 });
  }
  const rows = [];
  let cursor;
  for (let page = 0; page < 20; page++) {
    const list = await env.RSVP_ENTRIES.list({ prefix: "e:", cursor, limit: 1e3 });
    const values = await Promise.all(list.keys.map((k) => env.RSVP_ENTRIES.get(k.name, "json")));
    values.forEach((v) => v && rows.push(v));
    if (list.list_complete) break;
    cursor = list.cursor;
  }
  if (url.searchParams.get("format") === "csv") {
    const cols = ["updatedAt", "email", "unsubscribed", "emailedAt", "phone", "price", "payModel", "payPlatforms", "wantPlatforms", "struggle"];
    const esc = /* @__PURE__ */ __name((v) => `"${String(Array.isArray(v) ? v.join("|") : v ?? "").replace(/"/g, '""')}"`, "esc");
    const csv = [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
    return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8" } });
  }
  return new Response(JSON.stringify(rows, null, 2), { headers: { "Content-Type": "application/json" } });
}
__name(handleRsvpExport, "handleRsvpExport");
var SITE = "https://lucastang.dev";
var API = "https://lucastang-dev-api.lucastang.workers.dev";
function thankYouHtml(unsubscribeUrl) {
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f4f5f8;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f8;padding:32px 12px;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#0d1424;">
<tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #d8dce6;">
<tr><td style="background:#0a0f22;padding:36px 36px 30px;">
<img src="${SITE}/carmen/logo.png" width="56" height="56" alt="Carmen Focus" style="display:block;border-radius:14px;">
<h1 style="margin:22px 0 6px;font-size:34px;line-height:1.1;color:#ffffff;letter-spacing:-0.5px;">You&rsquo;re on the list.</h1>
<p style="margin:0;font-size:17px;line-height:1.5;color:#b6bfdc;">Thanks for RSVPing to Carmen Focus.</p>
</td></tr>
<tr><td style="padding:30px 36px 8px;">
<a href="${SITE}/carmen/#film"><img src="${SITE}/carmen/poster.jpg" width="528" alt="Watch the Carmen Focus film" style="display:block;width:100%;max-width:528px;border-radius:10px;border:1px solid #d8dce6;"></a>
</td></tr>
<tr><td style="padding:20px 36px 0;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eaf6f1;border-left:4px solid #17855f;border-radius:6px;">
<tr><td style="padding:16px 18px;font-size:16px;line-height:1.5;color:#0d1424;"><b>Your early supporter perk:</b> your first year of Carmen is free, if Carmen becomes paid.</td></tr>
</table>
</td></tr>
<tr><td style="padding:24px 36px 8px;font-size:16px;line-height:1.6;color:#2b3350;">
<p style="margin:0 0 14px;">Carmen blocks distracting apps and sites on every device you use, keeps rules for each task, and scores your days. It&rsquo;s still being built, and you&rsquo;re one of the people it&rsquo;s being built for.</p>
<p style="margin:0 0 14px;">I&rsquo;ll keep emailing you as new things get done: new features, the platforms you asked for, and when it&rsquo;s ready for you to try. Not often, and only about Carmen.</p>
<p style="margin:0;">Lucas</p>
</td></tr>
<tr><td style="padding:24px 36px 34px;">
<a href="${SITE}/carmen/" style="display:inline-block;background:#2a44d4;color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;padding:13px 24px;border-radius:8px;">See the Carmen page</a>
</td></tr>
<tr><td style="padding:18px 36px;background:#f8f9fb;border-top:1px solid #e4e7ef;font-size:13px;line-height:1.5;color:#6a7088;">
You got this because you RSVPed at lucastang.dev/carmen. <a href="${unsubscribeUrl}" style="color:#6a7088;">Unsubscribe</a>
</td></tr>
</table>
</td></tr></table></body></html>`;
}
__name(thankYouHtml, "thankYouHtml");
async function sendThankYou(env, record) {
  const unsubscribeUrl = `${API}/api/rsvp/unsubscribe?id=${encodeURIComponent(record.id)}`;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: env.EMAIL_FROM || "Carmen Focus <carmen@lucastang.dev>",
      to: [record.email],
      subject: "You're on the list for Carmen Focus",
      html: thankYouHtml(unsubscribeUrl),
      text: "You're on the list for Carmen Focus. Your first year is free if Carmen becomes paid. I'll keep emailing you as new things get done. - Lucas\n\nUnsubscribe: " + unsubscribeUrl,
      headers: { "List-Unsubscribe": `<${unsubscribeUrl}>` }
    })
  });
  if (!res.ok) throw new Error(`resend ${res.status}`);
  await env.RSVP_ENTRIES.put(`e:${record.id}`, JSON.stringify({ ...record, emailedAt: (/* @__PURE__ */ new Date()).toISOString() }));
}
__name(sendThankYou, "sendThankYou");
async function handleRsvpUnsubscribe(env, url) {
  const id = url.searchParams.get("id") || "";
  if (env.RSVP_ENTRIES && /^[A-Za-z0-9-]{8,64}$/.test(id)) {
    const rec = await env.RSVP_ENTRIES.get(`e:${id}`, "json");
    if (rec) await env.RSVP_ENTRIES.put(`e:${id}`, JSON.stringify({ ...rec, unsubscribed: true }));
  }
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:Segoe UI,Arial,sans-serif;padding:48px 20px;text-align:center;color:#0d1424"><h1>You&rsquo;re unsubscribed.</h1><p>You won&rsquo;t get more Carmen emails. Your RSVP still counts.</p><p><a href="${SITE}/carmen/">Back to Carmen</a></p></body>`, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}
__name(handleRsvpUnsubscribe, "handleRsvpUnsubscribe");
async function handleRsvpPost(request, env, ctx) {
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: "bad_request" }), { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders() } });
  }
  const id = typeof body?.id === "string" ? body.id.slice(0, 64) : "";
  const wants = Array.isArray(body?.platforms) ? body.platforms.filter((p) => RSVP_PLATFORMS.includes(p)) : [];
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) {
    return new Response(JSON.stringify({ error: "bad_id" }), { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders() } });
  }
  const entry = cleanRsvpEntry(body, wants);
  if (entry.error) {
    return new Response(JSON.stringify({ error: entry.error }), { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders() } });
  }
  let referral = null;
  if (env.RSVP_ENTRIES) {
    try {
      const previous = await env.RSVP_ENTRIES.get(`e:${id}`, "json");
      const code = previous?.code || await newReferralCode(env);
      const ref = typeof body?.ref === "string" && /^[a-z0-9]{6}$/.test(body.ref) ? body.ref : "";
      const record = { id, ...entry.value, code, referredBy: previous ? previous.referredBy || "" : ref, referrals: previous?.referrals || [], emailedAt: previous?.emailedAt || "", unsubscribed: !!previous?.unsubscribed, updatedAt: (/* @__PURE__ */ new Date()).toISOString() };
      await env.RSVP_ENTRIES.put(`e:${id}`, JSON.stringify(record));
      if (!previous?.code) await env.RSVP_ENTRIES.put(`c:${code}`, id);
      if (!previous && ref && ref !== code) await creditReferral(env, ref, id);
      referral = { code, referrals: record.referrals.length };
      if (record.email && !record.emailedAt && env.RESEND_API_KEY) {
        const send = sendThankYou(env, record).catch(() => {
        });
        if (ctx?.waitUntil) ctx.waitUntil(send);
        else await send;
      }
    } catch (e) {
      return new Response(JSON.stringify({ error: "rsvp_unavailable" }), { status: 503, headers: { "Content-Type": "application/json", ...corsHeaders() } });
    }
  }
  const headers = githubHeaders(env.GITHUB_TOKEN);
  let stats = emptyRsvp();
  try {
    for (let attempt = 0; attempt < RSVP_MAX_ATTEMPTS; attempt++) {
      let sha2;
      const getRes = await fetch(`${RSVP_CONTENTS_URL}?ref=${RSVP_BRANCH}`, { headers });
      if (getRes.ok) {
        const file = await getRes.json();
        sha2 = file.sha;
        stats = sanitizeRsvp(JSON.parse(base64ToUtf8(file.content)));
      } else if (getRes.status !== 404) {
        throw new Error(`github get ${getRes.status}`);
      }
      if (stats.ids.includes(id)) break;
      if (stats.ids.length >= RSVP_MAX_IDS) break;
      stats.ids.push(id);
      stats.total = stats.ids.length;
      for (const key of new Set(wants)) stats.platforms[key] += 1;
      const putRes = await fetch(RSVP_CONTENTS_URL, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "rsvp: record interest",
          content: utf8ToBase64(JSON.stringify(stats, null, 2)),
          branch: RSVP_BRANCH,
          ...sha2 ? { sha: sha2 } : {}
        })
      });
      if (putRes.ok) break;
      if (putRes.status !== 409 || attempt === RSVP_MAX_ATTEMPTS - 1) throw new Error(`github put ${putRes.status}`);
    }
  } catch (e) {
    return new Response(JSON.stringify({ error: "rsvp_unavailable" }), { status: 503, headers: { "Content-Type": "application/json", ...corsHeaders() } });
  }
  return new Response(JSON.stringify({ ...publicRsvp(stats), ...referral || {} }), { status: 200, headers: { "Content-Type": "application/json", ...corsHeaders() } });
}
__name(handleRsvpPost, "handleRsvpPost");
var REFERRAL_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
var REFERRAL_MAX = 1e3;
async function newReferralCode(env) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    const code = Array.from(bytes, (b) => REFERRAL_ALPHABET[b % REFERRAL_ALPHABET.length]).join("");
    if (!await env.RSVP_ENTRIES.get(`c:${code}`)) return code;
  }
  throw new Error("no free referral code");
}
__name(newReferralCode, "newReferralCode");
async function creditReferral(env, code, newId) {
  const ownerId = await env.RSVP_ENTRIES.get(`c:${code}`);
  if (!ownerId || ownerId === newId) return;
  const owner = await env.RSVP_ENTRIES.get(`e:${ownerId}`, "json");
  if (!owner) return;
  const referrals = Array.isArray(owner.referrals) ? owner.referrals : [];
  if (referrals.includes(newId) || referrals.length >= REFERRAL_MAX) return;
  await env.RSVP_ENTRIES.put(`e:${ownerId}`, JSON.stringify({ ...owner, referrals: [...referrals, newId] }));
}
__name(creditReferral, "creditReferral");
async function handleReferralGet(env, url) {
  const code = url.searchParams.get("code") || "";
  let count = 0;
  if (env.RSVP_ENTRIES && /^[a-z0-9]{6}$/.test(code)) {
    const ownerId = await env.RSVP_ENTRIES.get(`c:${code}`);
    const owner = ownerId ? await env.RSVP_ENTRIES.get(`e:${ownerId}`, "json") : null;
    count = Array.isArray(owner?.referrals) ? owner.referrals.length : 0;
  }
  return new Response(JSON.stringify({ code, referrals: count }), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...corsHeaders() } });
}
__name(handleReferralGet, "handleReferralGet");
var src_default = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/schedule/")) {
      return handleSchedule(request, env, url);
    }
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders() });
    }
    if (url.pathname === "/api/github" && request.method === "GET") {
      return handleGithub(request, env, ctx);
    }
    if (url.pathname === "/api/leaderboard" && request.method === "GET") {
      return handleLeaderboardGet(env);
    }
    if (url.pathname === "/api/leaderboard" && request.method === "POST") {
      return handleLeaderboardPost(request, env);
    }
    if (url.pathname === "/api/analytics" && request.method === "GET") {
      return handleAnalyticsGet(env);
    }
    if (url.pathname === "/api/analytics" && request.method === "POST") {
      return handleAnalyticsPost(request, env);
    }
    if (url.pathname === "/api/rsvp/unsubscribe" && request.method === "GET") {
      return handleRsvpUnsubscribe(env, url);
    }
    if (url.pathname === "/api/rsvp/export" && request.method === "GET") {
      return handleRsvpExport(request, env, url);
    }
    if (url.pathname === "/api/rsvp/referrals" && request.method === "GET") {
      return handleReferralGet(env, url);
    }
    if (url.pathname === "/api/rsvp" && request.method === "GET") {
      return handleRsvpGet(env);
    }
    if (url.pathname === "/api/rsvp" && request.method === "POST") {
      return handleRsvpPost(request, env, ctx);
    }
    return new Response("Not found", { status: 404, headers: corsHeaders() });
  }
};

// ../../../../AppData/Local/npm-cache/_npx/32026684e21afda6/node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts
var drainBody = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
}, "drainBody");
var middleware_ensure_req_body_drained_default = drainBody;

// ../../../../AppData/Local/npm-cache/_npx/32026684e21afda6/node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts
function reduceError(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError(e.cause)
  };
}
__name(reduceError, "reduceError");
var jsonError = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError(e);
    const body = JSON.stringify(error);
    const headers = {
      "Content-Type": "application/json",
      "MF-Experimental-Error-Stack": "true"
    };
    const encoded = encodeURIComponent(body);
    if (encoded.length <= 8192) {
      headers["MF-Experimental-Error-Stack-Payload"] = encoded;
    }
    return new Response(body, { status: 500, headers });
  }
}, "jsonError");
var middleware_miniflare3_json_error_default = jsonError;

// .wrangler/tmp/bundle-9MBkzR/middleware-insertion-facade.js
var __INTERNAL_WRANGLER_MIDDLEWARE__ = [
  middleware_ensure_req_body_drained_default,
  middleware_miniflare3_json_error_default
];
var middleware_insertion_facade_default = src_default;

// ../../../../AppData/Local/npm-cache/_npx/32026684e21afda6/node_modules/wrangler/templates/middleware/common.ts
var __facade_middleware__ = [];
function __facade_register__(...args) {
  __facade_middleware__.push(...args.flat());
}
__name(__facade_register__, "__facade_register__");
function __facade_invokeChain__(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
__name(__facade_invokeChain__, "__facade_invokeChain__");
function __facade_invoke__(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__(request, env, ctx, dispatch, [
    ...__facade_middleware__,
    finalMiddleware
  ]);
}
__name(__facade_invoke__, "__facade_invoke__");

// .wrangler/tmp/bundle-9MBkzR/middleware-loader.entry.ts
var __Facade_ScheduledController__ = class ___Facade_ScheduledController__ {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  scheduledTime;
  cron;
  static {
    __name(this, "__Facade_ScheduledController__");
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof ___Facade_ScheduledController__)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler(worker) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return worker;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  const fetchDispatcher = /* @__PURE__ */ __name(function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  }, "fetchDispatcher");
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = /* @__PURE__ */ __name(function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      }, "dispatcher");
      return __facade_invoke__(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
__name(wrapExportedHandler, "wrapExportedHandler");
function wrapWorkerEntrypoint(klass) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return klass;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  return class extends klass {
    #fetchDispatcher = /* @__PURE__ */ __name((request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    }, "#fetchDispatcher");
    #dispatcher = /* @__PURE__ */ __name((type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    }, "#dispatcher");
    fetch(request) {
      return __facade_invoke__(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
__name(wrapWorkerEntrypoint, "wrapWorkerEntrypoint");
var WRAPPED_ENTRY;
if (typeof middleware_insertion_facade_default === "object") {
  WRAPPED_ENTRY = wrapExportedHandler(middleware_insertion_facade_default);
} else if (typeof middleware_insertion_facade_default === "function") {
  WRAPPED_ENTRY = wrapWorkerEntrypoint(middleware_insertion_facade_default);
}
var middleware_loader_entry_default = WRAPPED_ENTRY;
export {
  __INTERNAL_WRANGLER_MIDDLEWARE__,
  middleware_loader_entry_default as default
};
//# sourceMappingURL=index.js.map
