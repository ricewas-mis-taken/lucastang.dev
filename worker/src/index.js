import { handleSchedule } from "./schedule.js";

const ALLOWED_ORIGIN = "https://lucastang.dev";
const REPO = "ricewas-mis-taken/lucastang.dev";
const CACHE_TTL_SECONDS = 900; // 15 min

// Leaderboard entries live as a JSON file committed to a dedicated data-only
// branch of this same repo (not `main`, so a score submission never
// triggers a Pages rebuild and never pollutes real commit history). Both
// reads and writes go through GitHub's Contents API (not the raw CDN, which
// caches for several minutes and could show a stale list right after a
// write). Reuses GITHUB_TOKEN — the `public_repo` scope it already has for
// the commit/star widget includes write access to code on public repos, so
// no new secret or Cloudflare resource is needed.
const LEADERBOARD_BRANCH = "leaderboard-data";
const LEADERBOARD_PATH = "leaderboard.json";
const LEADERBOARD_CONTENTS_URL = `https://api.github.com/repos/${REPO}/contents/${LEADERBOARD_PATH}`;
const LEADERBOARD_MAX_ENTRIES = 100;
const LEADERBOARD_NAME_MAX = 5;
// Retries a PUT that lost a sha race against a concurrent submission (see
// handleLeaderboardPost) instead of dropping the score.
const LEADERBOARD_MAX_ATTEMPTS = 3;

// Same storage pattern as the leaderboard: one JSON file on a dedicated
// data branch, read-modify-write via GitHub Contents API. Unlike the
// leaderboard, this file holds running *aggregate counters*, not an
// append-only log — the client (src/lib/analytics.js in excel-jam) batches
// its own events into deltas (one beacon per visibility-hidden/pagehide,
// plus a 60s heartbeat while a tab stays open) and this endpoint just adds
// each delta onto the totals. That keeps the file a fixed handful of
// fields forever regardless of traffic, instead of growing one row per
// session the way a raw event log would.
const ANALYTICS_BRANCH = "analytics-data";
const ANALYTICS_PATH = "analytics.json";
const ANALYTICS_CONTENTS_URL = `https://api.github.com/repos/${REPO}/contents/${ANALYTICS_PATH}`;
const ANALYTICS_MAX_ATTEMPTS = 3;
const ANALYTICS_GAME_KEYS = ["pacman", "galaga", "frogger", "roadgame", "tetris"];
// Clamp any single delta so one misbehaving/replayed beacon can't blow the
// totals out — a real heartbeat never exceeds HEARTBEAT_MS (60s) plus some
// slack for a backgrounded tab's timer being throttled.
const ANALYTICS_MAX_PLAY_SECONDS_PER_BEAT = 1800;
const ANALYTICS_MAX_COUNT_PER_BEAT = 20;
// Caps how many unique visitor ids we'll remember for the unique-player
// count. At jam scale this is generous headroom; if it's ever hit, unique
// visitors becomes an undercount (new ids stop being added) rather than
// the file growing without bound.
const ANALYTICS_MAX_VISITORS = 20000;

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
    lastUpdated: null,
  };
}

// Trusts a freshly-fetched stored file about as little as the leaderboard
// does: a hand-edited or corrupted file shouldn't crash the endpoint or
// let NaN/garbage poison every future total.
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
        completions: g && Number.isFinite(g.completions) ? Math.max(0, Math.floor(g.completions)) : 0,
      };
    }
  }
  if (typeof raw.lastUpdated === "string") clean.lastUpdated = raw.lastUpdated;
  return clean;
}

function clampCount(n) {
  return Math.max(0, Math.min(ANALYTICS_MAX_COUNT_PER_BEAT, Math.floor(Number(n) || 0)));
}

// Applies one client beacon's delta onto the stored totals in place.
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

  stats.lastUpdated = new Date().toISOString();
  return stats;
}

async function handleAnalyticsGet(env) {
  try {
    const res = await fetch(`${ANALYTICS_CONTENTS_URL}?ref=${ANALYTICS_BRANCH}`, {
      headers: githubHeaders(env.GITHUB_TOKEN),
    });
    if (res.status === 404) {
      return new Response(JSON.stringify(emptyAnalytics()), {
        status: 200,
        headers: { "Content-Type": "application/json", ...corsHeaders() },
      });
    }
    if (!res.ok) throw new Error(`contents fetch ${res.status}`);
    const file = await res.json();
    const stats = sanitizeAnalytics(JSON.parse(base64ToUtf8(file.content)));
    // uniqueVisitors is an internal implementation detail (raw ids), not
    // something the public stats page needs — expose only its count.
    const { uniqueVisitors, ...publicStats } = stats;
    return new Response(JSON.stringify({ ...publicStats, uniqueVisitorCount: uniqueVisitors.length }), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=30",
        ...corsHeaders(),
      },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: "analytics_unavailable" }), {
      status: 503,
      headers: { "Content-Type": "application/json", ...corsHeaders() },
    });
  }
}

async function handleAnalyticsPost(request, env) {
  let body;
  try {
    body = await request.json();
  } catch (e) {
    // sendBeacon can't set a Content-Type reliably in every browser, so a
    // malformed/empty body is expected background noise, not an error
    // worth surfacing — just drop the beat.
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  const visitorId = typeof body?.visitorId === "string" ? body.visitorId.slice(0, 100) : null;
  const headers = githubHeaders(env.GITHUB_TOKEN);

  try {
    let putRes;
    for (let attempt = 0; attempt < ANALYTICS_MAX_ATTEMPTS; attempt++) {
      let stats = emptyAnalytics();
      let sha;
      const getRes = await fetch(`${ANALYTICS_CONTENTS_URL}?ref=${ANALYTICS_BRANCH}`, { headers });
      if (getRes.ok) {
        const file = await getRes.json();
        sha = file.sha;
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
          ...(sha ? { sha } : {}),
        }),
      });
      if (putRes.ok) break;
      if (putRes.status !== 409 || attempt === ANALYTICS_MAX_ATTEMPTS - 1) {
        throw new Error(`github put ${putRes.status}`);
      }
    }
  } catch (e) {
    // Fire-and-forget from the client's perspective (sendBeacon has no
    // response callback), so there's no retry benefit to a non-204 here —
    // but keep the real status for direct/manual POSTs and server logs.
    return new Response(null, { status: 503, headers: corsHeaders() });
  }

  return new Response(null, { status: 204, headers: corsHeaders() });
}

function githubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    "User-Agent": "lucastang-dev-worker",
    Accept: "application/vnd.github+json",
  };
}

// Existing entries are trusted less than the one being submitted right now
// (which handleLeaderboardPost already validates): the stored file could in
// principle be hand-edited or corrupted, and a non-numeric score would make
// the sort comparator return NaN and silently scramble every ranking.
function sanitizeEntries(entries) {
  if (!Array.isArray(entries)) return [];
  return entries.filter((e) => e && typeof e.name === "string" && Number.isFinite(e.score));
}

function utf8ToBase64(str) {
  return btoa(unescape(encodeURIComponent(str)));
}

function base64ToUtf8(b64) {
  return decodeURIComponent(escape(atob(b64.replace(/\n/g, ""))));
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

function relativeTime(isoDate) {
  const diffMs = Date.now() - new Date(isoDate).getTime();
  const minutes = Math.floor(diffMs / 60000);
  if (minutes < 60) return `${Math.max(minutes, 1)}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

async function fetchGithubJson(url, token) {
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      "User-Agent": "lucastang-dev-worker",
      Accept: "application/vnd.github+json",
    },
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status} for ${url}`);
  return res.json();
}

async function buildGithubPayload(env) {
  const [commitsRaw, repoRaw] = await Promise.all([
    fetchGithubJson(`https://api.github.com/repos/${REPO}/commits?per_page=3`, env.GITHUB_TOKEN),
    fetchGithubJson(`https://api.github.com/repos/${REPO}`, env.GITHUB_TOKEN),
  ]);

  const commits = commitsRaw.slice(0, 3).map((c) => ({
    sha: c.sha.slice(0, 7),
    message: c.commit.message.split("\n")[0],
    relativeTime: relativeTime(c.commit.committer.date),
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
    contributions,
  };
}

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
      headers: { "Content-Type": "application/json", ...corsHeaders() },
    });
  }

  const response = new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": `public, max-age=${CACHE_TTL_SECONDS}`,
      ...corsHeaders(),
    },
  });

  ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return response;
}

async function handleLeaderboardGet(env) {
  try {
    const res = await fetch(`${LEADERBOARD_CONTENTS_URL}?ref=${LEADERBOARD_BRANCH}`, {
      headers: githubHeaders(env.GITHUB_TOKEN),
    });
    if (res.status === 404) {
      // Branch/file not created yet — the client falls back to its own
      // seed rows on an empty list, same as any other empty leaderboard.
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json", ...corsHeaders() },
      });
    }
    if (!res.ok) throw new Error(`contents fetch ${res.status}`);
    const file = await res.json();
    const entries = sanitizeEntries(JSON.parse(base64ToUtf8(file.content)));
    return new Response(JSON.stringify(entries), {
      status: 200,
      headers: { "Content-Type": "application/json", ...corsHeaders() },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: "leaderboard_unavailable" }), {
      status: 503,
      headers: { "Content-Type": "application/json", ...corsHeaders() },
    });
  }
}

async function handleLeaderboardPost(request, env) {
  let body;
  try {
    body = await request.json();
  } catch (e) {
    return new Response(JSON.stringify({ error: "invalid_json" }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...corsHeaders() },
    });
  }

  const name = typeof body?.name === "string" ? body.name.trim().slice(0, LEADERBOARD_NAME_MAX) : "";
  const score = Number(body?.score);
  if (!name || !Number.isFinite(score)) {
    return new Response(JSON.stringify({ error: "invalid_entry" }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...corsHeaders() },
    });
  }

  const headers = githubHeaders(env.GITHUB_TOKEN);

  let trimmed;
  try {
    // Retries on a 409 (another submission's PUT landed first and moved the
    // sha out from under us) by re-fetching the now-current sha/entries and
    // re-attempting, instead of failing the request and silently dropping
    // this score.
    let putRes;
    for (let attempt = 0; attempt < LEADERBOARD_MAX_ATTEMPTS; attempt++) {
      let entries = [];
      let sha;
      const getRes = await fetch(`${LEADERBOARD_CONTENTS_URL}?ref=${LEADERBOARD_BRANCH}`, { headers });
      if (getRes.ok) {
        const file = await getRes.json();
        sha = file.sha;
        entries = sanitizeEntries(JSON.parse(base64ToUtf8(file.content)));
      } else if (getRes.status !== 404) {
        throw new Error(`github get ${getRes.status}`);
      }

      entries.push({ name, score });
      entries.sort((a, b) => b.score - a.score);
      trimmed = entries.slice(0, LEADERBOARD_MAX_ENTRIES);

      putRes = await fetch(LEADERBOARD_CONTENTS_URL, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: `leaderboard: add ${name} (${score})`,
          content: utf8ToBase64(JSON.stringify(trimmed, null, 2)),
          branch: LEADERBOARD_BRANCH,
          ...(sha ? { sha } : {}),
        }),
      });
      if (putRes.ok) break;
      if (putRes.status !== 409 || attempt === LEADERBOARD_MAX_ATTEMPTS - 1) {
        throw new Error(`github put ${putRes.status}`);
      }
    }
  } catch (e) {
    return new Response(JSON.stringify({ error: "leaderboard_unavailable" }), {
      status: 503,
      headers: { "Content-Type": "application/json", ...corsHeaders() },
    });
  }

  return new Response(JSON.stringify(trimmed), {
    status: 200,
    headers: { "Content-Type": "application/json", ...corsHeaders() },
  });
}

// RSVP for the Carmen Focus launch page (lucastang.dev/carmen): one anonymous
// tap per browser, plus which platform the person wants first. Same storage
// pattern as analytics. Only counts and random browser ids are stored -- no
// emails or names -- because the data branch of this repo is public.
const RSVP_BRANCH = "rsvp-data";
const RSVP_PATH = "rsvp.json";
const RSVP_CONTENTS_URL = `https://api.github.com/repos/${REPO}/contents/${RSVP_PATH}`;
const RSVP_PLATFORMS = ["windows", "mac", "chrome", "firefox", "iphone"];
const RSVP_MAX_IDS = 20000;
const RSVP_MAX_ATTEMPTS = 3;

function emptyRsvp() {
  const platforms = {};
  for (const key of RSVP_PLATFORMS) platforms[key] = 0;
  return { total: 0, platforms, ids: [] };
}

function sanitizeRsvp(raw) {
  const clean = emptyRsvp();
  if (!raw || typeof raw !== "object") return clean;
  clean.ids = Array.isArray(raw.ids) ? raw.ids.filter((id) => typeof id === "string").slice(0, RSVP_MAX_IDS) : [];
  for (const key of RSVP_PLATFORMS) clean.platforms[key] = Math.max(0, Math.floor(Number(raw.platforms?.[key]) || 0));
  clean.total = clean.ids.length;
  return clean;
}

function publicRsvp(stats) {
  return { total: stats.total, platforms: stats.platforms };
}

async function handleRsvpGet(env) {
  try {
    const res = await fetch(`${RSVP_CONTENTS_URL}?ref=${RSVP_BRANCH}`, { headers: githubHeaders(env.GITHUB_TOKEN) });
    const stats = res.status === 404 ? emptyRsvp() : sanitizeRsvp(JSON.parse(base64ToUtf8((await res.json()).content)));
    if (!res.ok && res.status !== 404) throw new Error(`contents fetch ${res.status}`);
    return new Response(JSON.stringify(publicRsvp(stats)), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=20", ...corsHeaders() },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: "rsvp_unavailable" }), {
      status: 503,
      headers: { "Content-Type": "application/json", ...corsHeaders() },
    });
  }
}

const RSVP_PRICES = ["free", "under-3", "3-5", "5-8", "8-12", "12-plus"];
const RSVP_MODELS = ["subscription", "one-time", "either"];

function cleanRsvpEntry(body, wants) {
  const text = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
  const email = text(body?.contact?.email, 120);
  const phone = text(body?.contact?.phone, 30);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { error: "bad_email" };
  if (phone && (!/^[+()\d\s.-]{7,30}$/.test(phone) || phone.replace(/\D/g, "").length < 7)) return { error: "bad_phone" };
  const price = RSVP_PRICES.includes(body?.price) ? body.price : "";
  const model = RSVP_MODELS.includes(body?.payModel) ? body.payModel : "";
  const payPlatforms = Array.isArray(body?.payPlatforms) ? [...new Set(body.payPlatforms.filter((p) => RSVP_PLATFORMS.includes(p)))] : [];
  return { value: { email, phone, price, payModel: model, payPlatforms, wantPlatforms: [...new Set(wants)], struggle: text(body?.struggle, 400) } };
}

// Owner-only export of the private entries: Authorization: Bearer <ADMIN_TOKEN>.
async function handleRsvpExport(request, env, url) {
  const auth = request.headers.get("Authorization") || "";
  if (!env.ADMIN_TOKEN || auth !== `Bearer ${env.ADMIN_TOKEN}` || !env.RSVP_ENTRIES) {
    return new Response("Forbidden", { status: 403 });
  }
  const rows = [];
  let cursor;
  for (let page = 0; page < 20; page++) {
    const list = await env.RSVP_ENTRIES.list({ prefix: "e:", cursor, limit: 1000 });
    const values = await Promise.all(list.keys.map((k) => env.RSVP_ENTRIES.get(k.name, "json")));
    values.forEach((v) => v && rows.push(v));
    if (list.list_complete) break;
    cursor = list.cursor;
  }
  if (url.searchParams.get("format") === "csv") {
    const cols = ["updatedAt", "email", "unsubscribed", "emailedAt", "phone", "price", "payModel", "payPlatforms", "wantPlatforms", "struggle"];
    const esc = (v) => `"${String(Array.isArray(v) ? v.join("|") : v ?? "").replace(/"/g, '""')}"`;
    const csv = [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
    return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8" } });
  }
  return new Response(JSON.stringify(rows, null, 2), { headers: { "Content-Type": "application/json" } });
}

const SITE = "https://lucastang.dev";
const API = "https://lucastang-dev-api.lucastang.workers.dev";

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
      headers: { "List-Unsubscribe": `<${unsubscribeUrl}>` },
    }),
  });
  if (!res.ok) throw new Error(`resend ${res.status}`);
  await env.RSVP_ENTRIES.put(`e:${record.id}`, JSON.stringify({ ...record, emailedAt: new Date().toISOString() }));
}

async function handleRsvpUnsubscribe(env, url) {
  const id = url.searchParams.get("id") || "";
  if (env.RSVP_ENTRIES && /^[A-Za-z0-9-]{8,64}$/.test(id)) {
    const rec = await env.RSVP_ENTRIES.get(`e:${id}`, "json");
    if (rec) await env.RSVP_ENTRIES.put(`e:${id}`, JSON.stringify({ ...rec, unsubscribed: true }));
  }
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:Segoe UI,Arial,sans-serif;padding:48px 20px;text-align:center;color:#0d1424"><h1>You&rsquo;re unsubscribed.</h1><p>You won&rsquo;t get more Carmen emails. Your RSVP still counts.</p><p><a href="${SITE}/carmen/">Back to Carmen</a></p></body>`, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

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
  // Private details (contact, price, what they would pay on) go to KV, never to the public data branch.
  const entry = cleanRsvpEntry(body, wants);
  if (entry.error) {
    return new Response(JSON.stringify({ error: entry.error }), { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders() } });
  }
  let referral = null;
  if (env.RSVP_ENTRIES) {
    try {
      const previous = await env.RSVP_ENTRIES.get(`e:${id}`, "json");
      const code = previous?.code || (await newReferralCode(env));
      const ref = typeof body?.ref === "string" && /^[a-z0-9]{6}$/.test(body.ref) ? body.ref : "";
      const record = { id, ...entry.value, code, referredBy: previous ? previous.referredBy || "" : ref, referrals: previous?.referrals || [], emailedAt: previous?.emailedAt || "", unsubscribed: !!previous?.unsubscribed, updatedAt: new Date().toISOString() };
      await env.RSVP_ENTRIES.put(`e:${id}`, JSON.stringify(record));
      if (!previous?.code) await env.RSVP_ENTRIES.put(`c:${code}`, id);
      // Credit the referrer once, only for a brand-new RSVP and never for referring yourself.
      if (!previous && ref && ref !== code) await creditReferral(env, ref, id);
      referral = { code, referrals: record.referrals.length };
      // One thank-you email per person, sent after the response so the page never waits on it.
      if (record.email && !record.emailedAt && env.RESEND_API_KEY) {
        const send = sendThankYou(env, record).catch(() => {});
        if (ctx?.waitUntil) ctx.waitUntil(send); else await send;
      }
    } catch (e) {
      return new Response(JSON.stringify({ error: "rsvp_unavailable" }), { status: 503, headers: { "Content-Type": "application/json", ...corsHeaders() } });
    }
  }
  const headers = githubHeaders(env.GITHUB_TOKEN);
  let stats = emptyRsvp();
  try {
    for (let attempt = 0; attempt < RSVP_MAX_ATTEMPTS; attempt++) {
      let sha;
      const getRes = await fetch(`${RSVP_CONTENTS_URL}?ref=${RSVP_BRANCH}`, { headers });
      if (getRes.ok) {
        const file = await getRes.json();
        sha = file.sha;
        stats = sanitizeRsvp(JSON.parse(base64ToUtf8(file.content)));
      } else if (getRes.status !== 404) {
        throw new Error(`github get ${getRes.status}`);
      }
      if (stats.ids.includes(id)) break; // already counted: tapping again does not inflate it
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
          ...(sha ? { sha } : {}),
        }),
      });
      if (putRes.ok) break;
      if (putRes.status !== 409 || attempt === RSVP_MAX_ATTEMPTS - 1) throw new Error(`github put ${putRes.status}`);
    }
  } catch (e) {
    return new Response(JSON.stringify({ error: "rsvp_unavailable" }), { status: 503, headers: { "Content-Type": "application/json", ...corsHeaders() } });
  }
  return new Response(JSON.stringify({ ...publicRsvp(stats), ...(referral || {}) }), { status: 200, headers: { "Content-Type": "application/json", ...corsHeaders() } });
}

// Referral codes: each RSVP gets a short public code (c:<code> -> private id).
// The private id stays secret because it also unlocks the unsubscribe link.
const REFERRAL_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const REFERRAL_MAX = 1000;

async function newReferralCode(env) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    const code = Array.from(bytes, (b) => REFERRAL_ALPHABET[b % REFERRAL_ALPHABET.length]).join("");
    if (!(await env.RSVP_ENTRIES.get(`c:${code}`))) return code;
  }
  throw new Error("no free referral code");
}

async function creditReferral(env, code, newId) {
  const ownerId = await env.RSVP_ENTRIES.get(`c:${code}`);
  if (!ownerId || ownerId === newId) return;
  const owner = await env.RSVP_ENTRIES.get(`e:${ownerId}`, "json");
  if (!owner) return;
  const referrals = Array.isArray(owner.referrals) ? owner.referrals : [];
  if (referrals.includes(newId) || referrals.length >= REFERRAL_MAX) return;
  await env.RSVP_ENTRIES.put(`e:${ownerId}`, JSON.stringify({ ...owner, referrals: [...referrals, newId] }));
}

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

export default {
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
  },
};
