// Airplot model check, part 2: put the model, the METAR and the official TAF for the same airport and hour side by side. Runs after save.mjs.
//   data/match/latest.csv                     the last 24 hours, easy to open in a spreadsheet: for every airport and hour, what the chart was
//                                             showing at that time (the newest run people could already see)
//   data/match/chart.json                    the last 7 days for the page's charts (index.html)
//   data/match/score.json                    how the error grows with the forecast hour, for the page: all complete days and today so far
//   data/match/summary.json                  the quick numbers at the top of the page: % right for flight category, ceiling, visibility, weather and wind (the last 7 and 30 days)
//   data/match/versions.json               every version of the forecast rules (rules.json), scored on the same forecasts; history.json: the same, day by day
//   data/match/2026/12/2026-12-16.csv.gz      one UTC day, every run that forecast it: for the scores. Made once, when the day is complete.
// It only reads what save.mjs has saved, so it can be run again at any time:  node match.mjs all   makes every day again (after a rule changes).
import { readFile, readdir, writeFile, mkdir, rename, access } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { dirname } from 'node:path';
import { catOf } from './chart.mjs';
import { versions, forecast } from './rules.mjs';
import { readTaf, forecastAt, parseMetar, metarCeilFt, categoryOf } from './read.mjs';

const H = 3600e3, DAY = 24 * H, NOW = process.env.NOW ? Date.parse(process.env.NOW) : Date.now(), ALL = process.argv[2] === 'all';
const RANK = { VFR: 0, MVFR: 1, IFR: 2, LIFR: 3 };
const HEAD = ['airport','time','model','run','hours_after_run','hours_ahead','model_cat','metar_cat','match','model_ceil_ft','metar_ceil_ft','model_vis_sm','metar_vis_sm','model_wind','metar_wind','metar_time','taf_cat','taf_worst','taf_issued','no_change_cat','taf_ceil_ft','taf_vis_sm','no_change_ceil_ft','no_change_vis_sm','model_wx','metar_wx','taf_wx','no_change_wx','taf_wind','no_change_wind','wtaf_cat','wtaf_ceil_ft','wtaf_vis_sm','wtaf_wind','wtaf_wx','wtaf_wxtxt','taf_fz_any','wtaf_h','wtaf_ver','wtaf_tempo_cat','taf_cats','rules','metar'];
const WTAF_VER = '2026-12-23f'; // the TAF writer's version (wxmap.html SFC_VERSION) that the written TAF follows: a change makes the last days again
// hours_ahead: counted from when the run was on the site (its "made" time). Below 0 = that hour had already passed when people could see it: leave it out of scores.
// match: yes / too low (the model was worse than it really was) / too high (the weather was worse than the model said).
// taf_cat / taf_worst: the newest TAF issued before the run was on the site: its main forecast, and its worst case (TEMPO, PROB, BECMG).
// no_change_...: the Persistence fcst. no_change_cat: the METAR's category when the run came on the site, as if nothing would change.
// ..._wx: what fell in the 3 h up to that time. dry, R rain / drizzle, S snow, Z freezing rain / drizzle or ice pellets, U something falling that the station cannot name; more than one letter = more than one of them. Empty = not known
// model_cat / _ceil_ft / _vis_sm are worked out from the saved raw values with the live version of the rules ("rules"), also for old runs: after a change of rules the last KEEP days are made again
const VER = await versions(), LIVE = VER.filter(v => v.state === 'live').at(-1), KEEP = 31;
// the versions that are scored: the first, the last two that were live, and every candidate (six at most)
const SCORED = VER.filter((v, i) => i === 0 || v.state === 'candidate' || VER.filter(x => x.state === 'live').slice(-2).includes(v)).slice(-6);
const MIN_MM = +(process.env.MIN_MM || 0.3);   // the model has precipitation from 0.3 mm in the step (as the GFA map)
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
  if (best) { const d = parseMetar(best.raw, { code: icao }), c = metarCeilFt(d); if (d.vis !== null || d.cloudCover !== null) o = { t: best.t, raw: best.raw, cat: catOf(c, d.vis), ceil: isFinite(c) ? c : null, vis: d.vis, sky: d.cloudCover !== null, wind: wind(d.windDir, d.windSpd, d.windGust, d.vrb) }; } // the report gives neither cloud nor visibility: not used
  obsMemo.set(key, o); return o;
}
function wind(dir, kt, gust, vrb) { return kt == null ? '' : kt < 1 ? 'calm' : (vrb ? 'VRB' : dir == null ? '' : String(Math.round(dir / 10) * 10 || 360).padStart(3, '0')) + '/' + Math.round(kt) + (gust && gust >= kt + 5 ? 'G' + Math.round(gust) : ''); }
// (2026-12-23, CN) every flight category a TAF allows at t: its main forecast, a BECMG while it is changing (before and after), and every TEMPO / PROB group
// (the same reading as forecastAt in read.mjs). "Any group" scoring: right when the METAR had any of them
function tafCats(T, t) {
  let prev = null; const E = [];
  T.groups.forEach(g => { if (g.type === 'BASE') { prev = { ...g.e }; return; } if (g.type === 'FM') { if (g.from <= t) prev = { ...g.e }; return; }
    if (g.type === 'BECMG' && g.from <= t) { const m = { ...prev }; Object.keys(g.e).forEach(k => { if (g.e[k] !== null && g.e[k] !== false) m[k] = g.e[k]; }); if (t >= g.to) prev = m; else E.push(m); } });
  if (!prev) return [];
  E.unshift(prev);
  T.groups.forEach(g => { if (!/^(TEMPO|PROB)/.test(g.type) || t < g.from || t >= g.to) return; const m = { ...prev }; Object.keys(g.e).forEach(k => { if (g.e[k] !== null && g.e[k] !== false) m[k] = g.e[k]; }); E.push(m); });
  return [...new Set(E.map(e => catOf(e.ceil != null && isFinite(e.ceil) ? e.ceil : null, e.vis)))];
}
async function tafAt(icao, seen, t) { // the newest TAF people had when the run came on the site
  const l = (await near('taf', icao, seen - 36 * H, seen)).sort((a, b) => b.t - a.t);
  for (const r of l) { const T = readTaf(r.raw, r.t), f = T && forecastAt(T, t); if (f) { const w = new Set(); for (const h of [0, 1, 2]) { const g = h ? forecastAt(T, t - h * H) : f; if (g) wxOf(g.prev.wx).forEach(x => w.add(x)); } let fz = false; for (const h of [0, 1, 2]) { const tt = t - h * H, g = h ? forecastAt(T, tt) : f; if (g && wxOf(g.prev.wx).has('Z')) fz = true; (T.groups || []).forEach(q => { if (/^(TEMPO|PROB)/.test(q.type) && tt >= q.from && tt < q.to && q.e && wxOf(q.e.wx).has('Z')) fz = true; }); }   // freezing precipitation in the main forecast or a TEMPO / PROB group, in the 3 h up to t
      return { fz, cats: tafCats(T, t).join(' '), wx: letters(w), wind: wind(f.prev.wDir, f.prev.wSpd, f.prev.wGust, f.prev.vrb), ceil: f.prev.ceil != null && isFinite(f.prev.ceil) ? f.prev.ceil : null, vis: f.prev.vis, cat: catOf(f.prev.ceil, f.prev.vis), worst: categoryOf(f), t: r.t }; } if (T && t >= T.vFrom) return null; } // the newest one ends before t: the older ones do too
  return null;
}
// precipitation in a report or a TAF group -> letters. VC (in the vicinity) and RE (recent) do not count
function wxOf(txt) { const s = new Set(); for (const w of String(txt || '').split(/\s+/)) { if (/^(VC|RE)/.test(w) || !/^[-+]?(MI|BC|PR|DR|BL|SH|TS|FZ)?(DZ|RA|SN|SG|PL|GR|GS|IC|UP)+$/.test(w) || /^[-+]?(DR|BL)/.test(w)) continue; if (/FZ(DZ|RA)|PL/.test(w)) s.add('Z'); else { if (/RA|DZ|GR/.test(w)) s.add('R'); if (/SN|SG|GS/.test(w)) s.add('S'); if (/UP/.test(w)) s.add('U'); } } return s; }
const letters = (s) => s.size ? [...s].sort().join('') : 'dry';
const wxMemo = new Map();
async function wxAt(icao, t) { // everything the station reported in the 3 h up to t
  const key = icao + t; if (wxMemo.has(key)) return wxMemo.get(key);
  const s = new Set(); let known = false; for (const r of await near('metar', icao, t - 3 * H + 60e3, t + 5 * 60e3)) { const b = r.raw.split(/ (?:RMK|TEMPO|BECMG|NOSIG)\b/)[0]; if (/ \/\/ /.test(b)) continue; known = true; wxOf(b).forEach(x => s.add(x)); }
  const out = known ? letters(s) : ''; wxMemo.set(key, out); return out;
}
const modelWx = (a, i) => { const w = a.raw || {}, tp = w.tp?.[i], sf = w.sf?.[i], t2 = w.t2?.[i]; return !i || tp == null || t2 == null ? '' : tp < MIN_MM ? 'dry' : sf != null && sf >= tp / 2 ? 'S' : t2 <= 0 ? 'Z' : 'R'; };
const runs = []; // every saved run: {model, run, made, path}
for (const p of await files('data/fc', '.json.gz')) { const m = p.match(/(ecmwf|rdps)_(\d{4})(\d\d)(\d\d)(\d\d)\.json\.gz$/); if (m) runs.push({ model: m[1], run: Date.UTC(+m[2], m[3] - 1, +m[4], +m[5]), path: p }); }
const open = new Map();
async function load(r) { if (!open.has(r.path)) { const j = JSON.parse(gunzipSync(await readFile(r.path))); open.set(r.path, j); } const j = open.get(r.path); r.made = Date.parse(j.made || j.savedAt); if (!j.slim) { for (const [icao, a] of Object.entries(j.airports)) { const obs = await metarAt(icao, Math.floor(r.made / H) * H); /* the newest METAR when the run came on the site */ a.wx = a.steps.map((_, i) => modelWx(a, i)); if (a.raw?.t2) { a.v = Object.fromEntries([...new Set([LIVE, ...SCORED])].map(x => [x.id, forecast(a, x.R, obs, r.run)])); const f = a.v[LIVE.id]; a.cat = f.cat; a.ceilFt = f.ceil; a.visSm = f.vis; } a._w = wtafOf(r, a, obs); delete a.raw; } j.slim = true; } return j; }

// ---------- side by side ----------
// (2026-12-22, CN) THE WRITTEN TAF: what wxmap.html's TAF writer (✍ TAF, 2026-12-22) would have written from this run when it came on the site,
// its main forecast (the prevailing groups, no TEMPO / PROB) - scored like the real TAF. The same rules as the writer: the forecast hour by hour
// (ceiling and visibility interpolated on a log scale, the wind on u / v), a key per hour (visibility band 1/2, 1, 3, 5 SM; ceiling band 200, 500, 1000,
// 3000 ft; kind of weather; wind in 10 kt classes, gusts, 8 directions at 10 kt or more), smoothed over 3 h; a new group where the key changes; groups
// shorter than 3 h join their neighbour; each group's prevailing hour = the one nearest its medians. 24 h from the first whole hour after the run came on the site.
const WCUT = { v: [0.5, 1, 3, 5], c: [200, 500, 1000, 3000] }, wband = (x, cuts) => x == null ? 0 : cuts.filter((c, i) => i === 3 ? x <= c : x < c).length; // (2026-12-23) 3000 ft / 5 SM are MVFR, as in the categories
// (2026-12-23, CN) the written TAF's values AS PRINTED, as wxmap.html's writer (2026-12-23f) prints them: the nearest TAF step IN THE SAME FLIGHT CATEGORY as the
// model's value (rounding never changes the category: 5.3 SM -> 6SM, 3200 ft -> 035); more than 6 SM = P6SM (10)
const keepCat = (val, steps, cf) => { const c = cf(val), same = steps.filter(x => cf(x) === c), pool = same.length ? same : steps; return pool.reduce((b, x) => Math.abs(x - val) < Math.abs(b - val) ? x : b, pool[0]); };
const NA_VIS = [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 5, 6], pVis = v => v == null ? null : v > 6 ? 10 : keepCat(v, NA_VIS, x => catOf(null, x));
const C_STEPS = [...Array(29)].map((_, i) => (i + 1) * 100).concat([...Array(14)].map((_, i) => 3000 + i * 500), [...Array(16)].map((_, i) => 10000 + i * 1000));
const pCeil = h => h == null ? null : keepCat(h, C_STEPS, x => catOf(x, 10));
const W_RANK = { VFR: 0, MVFR: 1, IFR: 2, LIFR: 3 };
// a SIGNIFICANT change (wxmap.html's tafwDiff): a flight-category band, the weather (not mist alone), the wind turning 30° (20 kt+) / 60° (10 kt+), 10 kt more or less, gusts
function wDiff(a, b) {
  const wk = x => x.W.map(w => w.replace(/^[-+]/, '')).filter(w => w !== 'BR').join(' ');
  if (a.vb !== b.vb || a.cb !== b.cb || wk(a) !== wk(b)) return true;
  const turn = Math.abs(((a.wd - b.wd) + 540) % 360 - 180), mx = Math.max(a.ws, b.ws);
  if (mx >= 10 && a.wd && b.wd && turn >= (mx >= 20 ? 30 : 60)) return true;
  return Math.abs(a.ws - b.ws) >= 10 || (!!a.wg !== !!b.wg && Math.max(a.wg, b.wg) >= 25);
}
// the WEATHER of the written TAF, the same rules as wxmap.html's writer (2026-12-22d): precipitation from 0.1 mm/h (snow / mixed / freezing rain / rain,
// showers when convective or broken cloud, TS with CAPE 500 +); DRIZZLE / FREEZING DRIZZLE from a low (2000 ft or lower), saturated (RH 85 % + below 0 °C,
// 92 % above), moist, warm-topped (above -12 °C) cloud with under 0.5 mm/h falling; the METAR's present weather carried 3 h, up to 9 h while the model supports it
function wtafWx(x, obs) {
  const wx = []; let pr = ''; const rate = x.rate;
  if (rate >= 0.1) {
    const snow = x.snow >= 0.7, mix = x.snow >= 0.3 && !snow, fz = !snow && x.t2 != null && x.t2 <= 0, ts = x.cape >= 500 && rate >= 0.5, sh = x.cape >= 100 || ((x.lo || 0) + (x.mid || 0)) < 80;
    const I = snow ? (rate < 1 ? '-' : rate < 2.5 ? '' : '+') : (rate < 2.5 ? '-' : rate < 7.6 ? '' : '+'), dz = !snow && !mix && !ts && rate < 0.2 && x.ceil != null && x.ceil < 1000 && (x.rh || 0) >= 95;
    pr = I + (ts ? 'TS' : fz ? 'FZ' : sh && !dz ? 'SH' : '') + (snow ? 'SN' : mix ? 'RASN' : dz ? 'DZ' : 'RA'); wx.push(pr);
  }
  if (!pr && x.ceil != null && x.ceil <= 2000 && (x.rh || 0) >= (x.t2 != null && x.t2 <= 0 ? 85 : 92) && rate < 0.5) {
    const top = (x.r850 != null && x.r850 >= 85) ? x.t850 : x.t925, moist = (x.r925 == null || x.r925 >= 85);
    if (moist && top != null && top >= -12) { pr = '-' + (x.t2 != null && x.t2 <= 0 ? 'FZ' : '') + 'DZ'; wx.push(pr); }
  }
  if (obs && obs.h >= -1 && obs.h < 9) {
    const ok = tk => { if (obs.h < 3) return true; if (/DZ/.test(tk)) return x.ceil != null && x.ceil <= 2000 && (x.rh || 0) >= 85; if (/SN|RA|PL|SG/.test(tk)) return rate >= 0.02 || (x.ceil != null && x.ceil < 3000 && (x.rh || 0) >= 85); if (/BR|FG/.test(tk)) return (x.rh || 0) >= 85; return false; };
    const kind = tk => tk.replace(/^[-+]/, '').replace(/^(SH|FZ|TS)/, ''), have = wx.map(kind);
    obs.wx.forEach(tk => { if (!ok(tk)) return; const k = kind(tk); if (/^(BR|FG)$/.test(k)) return; if (!have.some(hh => hh.includes(k.slice(-2)))) { wx.push(tk); have.push(k); } });
  }
  return wx;
}
const metarWxTokens = raw => String(raw || '').split(/\sRMK\s/)[0].split(/\s+/).filter(t => /^(\+|-)?(MI|PR|BC|DR|BL|SH|TS|FZ)?(DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)+$/.test(t));
function wtafOf(r, a, obs) {
  const T = a.steps.map(h => r.run + h * H), v0 = Math.ceil(r.made / H) * H, v1 = v0 + 120 * H, n = T.length, out = new Map(); // (2026-12-23, CN) the whole run, like the writer's 5 days: scored by hours ahead (24 h / 30 h / day 2 / days 3-5)
  out.v0 = v0;
  if (!n || T[n - 1] < v0) return out;
  const lg = (x, y, w) => x == null && y == null ? null : x == null || y == null ? (w < .5 ? x : y) : Math.exp(Math.log(Math.max(x, .01)) + (Math.log(Math.max(y, .01)) - Math.log(Math.max(x, .01))) * w);
  const hrs = [];
  for (let t = v0; t < v1 && t <= T[n - 1]; t += H) {
    let i = T.findIndex(x => x >= t); if (i < 0) break; const j = Math.max(0, i - 1), w = T[i] === T[j] ? 0 : (t - T[j]) / (T[i] - T[j]);
    const uv = k => { const d = a.dir[k], s = a.kt[k]; return d == null || s == null ? null : [-s * Math.sin(d * Math.PI / 180), -s * Math.cos(d * Math.PI / 180)]; }, A = uv(j), B = uv(i);
    const u = A && B ? A[0] + (B[0] - A[0]) * w : (A || B || [0, 0])[0], vv = A && B ? A[1] + (B[1] - A[1]) * w : (A || B || [0, 0])[1], ws = Math.round(Math.hypot(u, vv)), wd = ws < 3 ? 0 : Math.round(((Math.atan2(-u, -vv) * 180 / Math.PI + 360) % 360) / 10) * 10 || 360;
    const g = a.gust ? (a.gust[j] == null ? a.gust[i] : a.gust[i] == null ? a.gust[j] : a.gust[j] + (a.gust[i] - a.gust[j]) * w) : null, wg = g != null && g >= ws + 10 && g >= 18 ? Math.round(g) : 0;
    const ceil = lg(a.ceilFt[j], a.ceilFt[i], w), vis = lg(a.visSm[j], a.visSm[i], w), R = a.raw || {}, li = k => R[k] ? (R[k][j] == null ? R[k][i] : R[k][i] == null ? R[k][j] : R[k][j] + (R[k][i] - R[k][j]) * w) : null;
    const ii = T.findIndex(x => x >= t + H / 2), stH = ii > 0 ? (T[ii] - T[ii - 1]) / H : 3, tp = ii > 0 && R.tp ? R.tp[ii] : null, sf = ii > 0 && R.sf ? R.sf[ii] : null;
    const t2 = li('t2'), td = li('td2'), rh = t2 != null && td != null ? Math.min(100, 100 * Math.exp(17.625 * td / (243.04 + td)) / Math.exp(17.625 * t2 / (243.04 + t2))) : null;
    const X = { rate: tp == null ? 0 : tp / stH, snow: tp ? Math.min(1, (sf || 0) / tp) : 0, t2, rh, cape: li('cape') || 0, lo: li('lcc'), mid: li('mcc'), ceil, t925: li('t925'), t850: li('t850'), r925: li('r925'), r850: li('r850') };
    const ow = obs ? metarWxTokens(obs.raw) : [], W = wtafWx(X, ow.length ? { wx: ow, h: (t - obs.t) / H } : null);
    const wxk = W.map(x => x.replace(/^[-+]/, '').replace(/SH|TS/, '')).filter(x => !/^(BR|FG|FZFG)$/.test(x)).join(' ') || 'dry';
    const pv = pVis(vis), pc = pCeil(ceil);
    hrs.push({ t, ws, wd, wg, ceil: pc, vis: pv, rc: ceil, rv: vis, wx: wxk, W, vb: wband(pv, WCUT.v), cb: wband(pc, WCUT.c), cat: catOf(pc, pv) });
  }
  if (hrs.length < 3) return out;
  // (2026-12-23, CN) the groups as wxmap.html's writer makes them: a new one (FM) only for a significant change that lasts 3 h, judged against the state the group
  // started with, 2 h or more after the last; then groups that come out the same are one; the prevailing hour from the group's most common category
  const seg = [{ i0: 0 }]; { let r = 0; for (let i = 1; i < hrs.length; i++) { const run = [i, i + 1, i + 2].filter(q => q < hrs.length); if (i - r >= 2 && run.length === 3 && run.every(q => wDiff(hrs[r], hrs[q]))) { seg.push({ i0: i }); r = i; } } }
  seg.forEach((g, k) => { g.i1 = k + 1 < seg.length ? seg[k + 1].i0 : hrs.length; });
  const prevail = list => { const n = {}; list.forEach(x => { n[x.cat] = (n[x.cat] || 0) + 1; }); const top = Object.keys(n).sort((a, b) => n[b] - n[a] || W_RANK[a] - W_RANK[b])[0]; const L = n[top] < list.length ? list.filter(x => x.cat === top) : list;
    const med = f => { const x = L.map(f).sort((p, q) => p - q); return x[Math.floor(x.length / 2)]; }, mw = med(s => s.ws), mv = med(s => s.vb), mc = med(s => s.cb);
    return L.slice().sort((x, y) => (Math.abs(x.vb - mv) + Math.abs(x.cb - mc) + Math.abs(x.ws - mw) / 10) - (Math.abs(y.vb - mv) + Math.abs(y.cb - mc) + Math.abs(y.ws - mw) / 10))[0]; };
  seg.forEach(g => { g.p = prevail(hrs.slice(g.i0, g.i1)); });
  for (let k = seg.length - 1; k > 0; k--) if (!wDiff(seg[k - 1].p, seg[k].p)) { seg[k - 1].i1 = seg[k].i1; seg[k - 1].p = prevail(hrs.slice(seg[k - 1].i0, seg[k - 1].i1)); seg.splice(k, 1); }
  for (const sg of seg) {
    const list = hrs.slice(sg.i0, sg.i1), p = sg.p;
    const st = { cat: catOf(p.ceil, p.vis), ceil: p.ceil == null ? '' : Math.round(p.ceil), vis: p.vis == null ? '' : +p.vis.toFixed(2), wind: wind(p.ws < 3 ? null : p.wd, p.ws, p.wg || null), wx: letters(wxOf(p.W.join(' '))), wxtxt: p.W.join(' ') };
    // (2026-12-23, CN) THE TEMPO, as wxmap.html's writer makes it (its flight category only, for the score "with TEMPO"): the longest run of hours worse than the
    // prevailing category (even 1 h), up to 60 % of the group; else, for UNCERTAINTY, hours near a limit that a usual model error (15 %, 30 % from 48 h ahead)
    // would take one category worse - 3 h or more together, 8 h at most round the hour nearest the limit
    const R0 = W_RANK[st.cat], tc = list.map(() => '');
    let b0 = -1, b1 = -1; for (let j = 0; j < list.length;) { if (W_RANK[list[j].cat] <= R0) { j++; continue; } let e = j; while (e < list.length && W_RANK[list[e].cat] > R0) e++; if (e - j > b1 - b0) { b0 = j; b1 = e; } j = e; }
    if (b1 > b0 && b1 - b0 <= Math.max(4, list.length * 0.6)) { const worst = list.slice(b0, b1).reduce((a, x) => W_RANK[x.cat] > W_RANK[a] ? x.cat : a, st.cat); for (let j = b0; j < b1; j++) tc[j] = worst; }
    else if (R0 < 3) {
      const unc = list.map((x, j) => { const m = 0.15 + 0.15 * Math.min(1, (sg.i0 + j) / 48), c = x.rc != null ? x.rc * (1 - m) : null, v = x.rv != null ? x.rv * (1 - m) : 99; return W_RANK[catOf(c, pVis(v))] === R0 + 1 && W_RANK[x.cat] <= R0; });
      let u0 = -1, u1 = -1; for (let j = 0; j < unc.length;) { if (!unc[j]) { j++; continue; } let e = j; while (e < unc.length && unc[e]) e++; if (e - j > u1 - u0) { u0 = j; u1 = e; } j = e; }
      if (u1 - u0 > 8) { const need = j => { const x = list[j], c = x.rc != null ? x.rc : 1e5, L = [500, 1000, 3000].filter(q => q < c).pop(), vl = [1, 3, 5].filter(q => q < (x.rv ?? 99)).pop(); return Math.min(L ? 1 - L / c : 1, vl ? 1 - vl / x.rv : 1); };
        let jm = u0; for (let j = u0; j < u1; j++) if (need(j) < need(jm)) jm = j; u0 = Math.max(u0, Math.min(jm - 4, u1 - 8)); u1 = u0 + 8; }
      if (u1 - u0 >= 3) for (let j = u0; j < u1; j++) tc[j] = Object.keys(W_RANK)[R0 + 1];
    }
    list.forEach((x, j) => out.set(x.t, tc[j] ? { ...st, tcat: tc[j] } : st));
  }
  for (const t of [...out.keys()].sort((x, y) => y - x)) { const z = new Set(); let txt = []; for (const k of [0, 1, 2]) { const o = out.get(t - k * H); if (o) { if (o.wx !== 'dry') [...o.wx].forEach(c => z.add(c)); if (!k) txt = o.wxtxt; } } out.set(t, { ...out.get(t), wx: letters(z) }); }   // the weather of the 3 h up to each hour
  return out;
}
async function rows(from, to) { // every run, airport and step with its hour in [from, to)
  const out = [];
  for (const r of runs) {
    if (r.run >= to || r.run + 121 * H < from) continue;
    const j = await load(r);
    for (const [icao, a] of Object.entries(j.airports)) for (let i = 0; i < a.steps.length; i++) {
      const t = r.run + a.steps[i] * H; if (t < from || t >= to || t > NOW - 20 * 60e3) continue;
      const wt = a._w ? a._w.get(t) : null;
      const o = await metarAt(icao, t); if (!o || !a.cat[i]) continue;
      const f = await tafAt(icao, r.made, t), b0 = Math.floor(r.made / H) * H, before = await metarAt(icao, b0), w = RANK[a.cat[i]] - RANK[o.cat];
      out.push({ t, r, icao, v: [icao, iso(t), r.model, iso(r.run), a.steps[i], +((t - r.made) / H).toFixed(1), a.cat[i], o.cat, w === 0 ? 'yes' : w > 0 ? 'too low' : 'too high',
        a.ceilFt[i] ?? '', o.ceil ?? '', a.visSm[i] ?? '', o.vis == null ? '' : +o.vis.toFixed(2), wind(a.dir[i], a.kt[i], a.gust ? a.gust[i] : null), o.wind, iso(o.t), f ? f.cat : '', f ? f.worst : '', f ? iso(f.t) : '', before ? before.cat : '', f && f.ceil != null ? f.ceil : '', f && f.vis != null ? +f.vis.toFixed(2) : '', before && before.ceil != null ? before.ceil : '', before && before.vis != null ? +before.vis.toFixed(2) : '', a.wx[i], await wxAt(icao, t), f ? f.wx : '', before ? await wxAt(icao, b0) : '', f ? f.wind : '', before ? before.wind : '', wt ? wt.cat : '', wt ? wt.ceil : '', wt ? wt.vis : '', wt ? wt.wind : '', wt ? wt.wx : '', wt ? wt.wxtxt : '', f ? (f.fz ? 1 : 0) : '', wt && a._w.v0 != null ? (t - a._w.v0) / H : '', wt ? WTAF_VER : '', wt && wt.tcat ? wt.tcat : '', f ? f.cats : '', LIVE.id, '"' + o.raw + '"'] });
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
  if (NOW < t0 + DAY + 16 * H) continue;
  if (!ALL && await there(path)) { if (t0 < NOW - KEEP * DAY) continue; const [h, l] = gunzipSync(await readFile(path)).toString().split('\n', 2); if (h === HEAD.join(',') && l.split(',')[HEAD.indexOf('rules')] === LIVE.id) continue; } // made with older rules, or before a column was added: made again
  const l = (await rows(t0, t0 + DAY)).sort((a, b) => a.t - b.t || (a.icao < b.icao ? -1 : a.icao > b.icao ? 1 : a.r.run - b.r.run)); if (!l.length) continue;
  await put(path, gzipSync(csv(l), { level: 9 })); made++; console.log(`${d}: ${l.length} lines`);
}
if (!made) console.log('no new complete day');

// ---------- for the page ----------
const COL = Object.fromEntries(HEAD.map((h, i) => [h, i])), L1 = { VFR: 'V', MVFR: 'M', IFR: 'I', LIFR: 'L' }, num = (x) => x === '' || x == null ? null : +x, T0 = Date.UTC(2026, 11, 1);
// the last 7 days, one airport at a time. Times are hours from "t0", which never changes, so git only has to keep what is new. A point: [hour, category, ceiling ft or null, visibility SM or null]
// shown = what the chart was showing at that hour; d1 / d2 / d3 / d4 = what it had said 1, 2, 3 or 4 days before.
// taf: the same per lead ({shown, d1 ...}): the TAF that was out when that ECMWF run came on the site. A TAF reaches 24 - 30 h, so 2 days before and more has none
{
  const out = { made: iso(NOW), t0: iso(T0), airports: {} }, hr = (t) => +((t - T0) / H).toFixed(2);
  const L = (await readFile('airports.csv', 'utf8')).trim().split(/\r?\n/).map(l => l.split(',').map(x => x.trim())), at = (p, k) => p[L[0].indexOf(k)] || '';
  for (const p of L.slice(1)) { if (!/^[A-Z0-9]{4}$/.test(p[0])) continue; out.airports[p[0]] = { name: at(p, 'name'), region: at(p, 'region') || 'Other', why: at(p, 'why'), metar: [], taf: {}, ecmwf: {}, rdps: {} }; }
  const best = new Map();
  for (const x of week) {
    const ahead = x.t - x.r.made; if (!out.airports[x.icao]) continue;
    for (const [k, need] of [['shown', -999 * DAY], ['d1', DAY], ['d2', 2 * DAY], ['d3', 3 * DAY], ['d4', 4 * DAY]]) { if (ahead < need) continue; const id = [x.icao, x.r.model, k, x.t].join(), y = best.get(id); const late = ahead < 0, yLate = y && y.t < y.r.made; if (!y || (yLate && !late) || (yLate === late && (late ? x.r.run < y.r.run : x.r.run > y.r.run))) best.set(id, x); }
  }
  for (const [id, x] of [...best].sort((a, b) => a[1].t - b[1].t)) {
    const [icao, model, k] = id.split(','), A = out.airports[icao], v = x.v;
    (A[model][k] ||= []).push([hr(x.t), L1[v[COL.model_cat]], num(v[COL.model_ceil_ft]), num(v[COL.model_vis_sm]), ...(x.t < x.r.made ? [1] : [])]); // a 1 at the end: the run only reached the site after that hour
    if (model === 'ecmwf' && v[COL.taf_cat]) (A.taf[k] ||= []).push([hr(x.t), L1[v[COL.taf_cat]], num(v[COL.taf_ceil_ft]), num(v[COL.taf_vis_sm])]);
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
const done = (await files('data/match', '.csv.gz')).slice(-KEEP); // so every score is of one version of the rules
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

// ---------- the quick numbers ----------
// summary.json: periods -> source -> hours ahead (0 - 6, 6 - 12, 12 - 24, 24 - 48, 48 - 120) -> airport -> these counts. ok = right; bad = hours when the METAR itself had poor weather of that kind
const CNT = ['n','cat_ok','cat_bad','cat_bad_ok','hit','said','ceil_ok','ceil_bad','ceil_bad_ok','vis_n','vis_ok','vis_bad','vis_bad_ok','wx_n','wx_ok','wx_bad','wx_bad_ok','wind_n','wind_ok','wind_bad','wind_bad_ok','cat_ok_t','hit_t','fa_t'], BINS = [0, 6, 12, 24, 48, 120.1];
const band = (c, v) => RANK[catOf(c, v)], readWind = (w) => { if (!w) return null; if (w === 'calm') return { k: 0, d: null }; const m = w.match(/^(VRB|\d{3})?\/(\d+)/); return m ? { k: +m[2], d: m[1] && m[1] !== 'VRB' ? +m[1] : null } : null; };
function count(P, src, bin, ap, f, o) { // f / o = { cat, ceil, vis, wx, wind } of the forecast and the METAR
  const a = ((P[src] ||= BINS.slice(1).map(() => ({})))[bin][ap] ||= CNT.map(() => 0)), add = (k) => { a[CNT.indexOf(k)]++; }, one = (k, ok, bad) => { if (ok) add(k + '_ok'); if (bad) { add(k + '_bad'); if (ok) add(k + '_bad_ok'); } };
  add('n'); one('cat', f.cat === o.cat, o.cat !== 'VFR'); if (f.cat !== 'VFR') { add('said'); if (o.cat !== 'VFR') add('hit'); }
  // (2026-12-23, CN) ANY GROUP: f.cats = every category the forecast allows at that hour (main line, BECMG while changing, TEMPO, PROB - better or worse).
  // Right when the METAR had any of them; bad weather caught when the METAR was below VFR and any of them was; a false alarm only when the METAR was VFR
  // and none of them was (the forecast never allowed for good weather). Without groups these are the same as the main line's cat_ok / hit / said - hit
  const C = new Set([f.cat, ...(f.cats || [])].filter(c => c in RANK)); if (C.has(o.cat)) add('cat_ok_t');
  if (o.cat !== 'VFR') { if ([...C].some(c => c !== 'VFR')) add('hit_t'); } else if (!C.has('VFR')) add('fa_t');
  one('ceil', band(f.ceil, null) === band(o.ceil, null), band(o.ceil, null) > 0);
  if (f.vis != null && o.vis != null) { add('vis_n'); one('vis', band(null, f.vis) === band(null, o.vis), band(null, o.vis) > 0); }
  if (f.wx && o.wx) { add('wx_n'); const F = f.wx === 'dry' ? '' : f.wx, O = o.wx === 'dry' ? '' : o.wx; one('wx', !F || !O ? F === O : [...F].some(x => O.includes(x)) || O.includes('U') || F.includes('U'), !!O); }
  const x = readWind(f.wind), y = readWind(o.wind); if (x && y) { add('wind_n'); const turn = x.d == null || y.d == null || (x.k < 8 && y.k < 8) ? 0 : Math.abs((x.d - y.d + 540) % 360 - 180); one('wind', Math.abs(x.k - y.k) <= 5 && turn <= 30, y.k >= 20); }
}
// (2026-12-21, CN) MODEL AGAINST THE TAF, hour by hour: summary.json "h2h": periods -> model -> hours ahead -> airport -> these counts, for every hour that has the
// model, the TAF that was out when that run came on the site (its main forecast) and a METAR. _m = the model right, _t = the TAF right; both / m_only / t_only / neither:
// the flight category of the two; bad = METAR below VFR (bad_m / bad_t: said below VFR); vfr = METAR VFR (fa_m / fa_t: said below VFR = false alarm); agree = the same category
const H2H = ['n','cat_m','cat_t','both','m_only','t_only','neither','bad','bad_m','bad_t','vfr','fa_m','fa_t','ceil_m','ceil_t','vis_n','vis_m','vis_t','wx_n','wx_m','wx_t','wind_n','wind_m','wind_t','agree','h_sum','w_n','cat_w','bad_w','fa_w','ceil_w','vis_w','wind_w','wbad','wvfr','wvis_n','wvis_t','wwind_n','wwind_t','wcat_t','wwx_n','wx_w','wwx_t']; // w...: the WRITTEN TAF (from this model) at the hours that have it: its own n, bad (below VFR) / vfr counts and the real TAF's score at the same hours // h_sum: the hours ahead added up (their mean places the point on the chart)
const okWx = (f, o) => { if (!f || !o) return null; const F = f === 'dry' ? '' : f, O = o === 'dry' ? '' : o; return !F || !O ? F === O : [...F].some(x => O.includes(x)) || O.includes('U') || F.includes('U'); };
const okWind = (f, o) => { const x = readWind(f), y = readWind(o); if (!x || !y) return null; const turn = x.d == null || y.d == null || (x.k < 8 && y.k < 8) ? 0 : Math.abs((x.d - y.d + 540) % 360 - 180); return Math.abs(x.k - y.k) <= 5 && turn <= 30; };
// h2hEnd: periods -> model -> [sum, count] of the last hour ahead that had a TAF, per run and airport: where the TAF ends on average
function h2h(P, model, bin, ap, m, t, o, h, run, w) {
  const a = (((P.h2h ||= {})[model] ||= BINS.slice(1).map(() => ({})))[bin][ap] ||= H2H.map(() => 0)), add = (k) => { a[H2H.indexOf(k)]++; };
  a[H2H.indexOf('h_sum')] += h; const E = ((P._end ||= {})[model] ||= new Map()), key = run + '|' + ap; if (!(E.get(key) >= h)) E.set(key, h);
  add('n'); const cm = m.cat === o.cat, ct = t.cat === o.cat; if (cm) add('cat_m'); if (ct) add('cat_t'); add(cm && ct ? 'both' : cm ? 'm_only' : ct ? 't_only' : 'neither'); if (m.cat === t.cat) add('agree');
  if (o.cat !== 'VFR') { add('bad'); if (m.cat !== 'VFR') add('bad_m'); if (t.cat !== 'VFR') add('bad_t'); } else { add('vfr'); if (m.cat !== 'VFR') add('fa_m'); if (t.cat !== 'VFR') add('fa_t'); }
  const oc = band(o.ceil, null); if (band(m.ceil, null) === oc) add('ceil_m'); if (band(t.ceil, null) === oc) add('ceil_t');
  if (m.vis != null && t.vis != null && o.vis != null) { add('vis_n'); const ov = band(null, o.vis); if (band(null, m.vis) === ov) add('vis_m'); if (band(null, t.vis) === ov) add('vis_t'); }
  const wm = okWx(m.wx, o.wx), wt = okWx(t.wx, o.wx); if (wm != null && wt != null) { add('wx_n'); if (wm) add('wx_m'); if (wt) add('wx_t'); }
  const dm = okWind(m.wind, o.wind), dt = okWind(t.wind, o.wind); if (dm != null && dt != null) { add('wind_n'); if (dm) add('wind_m'); if (dt) add('wind_t'); }
  if (w && w.cat in RANK) { add('w_n'); if (w.cat === o.cat) add('cat_w'); if (t.cat === o.cat) add('wcat_t'); if (band(w.ceil, null) === oc) add('ceil_w');
    if (o.cat !== 'VFR') { add('wbad'); if (w.cat !== 'VFR') add('bad_w'); } else { add('wvfr'); if (w.cat !== 'VFR') add('fa_w'); }
    if (w.vis != null && t.vis != null && o.vis != null) { add('wvis_n'); const ov = band(null, o.vis); if (band(null, w.vis) === ov) add('vis_w'); if (band(null, t.vis) === ov) add('wvis_t'); }
    const dw = okWind(w.wind, o.wind); if (dw != null && dt != null) { add('wwind_n'); if (dw) add('wind_w'); if (dt) add('wwind_t'); }
    const xw = okWx(w.wx, o.wx); if (xw != null && wt != null) { add('wwx_n'); if (xw) add('wx_w'); if (wt) add('wwx_t'); } }
}
// versions.json: periods (7, 30 days, "since:ID" = runs that came after that version was made) -> model -> hours ahead (the same steps) -> airport -> five lists [versions, count, versions, count ...].
// "versions" is a sum of 1, 2, 4 ... for the scored versions, in the order of "scored". The lists: right category, right ceiling, right visibility, below VFR and said so, VFR but forecast below it
const VP = Object.fromEntries([['7', NOW - 7 * DAY], ['30', NOW - 30 * DAY], ...SCORED.slice(1).map(v => ['since:' + v.id, Date.parse(v.start)])].map(([k, from]) => [k, { from, m: {} }])), HIST = {}, SID = SCORED.map(v => v.id).join();
const byRun = new Map(runs.map(r => [r.model + r.run, r]));
async function takeV(t, g) {
  const h = +g('hours_ahead'), bin = BINS.findIndex((b, i) => h >= b && h < BINS[i + 1]), o = { cat: g('metar_cat'), c: num(g('metar_ceil_ft')), v: num(g('metar_vis_sm')) }, run = byRun.get(g('model') + Date.parse(g('run'))); if (bin < 0 || !run || !(o.cat in RANK)) return;
  const ap = g('airport'), a = (await load(run)).airports[ap], i = a ? a.steps.indexOf(+g('hours_after_run')) : -1; if (i < 0 || !a.v) return;
  const mask = (ok) => SCORED.reduce((s, v, k) => s + (ok(a.v[v.id].cat[i], a.v[v.id].ceil[i], a.v[v.id].vis[i]) ? 1 << k : 0), 0), oc = band(o.c, null), ov = band(null, o.v), low = mask(c => c !== 'VFR');
  const M = [mask(c => c === o.cat), mask((c, x) => band(x, null) === oc), o.v == null ? null : mask((c, x, y) => y != null && band(null, y) === ov), o.cat === 'VFR' ? null : low, o.cat === 'VFR' ? low : null];
  for (const k in VP) { if (k[0] === 's' ? run.made < VP[k].from : t < VP[k].from) continue; const A = (((VP[k].m[g('model')] ||= BINS.slice(1).map(() => ({})))[bin])[ap] ||= [{}, {}, {}, {}, {}]); M.forEach((x, q) => { if (x != null) A[q][x] = (A[q][x] || 0) + 1; }); }
  if (h < 24) { const D = (HIST[dayOf(t)] ||= {}); SCORED.forEach((v, k) => { const l = ((D[v.id] ||= {})[g('model')] ||= [0, 0, 0, 0, 0, 0, 0, 0]), on = (x) => x != null && x >> k & 1; l[0]++; if (on(M[0])) l[1]++; if (on(M[1])) l[2]++; if (M[2] != null) l[3]++; if (on(M[2])) l[4]++; if (M[3] != null) l[5]++; if (on(M[3])) l[6]++; if (on(M[3]) || on(M[4])) l[7]++; }); }
}
let oldV = null; try { oldV = JSON.parse(await readFile('data/match/versions.json', 'utf8')); } catch (e) {}
if (made || done.length < 14 || !(await there('data/match/summary.json')) || !oldV || oldV.scored.join() !== SID || JSON.stringify(oldV.list) !== JSON.stringify(VER.map(({ R, ...v }) => v))) {
  const periods = { 7: {}, 30: {} }, full = [];
  const take = (t, g) => { const h = +g('hours_ahead'), bin = BINS.findIndex((b, i) => h >= b && h < BINS[i + 1]); if (bin < 0 || !(g('metar_cat') in RANK)) return;
    const ap = g('airport'), get = (p, w) => ({ cat: g(p + '_cat'), ceil: num(g(p + '_ceil_ft')), vis: num(g(p + '_vis_sm')), wx: g(p + '_wx'), wind: g(p + '_wind') }), o = get('metar');
    for (const d in periods) { if (t < NOW - d * DAY) continue; const P = periods[d]; count(P, g('model'), bin, ap, get('model'), o); if (g('taf_cat') in RANK && g('taf_ceil_ft') !== undefined) h2h(P, g('model'), bin, ap, get('model'), get('taf'), o, h, g('run'), g('wtaf_cat') in RANK ? get('wtaf') : null); if (g('wtaf_cat') in RANK) count(P, 'wtaf_' + g('model'), bin, ap, { ...get('wtaf'), cats: [g('wtaf_tempo_cat')] }, o);
      // FREEZING PRECIPITATION (FZDZ / FZRA / PL): [hours, METAR had it, forecast said it, both] per source; the TAF counted at the ECMWF hours, its main forecast and any group
      if (o.wx) { const fzc = (src, said) => { if (said == null) return; const l = ((((P.fz ||= {})[src] ||= BINS.slice(1).map(() => ({})))[bin])[ap] ||= [0, 0, 0, 0]), z = o.wx.includes('Z'); l[0]++; if (z) l[1]++; if (said) l[2]++; if (z && said) l[3]++; };
        const m = g('model'), mw = g('model_wx'), ww = g('wtaf_wx'); fzc(m, mw ? mw.includes('Z') : null); fzc('wtaf_' + m, ww ? ww.includes('Z') : null);
        if (m === 'ecmwf' && g('taf_cat') in RANK) { const tw = g('taf_wx'); fzc('taf', tw ? tw.includes('Z') : null); const fa = g('taf_fz_any'); fzc('taf_any', fa === '' || fa == null ? null : fa === '1'); } } if (g('model') !== 'ecmwf') continue; for (const [src, p] of [['taf', 'taf'], ['persistence', 'no_change']]) if (g(p + '_cat') in RANK) count(P, src, bin, ap, { ...get(p), cats: src === 'taf' ? String(g('taf_cats') || g('taf_worst') || '').split(' ') : [] }, o); } }; // the TAF and the persistence at the hours of the ECMWF runs
  let end = 0;
  for (const p of done.slice(-31)) { const d = p.slice(-17, -7), L = gunzipSync(await readFile(p)).toString().trim().split('\n'), at = Object.fromEntries(L[0].split(',').map((h, i) => [h, i])); full.push(d); end = Date.parse(d) + DAY; for (const l of L.slice(1)) { const v = l.split(','), g = (k) => v[at[k]]; take(Date.parse(v[at.time]), g); await takeV(Date.parse(v[at.time]), g); } }
  for (const x of await rows(end || NOW - 3 * DAY, NOW)) { const g = (k) => String(x.v[COL[k]]); take(x.t, g); await takeV(x.t, g); }
  for (const d in periods) { const P = periods[d]; if (P._end) { P.h2hEnd = Object.fromEntries(Object.entries(P._end).map(([m, E]) => { const v = [...E.values()]; return [m, [Math.round(v.reduce((x, y) => x + y, 0) * 10) / 10, v.length]]; })); delete P._end; } }
  await put('data/match/summary.json', JSON.stringify({ made: iso(NOW), rules: LIVE.id, days: full.length, first: full[0] || null, counts: CNT, h2h: H2H, bins: BINS, periods })); console.log('summary.json: made');
  for (const k in VP) { for (const m of Object.values(VP[k].m)) for (const b of m) for (const a in b) b[a] = b[a].map(o => Object.entries(o).flatMap(([x, n]) => [+x, n])); VP[k] = VP[k].m; }
  await put('data/match/versions.json', JSON.stringify({ made: iso(NOW), live: LIVE.id, list: VER.map(({ R, ...v }) => v), scored: SCORED.map(v => v.id), bins: BINS, periods: VP }));
  let old = {}; try { old = JSON.parse(await readFile('data/match/history.json', 'utf8')).days; } catch (e) {} // a version that is no longer scored keeps the days it had
  for (const d in HIST) old[d] = { ...old[d], ...HIST[d] };
  await put('data/match/history.json', JSON.stringify({ counts: ['n', 'cat_ok', 'ceil_ok', 'vis_n', 'vis_ok', 'below_vfr', 'hit', 'said'], days: Object.fromEntries(Object.entries(old).sort()) })); console.log('versions.json: ' + SID);
}
