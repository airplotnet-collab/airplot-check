// Airplot model check, part 2: put the model, the METAR and the official TAF for the same airport and hour side by side. Runs after save.mjs.
//   data/match/latest.csv                     the last 24 hours, easy to open in a spreadsheet: for every airport and hour, what the chart was
//                                             showing at that time (the newest run people could already see)
//   data/match/chart.json                    the last 7 days for the page's charts (index.html)
//   data/match/score.json                    how the error grows with the forecast hour, for the page: all complete days and today so far
//   data/match/2026/12/2026-12-16.csv.gz      one UTC day, every run that forecast it: for the scores. Made once, when the day is complete.
// It only reads what save.mjs has saved, so it can be run again at any time:  node match.mjs all   makes every day again (after a rule changes).
import { readFile, readdir, writeFile, mkdir, rename, access } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { dirname } from 'node:path';
import { catOf } from './chart.mjs';
import { readTaf, forecastAt, parseMetar, metarCeilFt, categoryOf } from './read.mjs';

const H = 3600e3, DAY = 24 * H, NOW = process.env.NOW ? Date.parse(process.env.NOW) : Date.now(), ALL = process.argv[2] === 'all';
const RANK = { VFR: 0, MVFR: 1, IFR: 2, LIFR: 3 };
const HEAD = ['airport','time','model','run','hours_after_run','hours_ahead','model_cat','metar_cat','match','model_ceil_ft','metar_ceil_ft','model_vis_sm','metar_vis_sm','model_wind','metar_wind','metar_time','taf_cat','taf_worst','taf_issued','no_change_cat','taf_ceil_ft','taf_vis_sm','no_change_ceil_ft','no_change_vis_sm','metar'];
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
  for (const r of l) { const T = readTaf(r.raw, r.t), f = T && forecastAt(T, t); if (f) return { ceil: f.prev.ceil != null && isFinite(f.prev.ceil) ? f.prev.ceil : null, vis: f.prev.vis, cat: catOf(f.prev.ceil, f.prev.vis), worst: categoryOf(f), t: r.t }; if (T && t >= T.vFrom) return null; } // the newest one ends before t: the older ones do too
  return null;
}
const runs = []; // every saved run: {model, run, made, path}
for (const p of await files('data/fc', '.json.gz')) { const m = p.match(/(ecmwf|rdps)_(\d{4})(\d\d)(\d\d)(\d\d)\.json\.gz$/); if (m) runs.push({ model: m[1], run: Date.UTC(+m[2], m[3] - 1, +m[4], +m[5]), path: p }); }
const open = new Map();
async function load(r) { if (!open.has(r.path)) { const j = JSON.parse(gunzipSync(await readFile(r.path))); open.set(r.path, j); } const j = open.get(r.path); if (!j.slim) { for (const a of Object.values(j.airports)) delete a.raw; j.slim = true; } r.made = Date.parse(j.made || j.savedAt); return j; }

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
        a.ceilFt[i] ?? '', o.ceil ?? '', a.visSm[i] ?? '', o.vis == null ? '' : +o.vis.toFixed(2), wind(a.dir[i], a.kt[i], a.gust ? a.gust[i] : null), o.wind, iso(o.t), f ? f.cat : '', f ? f.worst : '', f ? iso(f.t) : '', before ? before.cat : '', f && f.ceil != null ? f.ceil : '', f && f.vis != null ? +f.vis.toFixed(2) : '', before && before.ceil != null ? before.ceil : '', before && before.vis != null ? +before.vis.toFixed(2) : '', '"' + o.raw + '"'] });
    }
  }
  return out;
}
const csv = (l) => [HEAD, ...l.map(x => x.v)].map(v => v.join(',')).join('\n') + '\n';

// the last 24 hours: for each hour the newest run that was already on the site. A run first seen later is used only when there is none (then hours_ahead is below 0)
const WEEK = Math.floor((NOW - 7 * DAY) / H) * H, week = await rows(WEEK, NOW), pick = new Map();
for (const x of week) { if (x.t < NOW - DAY) continue; const k = x.icao + x.t + x.r.model, y = pick.get(k), ok = (z) => z.t >= z.r.made; if (!y || (ok(x) && !ok(y)) || (ok(x) === ok(y) && (ok(x) ? x.r.run > y.r.run : x.r.run < y.r.run))) pick.set(k, x); }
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

// ---------- for the page ----------
const COL = Object.fromEntries(HEAD.map((h, i) => [h, i])), L1 = { VFR: 'V', MVFR: 'M', IFR: 'I', LIFR: 'L' }, num = (x) => x === '' || x == null ? null : +x, T0 = Date.UTC(2026, 11, 1);
// the last 7 days, one airport at a time. Times are hours from "t0", which never changes, so git only has to keep what is new. A point: [hour, category, ceiling ft or null, visibility SM or null]
// shown = what the chart was showing at that hour; d1 / d2 / d3 / d4 = what it had said 1, 2, 3 or 4 days before
{
  const out = { made: iso(NOW), t0: iso(T0), airports: {} }, hr = (t) => +((t - T0) / H).toFixed(2);
  const L = (await readFile('airports.csv', 'utf8')).trim().split(/\r?\n/).map(l => l.split(',').map(x => x.trim())), at = (p, k) => p[L[0].indexOf(k)] || '';
  for (const p of L.slice(1)) { if (!/^[A-Z0-9]{4}$/.test(p[0])) continue; out.airports[p[0]] = { name: at(p, 'name'), region: at(p, 'region') || 'Other', why: at(p, 'why'), metar: [], taf: [], ecmwf: {}, rdps: {} }; }
  const best = new Map();
  for (const x of week) {
    const ahead = x.t - x.r.made; if (!out.airports[x.icao]) continue;
    for (const [k, need] of [['shown', -999 * DAY], ['d1', DAY], ['d2', 2 * DAY], ['d3', 3 * DAY], ['d4', 4 * DAY]]) { if (ahead < need) continue; const id = [x.icao, x.r.model, k, x.t].join(), y = best.get(id); const late = ahead < 0, yLate = y && y.t < y.r.made; if (!y || (yLate && !late) || (yLate === late && (late ? x.r.run < y.r.run : x.r.run > y.r.run))) best.set(id, x); }
  }
  for (const [id, x] of [...best].sort((a, b) => a[1].t - b[1].t)) {
    const [icao, model, k] = id.split(','), A = out.airports[icao], v = x.v;
    (A[model][k] ||= []).push([hr(x.t), L1[v[COL.model_cat]], num(v[COL.model_ceil_ft]), num(v[COL.model_vis_sm]), ...(x.t < x.r.made ? [1] : [])]); // a 1 at the end: the run only reached the site after that hour
    if (k === 'shown' && model === 'ecmwf' && v[COL.taf_cat]) A.taf.push([hr(x.t), L1[v[COL.taf_cat]], num(v[COL.taf_ceil_ft]), num(v[COL.taf_vis_sm])]);
  }
  for (const icao in out.airports) for (let t = WEEK; t <= NOW; t += H) { const o = await metarAt(icao, t); if (o) out.airports[icao].metar.push([hr(t), L1[o.cat], o.ceil, o.vis == null ? null : +o.vis.toFixed(2)]); }
  await put('data/match/chart.json', JSON.stringify(out));
}
// The error by forecast hour. For every model, airport and forecast hour (0, 3, 6 ...) these sums, in this order:
const SUMS = ['n','right','too_low','too_high','below_vfr','missed','false_alarm','ceil_n','ceil_abs','ceil_bias','vis_n','vis_abs','vis_bias','nc_n','nc_right','nc_ceil_n','nc_ceil_abs','nc_vis_n','nc_vis_abs','taf_n','taf_right','taf_ceil_n','taf_ceil_abs','taf_vis_n','taf_vis_abs','past'];
// ceilings: no ceiling, or above 6,500 ft, counts as 6,500 (the model's ceiling goes no higher). Only hours when one of the two is below 5,000 ft.
// visibility: more than 6 SM counts as 6. Only hours when one of the two is below 6 SM.
// "no change" and the TAF are only compared for hours that were still ahead when the run came on the site. past = hours that were not.
const cut = (x, top) => x == null ? top : Math.min(x, top);
function addTo(S, g) { // g(name) -> the value of that column
  const k = g('hours_after_run') / 3, m = g('model_cat'), o = g('metar_cat'); if (!Number.isInteger(k) || !(m in RANK) || !(o in RANK)) return;
  const M = S.models[g('model')] ||= {}, A = M[g('airport')] ||= [], a = A[k] ||= SUMS.map(() => 0), add = (n, v = 1) => { a[SUMS.indexOf(n)] += v; };
  add('n'); if (m === o) add('right'); else add(RANK[m] > RANK[o] ? 'too_low' : 'too_high');
  if (o !== 'VFR') { add('below_vfr'); if (m === 'VFR') add('missed'); } else if (m !== 'VFR') add('false_alarm');
  const oc = cut(num(g('metar_ceil_ft')), 6500), ov = num(g('metar_vis_sm'));
  const err = (pre, c, v) => {
    c = cut(c, 6500); if (c < 5000 || oc < 5000) { add(pre + 'ceil_n'); add(pre + 'ceil_abs', Math.abs(c - oc)); if (!pre) add('ceil_bias', c - oc); }
    if (v != null && ov != null) { const x = cut(v, 6), y = cut(ov, 6); if (x < 6 || y < 6) { add(pre + 'vis_n'); add(pre + 'vis_abs', Math.abs(x - y)); if (!pre) add('vis_bias', x - y); } }
  };
  err('', num(g('model_ceil_ft')), num(g('model_vis_sm')));
  if (+g('hours_ahead') < 0) { add('past'); return; }
  for (const [pre, cat, c, v] of [['nc_', 'no_change_cat', 'no_change_ceil_ft', 'no_change_vis_sm'], ['taf_', 'taf_cat', 'taf_ceil_ft', 'taf_vis_sm']]) if (g(cat) in RANK && g(c) !== undefined) { add(pre + 'n'); if (g(cat) === o) add(pre + 'right'); err(pre, num(g(c)), num(g(v))); }
}
const done = await files('data/match', '.csv.gz');
if (made || done.length < 14) { // then once a day is enough
  const S = { made: iso(NOW), from: null, to: null, days: done.length, sums: SUMS, models: {} }; let end = 0;
  for (const p of done) {
    const d = p.slice(-17, -7); S.from ||= d; end = Date.parse(d) + DAY; const L = gunzipSync(await readFile(p)).toString().trim().split('\n'), at = Object.fromEntries(L[0].split(',').map((h, i) => [h, i]));
    for (const l of L.slice(1)) { const v = l.split(','); addTo(S, (k) => v[at[k]]); }
  }
  for (const x of await rows(end || NOW - 3 * DAY, NOW)) { S.from ||= dayOf(x.t); addTo(S, (k) => x.v[COL[k]]); }
  S.to = iso(NOW);
  for (const m in S.models) for (const a in S.models[m]) S.models[m][a] = Array.from(S.models[m][a], x => x ? x.map(n => Math.round(n * 10) / 10) : 0);
  await put('data/match/score.json', JSON.stringify(S)); console.log(`score.json: ${done.length} complete days`);
}
