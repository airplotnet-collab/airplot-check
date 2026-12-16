// Airplot model check, part 1: save what the model said and what the METARs and TAFs reported, so the forecasts can be scored later.
// Runs in GitHub Actions every 3 hours (.github/workflows/save.yml). No packages needed. Try it: node save.mjs
//   data/fc/2026/12/ecmwf_2026121518.json.gz   one model run, all airports: the chart's category, ceiling, visibility and wind, and the raw model values
//   data/fc/2026/12/rdps_2026121518.json.gz    the same from RDPS, where it has data
//   data/metar/2026/12/2026-12-16.csv          every METAR and SPECI of that UTC day: icao,time,report
//   data/taf/2026/12/2026-12-16.csv            every TAF issued that UTC day:         icao,time,report
//   data/status.json                           what the last run did
// Nothing that is already saved is ever replaced by an empty or shorter answer.
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { dirname } from 'node:path';
import * as C from './chart.mjs';

const AWC = 'https://aviationweather.gov/api/data/', UA = { 'User-Agent': 'airplot-model-check (airplotnet@gmail.com)' };
const HOURS = 15;      // METARs: look back further than the 3 h between two runs, so a missed run leaves no hole
const BATCH = 4;       // airports per request (the server limits how many reports one answer holds)
const DIGITS = { z1000: 0, z925: 0, z850: 0, z700: 0, cape: 0, hcc: 0, gust: 0, t925: 1, t850: 1, t700: 1, tcc: 1, lcc: 1, mcc: 1, r1000: 1, r925: 1, r850: 1, r700: 1, msl: 1, u10: 1, v10: 1 }; // decimals kept of the raw values (the others: 2)
const RAW = ['t2','td2','tcc','lcc','mcc','hcc','tp','sf','u10','v10','gust','cape','msl','t925','t850','t700','z1000','z925','z850','z700','r1000','r925','r850','r700','tclw','vis'];
const now = new Date(), status = { at: now.toISOString(), chart: C.CHART_VERSION, saved: [], problems: [] };
const say = (t) => { status.saved.push(t); console.log(t); }, bad = (t) => { status.problems.push(t); console.log('PROBLEM: ' + t); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const airports = (await readFile('airports.csv', 'utf8')).trim().split(/\r?\n/).slice(1).map(l => { const p = l.split(','); return { icao: p[0].trim(), lat: +p[1], lon: +p[2] }; }).filter(a => /^[A-Z0-9]{4}$/.test(a.icao) && isFinite(a.lat) && isFinite(a.lon));

async function put(path, data) { await mkdir(dirname(path), { recursive: true }); await writeFile(path + '.tmp', data); await rename(path + '.tmp', path); } // never a half-written file
async function tryHard(f, n = 3) { for (let i = 1; ; i++) { try { return await f(); } catch (e) { if (i >= n) throw e; await sleep(4000 * i); } } }
const round = (a, k = 2) => a ? a.map(x => x == null || !isFinite(x) ? null : +x.toFixed(k)) : null;

// ---------- the model ----------
async function saveModel(model) {
  C.setModel(model);
  const meta = model === 'rdps' ? await C.wxMetaR() : await tryHard(() => C.wxMeta());
  if (!meta) throw new Error('not available');
  const run = new Date(meta.run); if (isNaN(run)) throw new Error('no run time');
  const tag = run.toISOString().slice(0, 13).replace(/[-T]/g, ''), path = `data/fc/${tag.slice(0, 4)}/${tag.slice(4, 6)}/${model}_${tag}.json.gz`;
  let old = null; try { old = JSON.parse(gunzipSync(await readFile(path))); } catch (e) {}
  const m9 = model === 'ecmwf' ? await C.wxMeta9() : null, has9 = !!(m9 && Date.parse(m9.run) >= +run); // the 9 km set can come later than the world set
  const sameList = old && (old.listed || old.wanted) === airports.length, again = sameList && old.has9 === has9 ? (old.tries || 1) + 1 : 1; // a longer airports.csv: read this run again for the new ones
  if (sameList && (old.has9 || !has9) && (Object.keys(old.airports).length >= old.wanted || again > 3)) { console.log(`${model} ${tag}: already saved`); return; }
  const out = { model, run: run.toISOString(), made: meta.made || null, savedAt: now.toISOString(), chart: C.CHART_VERSION, has9, listed: airports.length, tries: again, wanted: 0, airports: {} };
  const near = (x, T, lo, hi) => Math.min(hi - T, Math.floor((x - lo) / T) * T + lo), inR = (a) => !Array.isArray(meta.tiles) || meta.tiles.includes(near(a.lat, meta.tile, -90, 90) + '_' + near(a.lon, meta.tile, -180, 180));
  for (const a of airports) {
    if (model === 'rdps' && !inR(a)) continue;                            // far outside RDPS: nothing to download
    if (model === 'ecmwf') out.wanted++;
    try {
      const P = await tryHard(() => C.wxPoint(a.lat, a.lon));
      if (model === 'rdps' && !C.isRdps(P.meta)) continue;              // outside RDPS
      if (model === 'rdps') out.wanted++;
      if (Date.parse(P.meta.run) !== +run) throw new Error('another run (' + P.meta.run + ')');
      const d = C.ecfProcess(await C.wxFromTiles(a.lat, a.lon)), raw = {};
      for (const k of RAW) if (P.v[k]) raw[k] = round(P.v[k], DIGITS[k] ?? 2);
      out.airports[a.icao] = { res: P.meta.res, elevM: Math.round(P.elevM), steps: P.meta.steps, cat: d.cat, ceilFt: round(d.ceil, 0), visSm: round(d.vis), dir: round(d.wind_direction_10m, 0), kt: round(d.wind_speed_10m, 1), gust: round(d.wind_gusts_10m, 1), raw };
    } catch (e) { bad(`${model} ${tag} ${a.icao}: ${e.message}`); }
    C.dropTiles();                                                       // a tile is big: one airport at a time
  }
  const n = Object.keys(out.airports).length;
  if (!n) throw new Error('no airport could be read');
  if (old && n < Object.keys(old.airports).length) { bad(`${model} ${tag}: fewer airports than before, the older file is kept`); return; }
  await put(path, gzipSync(JSON.stringify(out), { level: 9 }));
  say(`${model} run ${tag}Z: ${n} airports${has9 ? ', 9 km where there is' : ''}`);
}

// ---------- METARs and TAFs ----------
const clean = (t) => String(t).replace(/\s+/g, ' ').replace(/"/g, "'").trim();
async function addLines(kind, rows) { // rows: [icao, Date, report] -> one file per UTC day, sorted, no doubles
  const days = new Map(); let added = 0;
  for (const [icao, t, txt] of rows) { const d = t.toISOString().slice(0, 10); if (!days.has(d)) days.set(d, []); days.get(d).push(`${icao},${t.toISOString().slice(0, 16)}Z,"${clean(txt)}"`); }
  for (const [d, lines] of days) {
    const path = `data/${kind}/${d.slice(0, 4)}/${d.slice(5, 7)}/${d}.csv`;
    let have = []; try { have = (await readFile(path, 'utf8')).trim().split('\n').slice(1); } catch (e) {}
    const all = new Set(have), before = all.size; lines.forEach(l => all.add(l)); if (all.size === before) continue;
    added += all.size - before; await put(path, 'icao,time,report\n' + [...all].sort().join('\n') + '\n');
  }
  return added;
}
async function reports(kind) {
  const rows = [], seen = new Set();
  for (let i = 0; i < airports.length; i += BATCH) {
    const ids = airports.slice(i, i + BATCH).map(a => a.icao);
    try {
      const list = await tryHard(async () => {
        const r = await fetch(`${AWC}${kind}?ids=${ids.join(',')}&format=json${kind === 'metar' ? '&hours=' + HOURS : ''}`, { headers: UA, signal: AbortSignal.timeout(40000) });
        if (r.status === 204) return [];
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json(); if (!Array.isArray(j)) throw new Error('unexpected answer'); return j;
      });
      for (const m of list) {
        const txt = m.rawOb || m.rawTAF, t = kind === 'metar' ? new Date(m.obsTime * 1000) : new Date(m.issueTime || m.bulletinTime);
        if (txt && ids.includes(m.icaoId) && !isNaN(t) && Math.abs(now - t) < 3 * 864e5) { rows.push([m.icaoId, t, txt]); seen.add(m.icaoId); }
      }
    } catch (e) { bad(`${kind} ${ids.join(' ')}: ${e.message}`); }
    await sleep(700);
  }
  const none = airports.filter(a => !seen.has(a.icao)).map(a => a.icao);
  if (rows.length && none.length) { if (kind === 'metar') bad(`no metar from ${none.join(' ')}`); else say(`no taf from ${none.join(' ')}`); } // a few airfields never send a TAF
  if (!rows.length) throw new Error('nothing came back');
  say(`${kind}: ${await addLines(kind, rows)} new of ${rows.length}`);
}

let failed = 0; const jobs = [['ecmwf', () => saveModel('ecmwf')], ['rdps', () => saveModel('rdps')], ['metar', () => reports('metar')], ['taf', () => reports('taf')]];
for (const [name, f] of jobs) { try { await f(); } catch (e) { failed++; bad(`${name}: ${e.message}`); } }
await put('data/status.json', JSON.stringify(status, null, 1) + '\n');
// GitHub sends an email when a run fails: only when something important is missing (RDPS alone is not)
if (status.problems.some(p => /^(ecmwf|metar|taf):/.test(p))) process.exitCode = 1;
