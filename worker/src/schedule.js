// Lucas's schedule pages (/personalparentcarmen and /schedule) and what Carmen reads from them.
// Entries live in KV under "s:", one key each with the entry as metadata, so one list() reads them all
// and two people submitting at once cannot overwrite each other. Never in this public repo.
// Only hashes of the two codes are here; the codes themselves are long and random.
const FAMILY_SHA = "dc1495a2db67f18a4369b5def9e411579a4b18fa785bdd1500d1356b59a26593";
const OWNER_SHA = "c9fd6523416b5cb02215d0e5136d54b4ddf65d28dd5f10ae8ccbfe2a394fcb06";
const TYPES = ["breakfast", "lunch", "dinner", "appointment"];
const PER_HOUR = 20;
const MAX_WAITING = 60;

async function sha(text) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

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
      Vary: "Origin",
    },
  });
}

const text = (value, max) =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : "";

function when(body) {
  const { date, start } = body;
  const minutes = Number(body.minutes);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "") || !/^([01]\d|2[0-3]):[0-5]\d$/.test(start || "")) return null;
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 480) return null;
  const day = Date.parse(date + "T12:00:00Z");
  const ahead = (day - Date.now()) / 86400000;
  if (!(ahead > -2 && ahead < 367)) return null;
  return { date, start, minutes };
}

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

// Kept until a week after its day.
const save = (env, entry) =>
  env.RSVP_ENTRIES.put("s:" + entry.id, "1", {
    metadata: entry,
    expiration: Math.floor(Math.max(Date.now(), Date.parse(entry.date + "T12:00:00Z")) / 1000) + 7 * 86400,
  });

async function tooMany(request, env) {
  const key = "srl:" + (await sha(request.headers.get("CF-Connecting-IP") || "local")).slice(0, 16) +
    ":" + Math.floor(Date.now() / 3600000);
  const used = Number(await env.RSVP_ENTRIES.get(key)) || 0;
  if (used >= PER_HOUR) return true;
  await env.RSVP_ENTRIES.put(key, String(used + 1), { expirationTtl: 3600 });
  return false;
}

export async function handleSchedule(request, env, url) {
  if (request.method === "OPTIONS") return reply(request, null, 204);
  if (!env.RSVP_ENTRIES) return reply(request, { error: "storage is not set up" }, 503);
  const route = request.method + " " + url.pathname.slice("/api/schedule/".length);
  const code = await sha(request.headers.get("X-Code") || "");
  const family = code === FAMILY_SHA;
  const owner = code === OWNER_SHA;

  if (route === "GET busy") {
    // Strangers see only that a time is taken, never who or why.
    const busy = (await entries(env))
      .filter((e) => e.from === "public" && e.status === "accepted")
      .map(({ date, start, minutes }) => ({ date, start, minutes }));
    return reply(request, { busy });
  }
  if (route === "GET family") {
    if (!family) return reply(request, { error: "wrong link" }, 403);
    return reply(request, { entries: (await entries(env)).filter((e) => e.from === "family" && e.status !== "declined") });
  }
  if (route === "GET inbox") {
    if (!owner) return reply(request, { error: "forbidden" }, 403);
    return reply(request, { entries: await entries(env) });
  }

  let body;
  try {
    const raw = await request.text();
    if (raw.length > 2000) throw new Error("too big");
    body = JSON.parse(raw);
    if (!body || typeof body !== "object") throw new Error("not an object");
  } catch {
    return reply(request, { error: "bad request" }, 400);
  }

  if (route === "POST answer") {
    if (!owner) return reply(request, { error: "forbidden" }, 403);
    const entry = (await env.RSVP_ENTRIES.getWithMetadata("s:" + String(body.id))).metadata;
    if (!entry) return reply(request, { error: "not found" }, 404);
    const answered = { ...entry, status: body.accept === true ? "accepted" : "declined" };
    await save(env, answered);
    return reply(request, { entry: answered });
  }

  if (route !== "POST family" && route !== "POST book") return reply(request, { error: "not found" }, 404);
  if (route === "POST family" && !family) return reply(request, { error: "wrong link" }, 403);
  const time = when(body);
  if (!time) return reply(request, { error: "Pick a day within a year, a time and a length." }, 400);
  if (await tooMany(request, env)) return reply(request, { error: "Too many at once. Try again in an hour." }, 429);
  const entry = { id: crypto.randomUUID(), ...time };
  if (route === "POST family") {
    if (!TYPES.includes(body.type)) return reply(request, { error: "Pick what it is." }, 400);
    const why = text(body.why, 200);
    if (why.length < 8) return reply(request, { error: "Say why, in a sentence." }, 400);
    Object.assign(entry, { from: "family", status: "pending", type: body.type, what: why });
  } else {
    const name = text(body.name, 40);
    const what = text(body.what, 200);
    if (!name || (what.length < 8 && !/\bvc\b/i.test(what))) {
      return reply(request, { error: "Say who you are and why, in a sentence." }, 400);
    }
    const all = await entries(env);
    if (all.filter((e) => e.from === "public" && e.status === "pending").length >= MAX_WAITING) {
      return reply(request, { error: "Too many requests are waiting. Try later." }, 429);
    }
    const [from, to] = span(entry);
    if (all.some((e) => e.from === "public" && e.status === "accepted" && span(e)[0] < to && from < span(e)[1])) {
      return reply(request, { error: "That time is already booked." }, 409);
    }
    const email = text(body.email, 120);
    if (email && !/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(email)) {
      return reply(request, { error: "That email does not look right." }, 400);
    }
    Object.assign(entry, { from: "public", status: "pending", name, what, email });
  }
  await save(env, entry);
  const { email: _private, ...shown } = entry;
  return reply(request, { entry: shown });
}

function span(e) {
  const from = Date.parse(e.date + "T" + e.start + ":00Z") / 60000;
  return [from, from + e.minutes];
}
