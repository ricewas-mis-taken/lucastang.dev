// Fronts the riceology-games R2 bucket at games.lucastang.dev. Only two
// things are gated: /_auth issues a signed token given the right passkey,
// and each game's top-level entry document (index.html / game.html) plus
// /thumbnails/* require a valid ?token=. Everything else (a game's own
// scripts/images/audio/json, fetched by the game's own code once its entry
// document has already loaded) is served unauthenticated exactly as
// before — see wrangler.toml for why.

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/_auth") {
      return handleAuth(request, env);
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405 });
    }

    // Lists every file of one game (plus the shared helper files) so the launcher can keep it on the device. Needs the unlock token.
    if (url.pathname.startsWith("/_list/")) {
      const token = url.searchParams.get("token");
      const who = token && (await verifyToken(token, env.TOKEN_SECRET));
      if (!who) return new Response("Unauthorized", { status: 401 });
      return listGame(url.pathname.slice("/_list/".length), env, who, request);
    }

    if (requiresToken(url.pathname)) {
      const token = url.searchParams.get("token");
      const who = token && (await verifyToken(token, env.TOKEN_SECRET));
      if (!who) {
        return new Response("Unauthorized", { status: 401 });
      }
      // Big downloads (the one-file offline copies) count against the account's limit. Barley members and admins have none.
      if (url.pathname.startsWith("/_offline/") && request.method === "GET") {
        const head = await env.GAMES_BUCKET.head(url.pathname.replace(/^\/+/, ""));
        const start = Number(((request.headers.get("range") || "").match(/^bytes=(\d+)-/) || [])[1] || 0);   // a resume only costs the bytes still to come
        if (head) { const denied = await overLimit(env, who, Math.max(1, head.size - start), request); if (denied) return denied; }
      }
    }

    return serveFromR2(url.pathname, env, request.method === "HEAD");
  },
};

// Asks the chat worker (private service binding) whether this account may download this many bytes right now.
async function overLimit(env, who, bytes, request) {
  if (!env.CHAT) return null;   // the live role is checked by the chat worker, not taken from the (up to 12 h old) token
  let q; try { q = await env.CHAT.quota(who.uid || 0, bytes); } catch { return null; }          // if the check itself is down, don't block people
  if (q && q.ok) return null;
  const mb = Math.round(bytes / 1048576);
  const msg = q && q.reason === "day"
    ? `You have used your ${q.limitMB} MB of downloads for today (this one is ${mb} MB). It resets tomorrow, or Barley members have no limit.`
    : `This download is ${mb} MB. ${who.uid ? "Free accounts" : "Passkey access"} can download up to ${(q && q.limitMB) || 300} MB at a time. Barley members have no limit.`;
  return jsonResponse({ error: "limit", reason: q && q.reason, limitMB: q && q.limitMB, sizeMB: mb, message: msg }, 403, request);
}

async function listGame(slug, env, who, request) {
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(slug)) return new Response("Bad game name", { status: 400 });
  const files = []; let bytes = 0;
  for (const prefix of [slug + "/", "_shared/"]) {
    let cursor;
    do {
      const page = await env.GAMES_BUCKET.list({ prefix, cursor, limit: 1000 });
      for (const o of page.objects) { files.push({ p: "/" + o.key, s: o.size }); bytes += o.size; }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  const denied = who && (await overLimit(env, who, bytes, request));
  if (denied) return denied;
  return new Response(JSON.stringify({ files, bytes }), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

function requiresToken(pathname) {
  if (pathname.startsWith("/thumbnails/")) return true;
  if (pathname === "/_meta/launcher.html") return true;          // newest launcher download: only for people who unlocked
  if (pathname === "/_offline/version.json") return false;       // public: offline copies check it to learn if a newer version exists
  if (pathname.startsWith("/_offline/")) return true;            // one-file offline copies of each game (for the game picker's download)
  return /^\/[^/]+\/(index\.html|game\.html)$/.test(pathname);
}

async function serveFromR2(pathname, env, headOnly) {
  const key = pathname.replace(/^\/+/, "");
  if (!key) return new Response("Not found", { status: 404 });

  const object = await env.GAMES_BUCKET.get(key);
  if (!object) return new Response("Not found", { status: 404 });

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("cache-control", key.startsWith("_offline/") ? "no-cache" : "public, max-age=3600");   // offline copies revalidate, so updates reach people
  if (key === "_meta/launcher.html") {                              // served as a file download, never cached, so everyone gets the newest copy
    headers.set("content-type", "text/html; charset=utf-8");
    headers.set("content-disposition", 'attachment; filename="launcher.html"');
    headers.set("cache-control", "no-store");
  }
  // The R2 bucket's own CORS policy (allowed_origins: *) only applies when
  // R2 serves HTTP directly — once a Worker fetches via binding and
  // re-serves, that policy is bypassed entirely, so it has to be replicated
  // here. Needed for games whose engine loads assets (ROMs, etc.)
  // cross-origin from a separate host, e.g. tetris's webretro core fetching
  // tetris.nes from a binbashbanana.github.io-hosted iframe.
  headers.set("Access-Control-Allow-Origin", "*");

  if (headOnly) {
    return new Response(null, { headers });
  }
  return new Response(object.body, { headers });
}

function corsHeaders(request) {
  const origin = request.headers.get("Origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}

async function handleAuth(request, env) {
  if (request.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders(request) });
  }
  if (request.method !== "POST") {
    return jsonResponse({ error: "method not allowed" }, 405, request);
  }

  let body;
  try {
    body = await request.json();
  } catch (e) {
    return jsonResponse({ error: "bad request" }, 400, request);
  }

  const expiresAt = Date.now() + TOKEN_TTL_MS;
  const latestVersion = await getLatestLauncherVersion(env);
  if (typeof body?.session === "string" && body.session) {               // signed in with a username and password (the chat account)
    let who = { ok: false };
    try { who = env.CHAT ? await env.CHAT.whoami(body.session) : who; } catch {}
    if (!who.ok) return jsonResponse({ error: "invalid session" }, 401, request);
    const token = await makeToken(expiresAt, env.TOKEN_SECRET, who.uid, who.role);
    return jsonResponse({ token, expiresAt, latestVersion, name: who.name, role: who.role }, 200, request);
  }
  const passkey = typeof body?.passkey === "string" ? body.passkey : "";
  if (!(await timingSafeStringEqual(passkey, env.PASSKEY || ""))) {
    return jsonResponse({ error: "invalid passkey" }, 401, request);
  }
  const token = await makeToken(expiresAt, env.TOKEN_SECRET);
  return jsonResponse({ token, expiresAt, latestVersion, role: "guest" }, 200, request);
}

// Whenever a new launcher.html goes out, see the big comment block at the
// top of that file's <script> section ("RELEASING A NEW COPY OF THIS
// FILE") for the exact steps — bump LAUNCHER_VERSION there, then update
// _meta/launcher-version.txt here via:
//   wrangler r2 object put riceology-games/_meta/launcher-version.txt --file=... --remote
// No worker redeploy needed for that. Older distributed copies of
// launcher.html keep working either way — the passkey/token check below
// doesn't care what version sent it; this is purely for the "update
// available" banner an old copy shows itself.
async function getLatestLauncherVersion(env) {
  try {
    const obj = await env.GAMES_BUCKET.get("_meta/launcher-version.txt");
    if (!obj) return null;
    return (await obj.text()).trim();
  } catch (e) {
    return null;
  }
}

function jsonResponse(obj, status, request) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders(request) },
  });
}

// Token format: "<expiryMs>.<userId>.<role>.<base64url hmac-sha256("<expiryMs>.<userId>.<role>", secret)>".
// Older tokens ("<expiryMs>.<sig>", from the shared passkey) still verify and count as a guest (userId 0).

async function makeToken(expiresAt, secret, uid = 0, role = "guest") {
  const body = `${expiresAt}.${uid}.${role}`;
  return `${body}.${await hmac(body, secret)}`;
}

async function verifyToken(token, secret) {
  const parts = token.split(".");
  if (parts.length === 2) {
    const [expiresAtStr, sig] = parts;
    const expiresAt = Number(expiresAtStr);
    if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return false;
    return timingSafeEqual(sig, await hmac(expiresAtStr, secret)) ? { uid: 0, role: "guest" } : false;
  }
  if (parts.length !== 4) return false;
  const [expiresAtStr, uid, role, sig] = parts;
  const expiresAt = Number(expiresAtStr);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return false;
  return timingSafeEqual(sig, await hmac(`${expiresAtStr}.${uid}.${role}`, secret)) ? { uid: Number(uid) || 0, role } : false;
}

async function hmac(message, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret || ""),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return base64url(new Uint8Array(sigBuf));
}

function base64url(bytes) {
  let s = btoa(String.fromCharCode(...bytes));
  return s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function timingSafeStringEqual(a, b) {
  // Hash both first so comparison length itself doesn't leak the real
  // passkey's length, then constant-time compare the fixed-length digests.
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const va = new Uint8Array(ha), vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}
