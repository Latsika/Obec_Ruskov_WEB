'use strict';
// Lokálny čas obce (Europe/Bratislava) – dátum 'YYYY-MM-DD' + minúty od polnoci.
const TZ = 'Europe/Bratislava';
const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
function nowLocal() { const [d, t] = fmt.format(new Date()).split(' '); const [h, m] = t.split(':').map(Number); return { date: d, min: h * 60 + m }; }
const addDays = (date, n) => { const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = (date) => { const w = new Date(date + 'T12:00:00Z').getUTCDay(); return w === 0 ? 7 : w; };
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const toMin = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s)); if (!m || +m[1] > 23 || +m[2] > 59) return null; return +m[1] * 60 + +m[2]; };
module.exports = { TZ, nowLocal, addDays, weekday, hhmm, toMin };
