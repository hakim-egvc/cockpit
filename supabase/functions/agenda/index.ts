// Agenda du cockpit au format iCalendar, pour que Waze sache quand partir.
// Chaque mission devient un rendez-vous qui commence 15 minutes avant l'heure de début (l'arrivée visée),
// avec l'adresse complète en lieu. Accès par jeton secret dans l'URL : /agenda?t=JETON
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const AVANCE_MIN = 15;          // arriver 15 min avant
const HEURE_PAR_DEFAUT = "08:00"; // mission sans horaire

const pad = (n: number) => String(n).padStart(2, "0");
const addDays = (d: string, n: number) => { const x = new Date(d + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const isTime = (v: unknown) => typeof v === "string" && /^\d{2}:\d{2}$/.test(v);
const minus = (t: string, min: number) => { const [h, m] = t.split(":").map(Number); let v = h * 60 + m - min; if (v < 0) v = 0; if (v > 1439) v = 1439; return `${pad(Math.floor(v / 60))}:${pad(v % 60)}`; };
const stamp = (d: string, t: string) => d.replaceAll("-", "") + "T" + t.replace(":", "") + "00";
const esc = (s: string) => String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const fold = (line: string) => { const out: string[] = []; let s = line; while (new TextEncoder().encode(s).length > 73) { let i = 73; while (new TextEncoder().encode(s.slice(0, i)).length > 73) i--; out.push(s.slice(0, i)); s = " " + s.slice(i); } out.push(s); return out.join("\r\n"); };

const VTZ = ["BEGIN:VTIMEZONE", "TZID:Europe/Paris",
  "BEGIN:DAYLIGHT", "TZOFFSETFROM:+0100", "TZOFFSETTO:+0200", "TZNAME:CEST", "DTSTART:19700329T020000", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU", "END:DAYLIGHT",
  "BEGIN:STANDARD", "TZOFFSETFROM:+0200", "TZOFFSETTO:+0100", "TZNAME:CET", "DTSTART:19701025T030000", "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU", "END:STANDARD",
  "END:VTIMEZONE"];

Deno.serve(async (req) => {
  const token = new URL(req.url).searchParams.get("t") || "";
  if (token.length < 32) return new Response("Introuvable", { status: 404 });
  const db = createClient("https://hkahfbqhojydxdfdrfqt.supabase.co", "sb_publishable_1GZCy0e_2AlEIgGVy3k12Q_C9kkmgT0", { auth: { persistSession: false } });
  const { data: rows, error } = await db.rpc("agenda_rows", { feed_token: token });
  if (error || !rows || !rows.length) return new Response("Introuvable", { status: 404 });
  const cfg = rows?.find((r) => r.path === "cockpit/config")?.data || {};
  const clients = cfg.clients || {};
  const from = addDays(new Date().toISOString().slice(0, 10), -30);
  const now = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";

  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Cockpit//Missions//FR", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "X-WR-CALNAME:Cockpit", "X-WR-TIMEZONE:Europe/Paris", "REFRESH-INTERVAL;VALUE=DURATION:PT15M", "X-PUBLISHED-TTL:PT15M", ...VTZ];

  for (const r of rows || []) {
    if (!r.path.startsWith("missions/")) continue;
    const m = r.data || {};
    if (m.noDay || typeof m.date !== "string" || m.date < from) continue;
    const id = r.path.slice(9);
    const days = Math.max(1, Math.ceil(Number(m.days) || 1));
    const who = (clients[m.clientId] || {}).name || "Mission";
    const title = [who, m.spot].filter(Boolean).join(" · ");
    const start = isTime(m.start) ? m.start : HEURE_PAR_DEFAUT;
    const arrive = minus(start, AVANCE_MIN);
    const end = isTime(m.end) && m.end > start ? m.end : minus(start, -60 * 8);
    const desc = [isTime(m.start) ? `Début ${m.start.replace(":", " h ")}, arrivée visée ${arrive.replace(":", " h ")}` : "Horaires à préciser", m.contact ? `Contact : ${m.contact}${m.phone ? " " + m.phone : ""}` : "", m.desc || ""].filter(Boolean).join("\n");
    for (let i = 0; i < Math.min(days, 31); i++) {
      const d = addDays(m.date, i);
      lines.push("BEGIN:VEVENT", `UID:${id}-${i}@cockpit`, `DTSTAMP:${now}`,
        ...(isTime(m.start) ? [`DTSTART;TZID=Europe/Paris:${stamp(d, arrive)}`, `DTEND;TZID=Europe/Paris:${stamp(d, end)}`] : [`DTSTART;VALUE=DATE:${d.replaceAll("-", "")}`, `DTEND;VALUE=DATE:${addDays(d, 1).replaceAll("-", "")}`]),
        fold(`SUMMARY:${esc(title + (days > 1 ? ` (${i + 1}/${days})` : ""))}`));
      if (m.place) lines.push(fold(`LOCATION:${esc(m.place)}`));
      if (m.geo && Number.isFinite(m.geo.lat) && Number.isFinite(m.geo.lon)) lines.push(`GEO:${m.geo.lat};${m.geo.lon}`);
      lines.push(fold(`DESCRIPTION:${esc(desc)}`), "END:VEVENT");
    }
  }
  lines.push("END:VCALENDAR");
  return new Response(lines.join("\r\n") + "\r\n", {
    headers: { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "no-cache", "Content-Disposition": 'inline; filename="cockpit.ics"' },
  });
});
