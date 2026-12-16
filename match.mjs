// Airplot model check, part 2: put the model, the METAR and the official TAF for the same airport and hour side by side. Runs after save.mjs.
//   data/match/latest.csv                     the last 24 hours, easy to open in a spreadsheet: for every airport and hour, what the chart was
//                                             showing at that time (the newest run people could already see)
//   data/match/2026/12/2026-12-16.csv.gz      one UTC day, every run that forecast it: for the scores. Made once, when the day is complete.
// It only reads what save.mjs has saved, so it can be run again at any time:  node match.mjs all   makes every day again (after a rule changes).
import { readFile, readdir, writeFile, mkdir, rename, access } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { dirname } from 'node:path';
import { catOf } from './chart.mjs';
import { readTaf, forecastAt, parseMetar, metarCeilFt, categoryOf } from './read.mjs';

const H = 3600e3, DAY = 24 * H, NOW = process.env.NOW ? Date.parse(process.env.NOW) : Date.now(), ALL = process.argv[2] === 'all';
const RANK = { VFR: 0, MVFR: 1, IFR: 2, LIFR: 3 };
const HEAD = ['airport','time','model','run','hours_after_run','hours_ahead','model_cat','metar_cat','match','model_ceil_ft','metar_ceil_ft','model_vis_sm','metar_vis_sm','model_wind','metar_wind','metar_time','taf_cat','taf_worst','taf_issued','no_change_cat','metar'];
// hours_ahead: counted from when the run was on the site (its "made" time). Below 0 = that hour had already passed when people could see it: leave it out of scores.
// match: yes / too low (the model was worse than it really was) / too high (the weather was worse than the model said).
// taf_cat / taf_worst: the newest TAF issued before the run was on the site: its main forecast, and its worst case (TEMPO, PROB, BECMG).
// no_change_cat: the METAR's category when the run came on the site, as if nothing would change.
const iso = (t) => new Date(t).toISOString().slice(0, 16) + 'Z', dayOf = (t) => new Date(t).toISOString().slice(0, 10);
async function put(path, data) { await mkdir(dirname(path), { recursive: true }); await writeFile(path + '.tmp', data); await rename(path + '.tmp', path); }
const there = (p) => access(p).then(() => true, () => false);
async function files(dir, end) { try { return (await readdir(dir, { recursive: true })).filter(f => f.endsWith(end)).map(f => dir + '/' + f.replaceAll('\\', '/')).sort(); } catch (e) { return []; } }

// ---------- what was saved ----------
const cache = new Map();
async function day(kind, d) { // 'CYYC' -> [{t, raw}] of one UTC day
  const k = kind + d; if (cache.has(k)) return cache.get(k);
  const out = new Map(); let txt = ''; try { txt = await readFile(`data/${kind}/${d.slice(0, 4)}/${d.slice(5, 7)}/${d}.csv`, 'utf8'); } catch (e) {}
  for (const l of txt.split('\n').slice(1)) { const m = l.match(/^([A-Z0-9]{4}),([^,]+),"(.*)"$/); if (!m) continue; const t = Date.parse(m[2]); if (!out.has(m[1])) out.set(m[1], []); out.get(m[1]).push({ t, raw: m[3] }); }
  cache.set(k, out); return out;
}
async function near(kind, icao, from, to) { const out = []; for (let d = Math.floor(from / DAY) * DAY; d <= to; d += DAY) out.push(...((await day(kind, dayOf(d))).get(icao) || []).filter(r => r.t >= from && r.t <= to)); return out; }
const obsMemo = new Map();
async function metarAt(icao, t) { // the METAR for an hour: from 40 min before to 15 min after, the routine one before a SPECI (the same rule as TAF Map)
  const key = icao + t; if (obsMemo.has(key)) return obsMemo.get(key);
  let best = null, score = Infinity;
  for (const r of await near('metar', icao, t - 40 * 60e3, t + 15 * 60e3)) {
    const s = Math.abs(r.t - t) + (/\b\d{4}00Z\b/.test(r.raw) ? 0 : 60e3) + (/^SPECI\b/.test(r.raw) ? 30 * 60e3 : 0);
    if (s < score) { score = s; best = r; }
  }
  let o = null;
  if (best) { const d = parseMetar(best.raw, { code: icao }), c = metarCeilFt(d); if (d.vis !== null || d.cloudCover !== null) o = { t: best.t, raw: best.raw, cat: catOf(c, d.vis), ceil: isFinite(c) ? c : null, vis: d.vis, wind: wind(d.windDir, d.windSpd, d.windGust, d.vrb) }; } // the report gives neither cloud nor visibility: not used
  obsMemo.set(key, o); return o;
}
function wind(dir, kt, gust, vrb) { return kt == null ? '' : kt < 1 ? 'calm' : (vrb ? 'VRB' : dir == null ? '' : String(Math.round(dir / 10) * 10 || 360).padStart(3, '0')) + '/' + Math.round(kt) + (gust && gust >= kt + 5 ? 'G' + Math.round(gust) : ''); }
async function tafAt(icao, seen, t) { // the newest TAF people had when the run came on the site
  const l = (await near('taf', icao, seen - 36 * H, seen)).sort((a, b) => b.t - a.t);
  for (const r of l) { const T = readTaf(r.raw, r.t), f = T && forecastAt(T, t); if (f) return { cat: catOf(f.prev.ceil, f.prev.vis), worst: categoryOf(f), t: r.t }; if (T && t >= T.vFrom) return null; } // the newest one ends before t: the older ones do too
  return null;
}
const runs = []; // every saved run: {model, run, made, path}
for (const p of await files('data/fc', '.json.gz')) { const m = p.match(/(ecmwf|rdps)_(\d{4})(\d\d)(\d\d)(\d\d)\.json\.gz$/); if (m) runs.push({ model: m[1], run: Date.UTC(+m[2], m[3] - 1, +m[4], +m[5]), path: p }); }
const open = new Map();
async function load(r) { if (!open.has(r.path)) { const j = JSON.parse(gunzipSync(await readFile(r.path))); open.set(r.path, j); } const j = open.get(r.path); r.made = Date.parse(j.made || j.savedAt); return j; }

// ---------- side by side ----------
async function rows(from, to) { // every run, airport and step with its hour in [from, to)
  const out = [];
  for (const r of runs) {
    if (r.run >= to || r.run + 121 * H < from) continue;
    const j = await load(r);
    for (const [icao, a] of Object.entries(j.airports)) for (let i = 0; i < a.steps.length; i++) {
      const t = r.run + a.steps[i] * H; if (t < from || t >= to || t > NOW - 20 * 60e3) continue;
      const o = await metarAt(icao, t); if (!o || !a.cat[i]) continue;
      const f = await tafAt(icao, r.made, t), before = await metarAt(icao, Math.floor(r.made / H) * H), w = RANK[a.cat[i]] - RANK[o.cat];
      out.push({ t, r, icao, v: [icao, iso(t), r.model, iso(r.run), a.steps[i], +((t - r.made) / H).toFixed(1), a.cat[i], o.cat, w === 0 ? 'yes' : w > 0 ? 'too low' : 'too high',
        a.ceilFt[i] ?? '', o.ceil ?? '', a.visSm[i] ?? '', o.vis == null ? '' : +o.vis.toFixed(2), wind(a.dir[i], a.kt[i], a.gust ? a.gust[i] : null), o.wind, iso(o.t), f ? f.cat : '', f ? f.worst : '', f ? iso(f.t) : '', before ? before.cat : '', '"' + o.raw + '"'] });
    }
  }
  return out;
}
const csv = (l) => [HEAD, ...l.map(x => x.v)].map(v => v.join(',')).join('\n') + '\n';

// the last 24 hours: for each hour the newest run that was already on the site. A run first seen later is used only when there is none (then hours_ahead is below 0)
const recent = await rows(NOW - DAY, NOW), pick = new Map();
for (const x of recent) { const k = x.icao + x.t + x.r.model, y = pick.get(k), ok = (z) => z.t >= z.r.made; if (!y || (ok(x) && !ok(y)) || (ok(x) === ok(y) && (ok(x) ? x.r.run > y.r.run : x.r.run < y.r.run))) pick.set(k, x); }
const last = [...pick.values()].sort((a, b) => b.t - a.t || (a.icao < b.icao ? -1 : a.icao > b.icao ? 1 : a.r.model < b.r.model ? -1 : 1));
if (last.length) await put('data/match/latest.csv', csv(last));
const n = (f) => last.filter(f).length; console.log(`latest.csv: ${last.length} lines, match ${n(x => x.v[8] === 'yes')}, too low ${n(x => x.v[8] === 'too low')}, too high ${n(x => x.v[8] === 'too high')}`);

// complete days: 16 h after the day has ended, when the METARs that came late are in
let made = 0;
for (const p of await files('data/metar', '.csv')) {
  const d = p.slice(-14, -4), t0 = Date.parse(d + 'T00:00Z'), path = `data/match/${d.slice(0, 4)}/${d.slice(5, 7)}/${d}.csv.gz`;
  if (NOW < t0 + DAY + 16 * H || (!ALL && await there(path))) continue;
  const l = (await rows(t0, t0 + DAY)).sort((a, b) => a.t - b.t || (a.icao < b.icao ? -1 : a.icao > b.icao ? 1 : a.r.run - b.r.run)); if (!l.length) continue;
  await put(path, gzipSync(csv(l), { level: 9 })); made++; console.log(`${d}: ${l.length} lines`);
}
if (!made) console.log('no new complete day');
