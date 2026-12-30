// Gateway checks with a fake bucket and fake chat link (no network). usage: node test/gateway.mjs
import worker from "../src/index.js";
let pass = 0, bad = 0; const ok = (c, m) => { if (c) pass++; else { bad++; console.log("FAIL:", m); } };
const files = { "_offline/small.html": 50 * 1048576, "_offline/big.html": 400 * 1048576, "_offline/version.json": 100, "demo/index.html": 1000 };
const bucket = {
  head: async (k) => (files[k] ? { size: files[k] } : null),
  get: async (k) => (files[k] ? { body: "x", size: files[k], httpEtag: '"e"', writeHttpMetadata() {} } : null),
  list: async () => ({ objects: [{ key: "demo/index.html", size: 1000 }], truncated: false }),
};
const used = {};
const CHAT = {
  whoami: async (t) => ({ u1: { ok: true, uid: 1, name: "free", role: "user" }, b1: { ok: true, uid: 2, name: "bar", role: "barley" } }[t] || { ok: false }),
  quota: async (uid, bytes) => { if (uid === 2) return { ok: true }; const mb = bytes / 1048576; if (mb > 300) return { ok: false, reason: "file", limitMB: 300 }; used[uid] = (used[uid] || 0) + mb; return used[uid] > 1024 ? { ok: false, reason: "day", limitMB: 1024, usedMB: used[uid] } : { ok: true }; },
};
const env = { PASSKEY: "pk", TOKEN_SECRET: "sec", GAMES_BUCKET: bucket, CHAT };
const call = (path, init) => worker.fetch(new Request("https://g.test" + path, init), env, {});
const auth = async (b) => (await call("/_auth", { method: "POST", body: JSON.stringify(b) }));
let r = await auth({ passkey: "pk" }); const G = await r.json(); ok(r.status === 200 && G.role === "guest", "passkey guest");
r = await auth({ passkey: "no" }); ok(r.status === 401, "bad passkey");
r = await auth({ session: "u1" }); const F = await r.json(); ok(r.status === 200 && F.role === "user" && F.name === "free", "account session -> token");
r = await auth({ session: "b1" }); const B = await r.json(); ok(B.role === "barley", "barley session -> token");
r = await auth({ session: "nope" }); ok(r.status === 401, "bad session rejected");
const get = (t, p) => call(`${p}?token=${encodeURIComponent(t)}`);
ok((await call("/_offline/small.html")).status === 401, "no token = 401");
ok((await get(F.token + "x", "/_offline/small.html")).status === 401, "tampered token = 401");
const forged = F.token.replace(".user.", ".barley."); ok((await get(forged, "/_offline/big.html")).status === 401, "role can't be forged");
ok((await get(F.token, "/_offline/small.html")).status === 200, "free user: small file ok");
r = await get(F.token, "/_offline/big.html"); let j = await r.json(); ok(r.status === 403 && j.error === "limit" && /Barley/.test(j.message) && j.sizeMB === 400, "free user: big file blocked with a clear message");
ok((await get(B.token, "/_offline/big.html")).status === 200, "barley: big file ok");
ok((await get(G.token, "/_offline/big.html")).status === 403, "passkey guest: big file blocked");
ok((await get(G.token, "/_offline/small.html")).status === 200, "passkey guest: small ok");
ok((await call("/_offline/version.json")).status === 200, "version.json public");
ok((await call("/_offline/big.html?token=" + encodeURIComponent(F.token), { headers: { range: "bytes=" + (400 * 1048576 - 1000) + "-" } })).status === 200, "a resume only counts the bytes still to come");
r = await call("/_offline/big.html?token=" + encodeURIComponent(F.token), { headers: { range: "bytes=1-" } }); ok(r.status === 403, "range start of 1 byte does not skip the limit");
for (let i = 0; i < 25; i++) await get(F.token, "/_offline/small.html");
r = await get(F.token, "/_offline/small.html"); j = await r.json(); ok(r.status === 403 && j.reason === "day", "daily limit kicks in");
ok((await get(B.token, "/_offline/small.html")).status === 200, "barley unaffected by daily limit");
r = await get(F.token, "/_list/demo"); ok(r.status === 403 || r.status === 200, "list endpoint answers");
const noChat = { ...env, CHAT: undefined }; r = await worker.fetch(new Request("https://g.test/_offline/big.html?token=" + encodeURIComponent(G.token)), noChat, {}); ok(r.status === 200, "if chat link is missing, downloads aren't blocked");
console.log(`${pass} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
