// Works out a saved model run again with any version of the forecast rules. The versions are listed in rules.json, one file each (rules-ID.mjs).
import { readFile } from 'node:fs/promises';
const rh = (T, Td) => { if (T == null || Td == null) return null; const es = (x) => Math.exp(17.625 * x / (243.04 + x)); return Math.max(0, Math.min(100, 100 * es(Td) / es(T))); };
const each = (a, f) => a ? a.map((x, i) => x == null ? null : f(x, i)) : null;
// the same steps as wxFromTiles() in chart.mjs (wxmap.html), from the raw values that save.mjs kept
function build(a, R) {
  const v = a.raw, n = a.steps.length, kt = v.u10 && v.v10 ? v.u10.map((x, i) => x == null || v.v10[i] == null ? null : Math.hypot(x, v.v10[i])) : null;
  const d = { n, elevM: a.elevM || 0, stepH: a.steps[1] - a.steps[0] };
  d.temperature_2m = v.t2; d.dew_point_2m = v.td2; d.relative_humidity_2m = v.t2 && v.td2 ? v.t2.map((T, i) => rh(T, v.td2[i])) : null;
  d.cloud_cover = v.tcc; d.cloud_cover_low = v.lcc; d.cloud_cover_mid = v.mcc; d.cloud_cover_high = v.hcc; d.precipitation = v.tp; d.snowfall = each(v.sf, x => x * 0.7);
  d.rain = each(v.tp, (x, i) => Math.max(0, x - ((v.sf && v.sf[i]) || 0))); d.wind_speed_10m = kt; d.wind_gusts_10m = v.gust; d.cape = v.cape; d.pressure_msl = v.msl; d.freezing_level_height = null;
  d.temperature_925hPa = v.t925; d.temperature_850hPa = v.t850; d.temperature_700hPa = v.t700; d.geopotential_height_850hPa = v.z850; d.geopotential_height_700hPa = v.z700;
  d.geopotential_height_925hPa = v.z925 || each(v.z850, z => z - 690); d.geopotential_height_500hPa = each(v.z700, z => z + 2570);
  d.relative_humidity_850hPa = v.r850; d.relative_humidity_700hPa = v.r700; d.geopotential_height_1000hPa = v.z1000 || null; d.relative_humidity_1000hPa = v.r1000 || null; d.relative_humidity_925hPa = v.r925 || null; d.tclw = v.tclw || null;
  d.visibility = v.t2 && v.td2 && kt ? v.t2.map((T, i) => { const s = R.visRuleSm(T, v.td2[i], kt[i], v.tp ? v.tp[i] : 0, v.sf ? v.sf[i] : 0, d, i); return s == null ? (v.vis && v.vis[i] != null ? v.vis[i] * 1609.34 : null) : s * 1609.34; }) : each(v.vis, x => x * 1609.34);
  return d;
}
const r = (x, k) => x == null || !isFinite(x) ? null : +x.toFixed(k);
// one airport of a saved run -> category, ceiling ft, visibility SM at every step. obs = the METAR that was there when the run came on the site: { t, ceil, vis, sky }, only for versions with metarBlend(); run = the time of the run
export function forecast(a, R, obs, run) {
  const d = R.ecfProcess(build(a, R)), vis = d.vis || d.ceil.map(() => null);
  if (R.metarBlend && obs) a.steps.forEach((h, i) => { const t = run + h * 3600e3; if (t <= obs.t - d.stepH * 3600e3) return; const b = R.metarBlend(d.ceil[i], vis[i], obs, (t - obs.t) / 3600e3); d.ceil[i] = b.ceil; vis[i] = b.vis; d.cat[i] = R.catOf(b.ceil, b.vis); });
  return { cat: d.cat, ceil: d.ceil.map(x => r(x, 0)), vis: vis.map(x => r(x, 2)) };
}
// rules.json -> [{ id, note, start, state, R }]: oldest first. state "live" = what wxmap.html uses now (the newest one with it), "candidate" = on trial
export async function versions() {
  const l = JSON.parse(await readFile('rules.json', 'utf8')); for (const v of l) { if (!/^[\w.-]+$/.test(v.id)) throw new Error('rules.json: bad id ' + v.id); v.R = await import(`./rules-${v.id}.mjs`); }
  if (!l.some(v => v.state === 'live')) throw new Error('rules.json: no live version'); return l;
}
