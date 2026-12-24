// (2026-12-24, CN) One-off helper: find more airports for Model check, spread over the world.
// Reads aviationweather.gov's cache files (every station, the latest METARs and TAFs), keeps airports that sent a METAR in the last
// 3 hours, and picks them evenly (one per area, regions in turn). Writes data/pick/candidates.csv; airports.csv is not touched.
import { gunzipSync } from 'node:zlib';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
const UA = { 'User-Agent': 'airplot-check (airplotnet@gmail.com)' };
const get = async (u) => { const r = await fetch(u, { headers: UA }); if (!r.ok) throw new Error(u + ' HTTP ' + r.status); const b = Buffer.from(await r.arrayBuffer()); return u.endsWith('.gz') ? gunzipSync(b).toString('utf8') : b.toString('utf8'); };
function csv(text) { // aviationweather cache CSV: some lines before the header
  const L = text.split(/\r?\n/), h = L.findIndex(l => /^raw_text,|^station_id,|^raw_text/.test(l) || /station_id/.test(l.split(',').slice(0, 3).join(',')));
  const head = L[h].split(','); const out = [];
  for (const l of L.slice(h + 1)) { if (!l.trim()) continue; const p = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === ',' && !q) { p.push(cur); cur = ''; } else cur += ch; } p.push(cur); const o = {}; head.forEach((k, i) => o[k] = p[i]); out.push(o); }
  return out;
}
const km = (a, b, c, d) => { const r = Math.PI / 180, x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
function region(ic, lat, lon) {
  if (lat < -60) return 'Antarctica';
  const a = ic[0], b = ic.slice(0, 2);
  if (a === 'C') return 'Canada';
  if (a === 'K' || ['PA', 'PF', 'PO', 'PP'].includes(b)) return 'USA';
  if (a === 'M' || a === 'T') return 'Mexico / Central America / Caribbean';
  if (a === 'S') return 'South America';
  if (['FI', 'FS', 'FM', 'FJ'].includes(b) || ['PH', 'PG', 'PK', 'PW', 'PT', 'PM'].includes(b) || a === 'N' && b !== 'NZ' || ['AY', 'AG', 'AN'].includes(b)) return 'Pacific and Indian Ocean islands';
  if (a === 'Y' || b === 'NZ') return 'Australia and New Zealand';
  if (a === 'O' && !['OP', 'OA'].includes(b) || b === 'LL') return 'Middle East';
  if (['H', 'D', 'F', 'G'].includes(a)) return 'Africa';
  if (a === 'E' || a === 'L' || a === 'B' || (a === 'U' && lon < 60)) return 'Europe';
  return 'Asia';
}
const [stTxt, mTxt, tTxt] = await Promise.all(['https://aviationweather.gov/data/cache/stations.cache.json.gz', 'https://aviationweather.gov/data/cache/metars.cache.csv.gz', 'https://aviationweather.gov/data/cache/tafs.cache.xml.gz'].map(get));
const st = new Map(JSON.parse(stTxt).map(s => [s.icaoId || s.id, s]));
const now = Date.now(), metar = new Map();
for (const m of csv(mTxt)) { const t = Date.parse(m.observation_time); if (m.station_id && now - t < 3 * 36e5) metar.set(m.station_id, m); }
const taf = new Set([...tTxt.matchAll(/<station_id>([A-Z0-9]{4})<\/station_id>/g)].map(m => m[1]));
const have = (await readFile('airports.csv', 'utf8')).trim().split('\n').slice(1).map(l => l.split(',')).map(p => ({ icao: p[0], lat: +p[1], lon: +p[2] }));
const haveSet = new Set(have.map(a => a.icao));
const cand = [];
for (const [ic, m] of metar) {
  if (!/^[A-Z]{4}$/.test(ic) || haveSet.has(ic)) continue;
  const s = st.get(ic) || {}; const lat = +(s.lat ?? m.latitude), lon = +(s.lon ?? m.longitude); if (!isFinite(lat) || !isFinite(lon)) continue;
  const elevM = +(s.elev ?? m.elevation_m ?? 0);
  cand.push({ icao: ic, lat, lon, ft: Math.round(elevM * 3.28084), name: String(s.site || ic).replace(/,/g, ' ').replace(/\s+(Arpt|Intl|Airport)$/i, '').trim(), taf: taf.has(ic), pr: +(s.priority ?? 9), region: region(ic, lat, lon), country: s.country || '' });
}
const WANT_TAF = +(process.env.WANT_TAF || 160), WANT_NO = +(process.env.WANT_NO || 60), GAP_TAF = +(process.env.GAP_TAF || 450), GAP_NO = +(process.env.GAP_NO || 350);
const picked = [], placed = have.map(a => ({ lat: a.lat, lon: a.lon }));
function pick(list, want, gap) {
  const byReg = new Map(); for (const c of list) { if (!byReg.has(c.region)) byReg.set(c.region, []); byReg.get(c.region).push(c); }
  for (const l of byReg.values()) l.sort((a, b) => a.pr - b.pr || a.icao.localeCompare(b.icao));
  let n = 0, moved = true; const regs = [...byReg.keys()].sort();
  while (n < want && moved) { moved = false;
    for (const r of regs) { const l = byReg.get(r);
      while (l.length) { const c = l.shift(); if (placed.some(p => km(p.lat, p.lon, c.lat, c.lon) < gap)) continue; picked.push(c); placed.push(c); n++; moved = true; break; }
      if (n >= want) break; } }
}
pick(cand.filter(c => c.taf), WANT_TAF, GAP_TAF);
pick(cand.filter(c => !c.taf), WANT_NO, GAP_NO);
await mkdir('data/pick', { recursive: true });
const lines = picked.map(c => `${c.icao},${c.lat.toFixed(4)},${c.lon.toFixed(4)},${c.ft},${c.name},${c.region},${c.taf ? 'wider coverage' : 'no TAF'}${c.taf ? '' : '; ' + (c.country || '')}`);
await writeFile('data/pick/candidates.csv', 'icao,lat,lon,elev_ft,name,region,why\n' + lines.join('\n') + '\n');
const cnt = {}; picked.forEach(c => { const k = c.region + (c.taf ? '' : ' (no TAF)'); cnt[k] = (cnt[k] || 0) + 1; });
console.log('stations', st.size, 'recent METARs', metar.size, 'TAFs', taf.size, 'candidates', cand.length, 'picked', picked.length); console.log(cnt);
