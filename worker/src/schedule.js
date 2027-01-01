// Lucas's schedule pages (/personalparentcarmen and /schedule) and what Carmen reads from them.
// Entries live in KV under "s:", one key each with the entry as metadata, so one list() reads them all
// and two people submitting at once cannot overwrite each other. Never in this public repo.
// Only hashes of the two codes are here; the codes themselves are long and random.
const FAMILY_SHA = "dc1495a2db67f18a4369b5def9e411579a4b18fa785bdd1500d1356b59a26593";
const OWNER_SHA = "c9fd6523416b5cb02215d0e5136d54b4ddf65d28dd5f10ae8ccbfe2a394fcb06";
const TYPES = ["breakfast", "lunch", "dinner", "appointment"];
const PER_HOUR = 20;
const MAX_WAITING = 60;
const PER_ADDRESS_A_DAY = 5;
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

// What each email says. Only the time goes in: text a stranger typed is never mailed to anyone.
const MAIL = {
  received: ["Got your request", "Your request is in.", "Lucas says yes or no, and you get another email then."],
  accepted: ["You're on: Lucas said yes", "Lucas said yes.", "See you then."],
  moved: ["Your time was moved", "Lucas moved your time.", "This is the new time."],
  declined: ["That time didn't work", "Lucas can't do that one.", "You can ask for another time on the site."],
  cancelled: ["Your time was cancelled", "Lucas had to cancel.", "You can ask for another time on the site."],
};

function said(entry) {
  const at = new Date(entry.date + "T" + entry.start + ":00Z");
  const day = at.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
  return { day, time, length: entry.minutes + " minutes" };
}

async function mail(env, entry, kind) {
  if (!env.RESEND_API_KEY || !entry.email) return false;
  const [subject, headline, after] = MAIL[kind];
  const { day, time, length } = said(entry);
  const html = `<!doctype html><html><body style="margin:0;background:#000000;padding:28px 12px;font-family:Inter,Segoe UI,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;margin:0 auto;background:#0a0a0a;border:1px solid #222222;border-radius:16px">
<tr><td style="padding:28px 28px 0;color:#f97316;font-size:14px;font-weight:700">lucastang.dev</td></tr>
<tr><td style="padding:10px 28px 0;color:#ffffff;font-size:26px;font-weight:700;line-height:1.2">${headline}</td></tr>
<tr><td style="padding:20px 28px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#000000;border-left:4px solid #f97316;border-radius:10px">
<tr><td style="padding:14px 18px;color:#ffffff;font-size:17px;font-weight:600;line-height:1.5">${day}<br>${time} Pacific, ${length}</td></tr></table></td></tr>
<tr><td style="padding:18px 28px 0;color:#cccccc;font-size:15px;line-height:1.55">${after}</td></tr>
<tr><td style="padding:22px 28px 28px"><a href="https://lucastang.dev/schedule/" style="display:inline-block;background:#f97316;color:#000000;font-weight:700;font-size:15px;text-decoration:none;padding:12px 22px;border-radius:10px">Open the schedule</a></td></tr>
<tr><td style="padding:0 28px 24px;color:#888888;font-size:13px">This address does not take replies. If you did not ask for a time, ignore this.</td></tr>
</table></body></html>`;
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: env.SCHEDULE_FROM || "Lucas Tang <schedule@lucastang.dev>",
        to: [entry.email],
        subject,
        html,
        text: `${headline}\n\n${day}\n${time} Pacific, ${length}\n\n${after}\nhttps://lucastang.dev/schedule/`,
      }),
    });
    if (!res.ok) console.error("schedule email failed", res.status, await res.text());
    return res.ok;
  } catch (error) {
    console.error("schedule email failed", error);
    return false;
  }
}

// Nobody can be flooded by someone else typing their address in.
async function addressFull(env, email) {
  const key = "sem:" + (await sha(email.toLowerCase())).slice(0, 24) + ":" + Math.floor(Date.now() / 86400000);
  const used = Number(await env.RSVP_ENTRIES.get(key)) || 0;
  if (used >= PER_ADDRESS_A_DAY) return true;
  await env.RSVP_ENTRIES.put(key, String(used + 1), { expirationTtl: 86400 });
  return false;
}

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
const save = async (env, entry) => {
  await env.RSVP_ENTRIES.put("s:" + entry.id, "1", {
    metadata: entry,
    expiration: Math.floor(Math.max(Date.now(), Date.parse(entry.date + "T12:00:00Z")) / 1000) + 7 * 86400,
  });
  // Carmen asks for this every few seconds: a read costs far less than a listing.
  await env.RSVP_ENTRIES.put("sver", String(Date.now()));
};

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
    return reply(request, {
      entries: (await entries(env)).filter((e) => e.from === "family" && e.status !== "declined"),
      plan: (await env.RSVP_ENTRIES.get("splan", "json")) || {},
      meals: (await env.RSVP_ENTRIES.get("smeals", "json")) || {},
    });
  }
  if (route === "GET changed") {
    if (!owner) return reply(request, { error: "forbidden" }, 403);
    return reply(request, { v: (await env.RSVP_ENTRIES.get("sver", { cacheTtl: 30 })) || "" });
  }
  if (route === "GET inbox") {
    if (!owner) return reply(request, { error: "forbidden" }, 403);
    return reply(request, { entries: await entries(env), meals: (await env.RSVP_ENTRIES.get("smeals", "json")) || {} });
  }

  // His real day plan, sent by Carmen. Only the family link reads it back.
  if (route === "POST plan") {
    if (!owner) return reply(request, { error: "forbidden" }, 403);
    const raw = await request.text();
    let days = null;
    try { days = JSON.parse(raw).days; } catch { /* answered below */ }
    if (raw.length > 100000 || !days || typeof days !== "object") return reply(request, { error: "bad request" }, 400);
    await env.RSVP_ENTRIES.put("splan", JSON.stringify(days), { expirationTtl: 21 * 86400 });
    return reply(request, { ok: true });
  }

  // Where lunch and dinner are, day by day, as his parents pick them.
  if (route === "POST meals") {
    if (!family) return reply(request, { error: "wrong link" }, 403);
    let days = null;
    try { days = JSON.parse((await request.text()).slice(0, 6000)).days; } catch { /* answered below */ }
    if (!days || typeof days !== "object") return reply(request, { error: "bad request" }, 400);
    const meals = (await env.RSVP_ENTRIES.get("smeals", "json")) || {};
    const oldest = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
    for (const [date, picked] of Object.entries(days).slice(0, 14)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const lunch = text(picked && picked.lunch, 60);
      const dinner = text(picked && picked.dinner, 60);
      if (!lunch || !dinner) return reply(request, { error: "Pick a place for lunch and dinner on each day." }, 400);
      meals[date] = { lunch, dinner };
    }
    for (const date of Object.keys(meals)) if (date < oldest) delete meals[date];
    await env.RSVP_ENTRIES.put("smeals", JSON.stringify(meals), { expirationTtl: 30 * 86400 });
    await env.RSVP_ENTRIES.put("sver", String(Date.now()));
    return reply(request, { meals });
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
    const accept = body.accept === true;
    let moved = null;
    if (accept && body.date) {
      moved = when(body);
      if (!moved) return reply(request, { error: "Pick a day within a year, a time and a length." }, 400);
    }
    const answered = { ...entry, ...moved, status: accept ? "accepted" : "declined" };
    await save(env, answered);
    const changed = moved && ["date", "start", "minutes"].some((k) => moved[k] !== entry[k]);
    const kind = accept ? (changed ? "moved" : "accepted") : entry.status === "accepted" ? "cancelled" : "declined";
    const emailed = await mail(env, answered, kind);
    return reply(request, { entry: answered, emailed });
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
    if (!EMAIL.test(email)) return reply(request, { error: "An email that works is required." }, 400);
    Object.assign(entry, { from: "public", status: "pending", name, what, email });
  }
  if (entry.email && (await addressFull(env, entry.email))) {
    return reply(request, { error: "That email has asked enough for today." }, 429);
  }
  await save(env, entry);
  const emailed = await mail(env, entry, "received");
  const { email: _private, ...shown } = entry;
  return reply(request, { entry: shown, emailed });
}

function span(e) {
  const from = Date.parse(e.date + "T" + e.start + ":00Z") / 60000;
  return [from, from + e.minutes];
}
