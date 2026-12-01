// POST /api/invites  — invite-only events
//
//   { action: "apply",  slug, name, phone, email, instagram, why }   application form on the event page
//   { action: "check",  name, phone }                                galcode.in/invites
//   { action: "unlock", slug, token }                                event page link from the "You're in" email / page
//   { action: "decide", id, status, resend? }                        admin only (Authorization: Bearer <admin session token>)
//
// Approving (by Raksha, or automatically by the word rules) emails the girl her "You're in" invite.
import { sb, json, SUPABASE_URL } from "./_cf.mjs";
import { mailConfigured, sendMail, inviteEmail } from "./_mail.mjs";

const PUBLIC_KEY = "sb_publishable_3pvwaKstZSHy0fN8P6nR6A_7bP6mEY8";
const SITE_IN = "https://galcode.in";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const q = encodeURIComponent;

export const cleanPhone = (p) => {
  const d = String(p || "").replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
  return /^[6-9]\d{9}$/.test(d) ? "+91" + d : null;
};
const norm = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
const firstWord = (s) => norm(s).split(" ")[0] || "";

// A word or phrase counts when it appears at the start of a word, ignoring capitals and punctuation:
// "friend" catches "friends", "new to chennai" catches "New to Chennai!".
export function matchWords(text, words) {
  const t = " " + norm(text) + " ";
  const seen = new Set();
  return (words || []).filter((w) => {
    const n = norm(w);
    if (!n || seen.has(n)) return false;
    seen.add(n);
    return t.includes(" " + n);
  });
}

// "Hold for me" words always win. Otherwise approve-word matches are approved straight away (when auto-approve is on).
export function decide(rules, why) {
  const flags = matchWords(why, rules && rules.hold_words);
  if (flags.length) return { status: "pending", matched: [], flags };
  const matched = rules && rules.auto_approve !== false ? matchWords(why, rules.approve_words) : [];
  return matched.length ? { status: "approved", matched, flags: [] } : { status: "pending", matched: [], flags: [] };
}

const evTitle = (e) => [e.title, e.title_em].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
const dateLabel = (e) => e.date_label || (e.event_date ? new Date(e.event_date + "T00:00:00").toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "Asia/Kolkata" }) : "");
const inviteLink = (e, token) => SITE_IN + "/events/" + q(e.slug) + "?invite=" + q(token);

async function emailInvite(app, ev) {
  if (!mailConfigured()) return { ok: false, error: "Email isn't set up (GMAIL_USER / GMAIL_APP_PASSWORD)." };
  try {
    const m = inviteEmail({ name: app.name, event: { ...ev, date_label: dateLabel(ev) }, link: inviteLink(ev, app.token) });
    await sendMail({ to: app.email, ...m });
    await sb("invite_applications?id=eq." + q(app.id), { method: "PATCH", body: JSON.stringify({ emailed_at: new Date().toISOString() }) });
    return { ok: true };
  } catch (err) {
    console.log("invite email failed", String(err && err.message || err));
    return { ok: false, error: String(err && err.message || err).slice(0, 200) };
  }
}

async function getEvent(filter) {
  const r = await sb("events?" + filter + "&select=id,slug,title,title_em,status,invite_only,event_date,date_label,time_label,venue&limit=1");
  return r.ok && Array.isArray(r.body) ? r.body[0] || null : null;
}

async function apply(b) {
  const slug = String(b.slug || "").trim();
  const name = String(b.name || "").trim().replace(/\s+/g, " ").slice(0, 80);
  const phone = cleanPhone(b.phone);
  const email = String(b.email || "").trim().toLowerCase().slice(0, 120);
  const instagram = String(b.instagram || "").trim().replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/[/?#].*$/, "").replace(/^@?/, "@").slice(0, 40);
  const why = String(b.why || "").trim().slice(0, 1000);
  if (!slug) return json({ error: "Event missing." }, 400);
  if (name.length < 2) return json({ error: "Enter your name." }, 400);
  if (!phone) return json({ error: "Enter a valid 10-digit WhatsApp number." }, 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: "Enter a valid email." }, 400);
  if (why.length < 3) return json({ error: "Tell us a little about why you want to join." }, 400);

  const ev = await getEvent("slug=eq." + q(slug) + "&status=eq.live&invite_only=is.true");
  if (!ev) return json({ error: "Applications for this event are closed." }, 404);

  const had = await sb("invite_applications?event_id=eq." + q(ev.id) + "&phone=eq." + q(phone) + "&select=status");
  if (had.ok && Array.isArray(had.body) && had.body[0]) return json({ ok: true, status: had.body[0].status === "approved" ? "approved" : "received", again: true });

  // spam guard: at most 5 applications from one email in an hour
  const recent = await sb("invite_applications?email=eq." + q(email) + "&created_at=gt." + q(new Date(Date.now() - 3600e3).toISOString()) + "&select=id");
  if (recent.ok && Array.isArray(recent.body) && recent.body.length >= 5) return json({ error: "Too many applications. Try again in a bit." }, 429);

  const rr = await sb("invite_rules?id=eq.1&select=*");
  const rules = rr.ok && Array.isArray(rr.body) && rr.body[0] ? rr.body[0] : { auto_approve: false };
  const d = decide(rules, why);
  const now = new Date().toISOString();
  const ins = await sb("invite_applications", {
    method: "POST",
    body: JSON.stringify({ event_id: ev.id, name, phone, email, instagram: instagram === "@" ? "" : instagram, why, status: d.status, auto: d.status === "approved", matched: d.matched, flags: d.flags, decided_at: d.status === "approved" ? now : null }),
  });
  if (!ins.ok) {
    if (ins.status === 409) return json({ ok: true, status: "received", again: true });
    console.log("invite insert failed", ins.status, JSON.stringify(ins.body));
    return json({ error: "Couldn't send your application. Try again." }, 500);
  }
  const app = Array.isArray(ins.body) ? ins.body[0] : ins.body;
  if (d.status === "approved" && app) await emailInvite(app, ev);
  // Same answer either way, so nobody can tell which words get you in.
  return json({ ok: true, status: "received" });
}

async function check(b) {
  const phone = cleanPhone(b.phone);
  const name = String(b.name || "").trim();
  if (name.length < 2) return json({ error: "Enter your name." }, 400);
  if (!phone) return json({ error: "Enter a valid 10-digit WhatsApp number." }, 400);

  const r = await sb("invite_applications?phone=eq." + q(phone) + "&select=name,status,token,event_id,created_at&order=created_at.desc");
  const all = r.ok && Array.isArray(r.body) ? r.body : [];
  let state = "none", invites = [];
  if (all.length) {
    if (!all.some((a) => firstWord(a.name) === firstWord(name))) return json({ error: "That name doesn't match this number. Use the name you applied with." }, 400);
    const ids = [...new Set(all.map((a) => a.event_id))];
    const er = await sb("events?id=in.(" + ids.map(q).join(",") + ")&status=eq.live&select=id,slug,title,title_em,event_date,date_label,time_label,venue");
    const evs = er.ok && Array.isArray(er.body) ? er.body : [];
    const mine = all.map((a) => ({ a, e: evs.find((x) => x.id === a.event_id) })).filter((x) => x.e);
    invites = mine.filter((x) => x.a.status === "approved").map(({ a, e }) => ({
      slug: e.slug, title: e.title, title_em: e.title_em, event_date: e.event_date, date_label: dateLabel(e), time_label: e.time_label, venue: e.venue,
      link: "/events/" + q(e.slug) + "?invite=" + q(a.token),
    }));
    state = invites.length ? "in" : mine.some((x) => x.a.status === "pending") ? "review" : mine.some((x) => x.a.status === "declined") ? "declined" : "none";
  }
  const out = { ok: true, state, name: (all[0] && all[0].name) || name, invites };
  if (state === "none") {
    const o = await sb("events?status=eq.live&invite_only=is.true&select=slug&order=event_date");
    out.open = o.ok && Array.isArray(o.body) ? o.body.map((e) => e.slug) : [];
  }
  return json(out);
}

async function unlock(b) {
  const token = String(b.token || "").trim(), slug = String(b.slug || "").trim();
  if (!UUID.test(token) || !slug) return json({ ok: false });
  const r = await sb("invite_applications?token=eq." + q(token) + "&status=eq.approved&select=name,phone,email,event_id");
  const app = r.ok && Array.isArray(r.body) ? r.body[0] : null;
  if (!app) return json({ ok: false });
  const ev = await getEvent("id=eq." + q(app.event_id) + "&slug=eq." + q(slug));
  if (!ev) return json({ ok: false });
  return json({ ok: true, name: app.name, phone: app.phone.replace(/^\+91/, ""), email: app.email });
}

async function isAdmin(request) {
  const jwt = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!jwt) return false;
  const r = await fetch(SUPABASE_URL + "/rest/v1/rpc/is_admin", {
    method: "POST",
    headers: { apikey: PUBLIC_KEY, Authorization: "Bearer " + jwt, "Content-Type": "application/json" },
    body: "{}",
  }).catch(() => null);
  return !!(r && r.ok && (await r.json().catch(() => false)) === true);
}

async function decideByAdmin(request, b) {
  if (!(await isAdmin(request))) return json({ error: "Sign in to the admin again." }, 401);
  const id = String(b.id || "").trim(), status = String(b.status || "");
  if (!UUID.test(id) || !["approved", "declined", "pending"].includes(status)) return json({ error: "Bad request" }, 400);
  const g = await sb("invite_applications?id=eq." + q(id) + "&select=*");
  const app = g.ok && Array.isArray(g.body) ? g.body[0] : null;
  if (!app) return json({ error: "That application was deleted." }, 404);

  const changed = app.status !== status;
  let row = app;
  if (changed) {
    const up = await sb("invite_applications?id=eq." + q(id), { method: "PATCH", body: JSON.stringify({ status, auto: false, decided_at: status === "pending" ? null : new Date().toISOString() }) });
    if (!up.ok) return json({ error: "Couldn't save. Try again." }, 500);
    row = Array.isArray(up.body) && up.body[0] ? up.body[0] : { ...app, status };
  }
  let mail = null;
  if (status === "approved" && (changed || b.resend || !app.emailed_at)) {
    const ev = await getEvent("id=eq." + q(app.event_id));
    mail = ev ? await emailInvite(row, ev) : { ok: false, error: "The event was deleted." };
    if (mail.ok) row = { ...row, emailed_at: new Date().toISOString() };
  }
  return json({ ok: true, row, mail });
}

export async function POST(request) {
  if (!process.env.SUPABASE_SERVICE_KEY) return json({ error: "Invites aren't switched on yet." }, 503);
  let b;
  try { b = await request.json(); } catch { return json({ error: "Bad request" }, 400); }
  try {
    if (b.action === "apply") return await apply(b);
    if (b.action === "check") return await check(b);
    if (b.action === "unlock") return await unlock(b);
    if (b.action === "decide") return await decideByAdmin(request, b);
    return json({ error: "Bad request" }, 400);
  } catch (err) {
    console.log("invites error", String(err && err.stack || err));
    return json({ error: "Something went wrong. Try again." }, 500);
  }
}
