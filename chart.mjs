// The forecast chart's own code, copied word for word from wxmap.html (2026-12-14a), so what is saved here is exactly what the chart shows.
// If the ceiling, visibility or category rules in wxmap.html change, copy the functions again. The raw model values are saved too,
// so older forecasts can always be scored again with newer rules.
export const CHART_VERSION = '2026-12-14a';
const WX_WORLD = ['https://wx.airplot.net/wx/', 'https://airplotnet-collab.github.io/airplot/wx/'];
const WX_9KM = 'https://wx.airplot.net/wx9/';
const WX_RDPS = 'https://rdps.orangecore.net/wx/';
let model = 'ecmwf';
export const setModel = (m) => { model = m; };
export const isRdps = (meta) => meta._base === WX_RDPS;
const mdlR = () => model === 'rdps', mdlProg = () => {}, tSig = (ms) => AbortSignal.timeout(ms);
let wxMetaRP = null, wxNoR = false, wxNo9 = false, rdRun = 0, wxMetaP = null, wxMeta9P = null; const wxTiles = new Map();
export const dropTiles = () => wxTiles.clear();

async function wxGetMeta(base) {
    const r = await fetch(base + 'meta.json?h=' + Math.floor(Date.now() / 600000), { cache: 'no-cache', signal: tSig(8000) }); // (2026-12-06) 8 s limit
    if (!r.ok) throw new Error('the model data is not available right now (HTTP ' + r.status + ')');
    const m = await r.json(); m._base = base; return m;
}
function wxMetaR() { // the RDPS set, or null
    if (!wxMetaRP) wxMetaRP = wxGetMeta(WX_RDPS).then(m => { rdRun = Date.parse(m.run) || 0; return m; }).catch(e => { console.warn('[rdps]', e.message); return null; });
    return wxMetaRP;
}
function wxMeta() {
    if (!wxMetaP) wxMetaP = (async () => {
        let err = null;
        for (const b of WX_WORLD) { try { return await wxGetMeta(b); } catch (e) { err = e; console.warn('[ecmwf] ' + b + ': ' + e.message); } }
        throw err;
    })().catch(e => { wxMetaP = null; throw e; });
    return wxMetaP;
}
function wxMeta9() { // the 9 km set, or null (then the world set is used everywhere)
    if (!wxMeta9P) wxMeta9P = wxGetMeta(WX_9KM).catch(e => { console.warn('[ecmwf] 9 km:', e.message); return null; });
    return wxMeta9P;
}
async function wxTile(meta, lat0, lon0) {
    const key = meta._base + meta.run + (meta.made || '') + '|' + lat0 + '_' + lon0;
    if (!wxTiles.has(key)) { mdlProg(0, 1); wxTiles.set(key, (async () => {
        const r = await fetch(meta._base + 't/' + lat0 + '_' + lon0 + '.bin?r=' + encodeURIComponent(meta.run + '_' + (meta.made || '')), { signal: tSig(90000) }); // (2026-12-06) 90 s limit (a big tile on a slow phone connection)
        if (!r.ok) throw new Error('model data tile missing (HTTP ' + r.status + ')');
        let buf = await r.arrayBuffer(); const b0 = new Uint8Array(buf, 0, 2);
        if (b0[0] === 0x1f && b0[1] === 0x8b) {
            if (typeof DecompressionStream === 'undefined') throw new Error('this browser is too old to read the model data');
            buf = await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
        }
        const dv = new DataView(buf);
        if (String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)) !== 'APWX') throw new Error('model data tile unreadable');
        const hl = dv.getUint32(4, true), hdr = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl)));
        return { dv, hdr, start: 8 + hl };
    })().catch(e => { wxTiles.delete(key); throw e; }).finally(() => mdlProg(1, 0))); }
    return wxTiles.get(key);
}
async function wxPoint(lat, lon) {
    lon = ((lon + 540) % 360) - 180; lat = Math.max(-89.99, Math.min(89.99, lat));
    const tileOf = (T) => [Math.min(90 - T, Math.floor(lat / T) * T), Math.min(180 - T, Math.floor((lon + 180) / T) * T - 180)];
    // (2026-11-30) RDPS first when the switch says so and it has this tile; a point outside its model area (the square's edge) -> ECMWF
    const mR = mdlR() && !wxNoR ? await wxMetaR() : null;
    if (mR && Array.isArray(mR.tiles)) { const [a, b] = tileOf(mR.tile); if (mR.tiles.includes(a + '_' + b)) {
        try { const P = await wxPointOf(mR, lat, lon, tileOf); if (P.v.t2 && P.v.t2.some(x => x != null)) return P; } catch (e) { console.warn('[rdps] point:', e.message); } } }
    let meta = await wxMeta();
    // 9 km where it has this tile and is the same run as the world set (or newer) - else the world 0.25°
    const m9 = wxNo9 ? null : await wxMeta9();
    if (m9 && Array.isArray(m9.tiles) && Date.parse(m9.run) >= Date.parse(meta.run)) { const [a, b] = tileOf(m9.tile); if (m9.tiles.includes(a + '_' + b)) meta = m9; }
    return wxPointOf(meta, lat, lon, tileOf, m9);
}
async function wxPointOf(meta, lat, lon, tileOf, m9) {
    const T = meta.tile, R = meta.res, N = meta.n, NS = meta.steps.length;
    let [lat0, lon0] = tileOf(T), tl;
    try { tl = await wxTile(meta, lat0, lon0); }
    catch (e) { if (meta === m9) { meta = await wxMeta(); return wxPoint9Off(lat, lon, meta); } throw e; }
    const dv = tl.dv;
    const fy = (lat0 + T - lat) / R, fx = (lon - lon0) / R;
    const r0 = Math.min(N - 2, Math.floor(fy)), c0 = Math.min(N - 2, Math.floor(fx)), wy = fy - r0, wx = fx - c0;
    const SZ = { i1: 1, u1: 1, i2: 2 };
    let off = tl.start; const out = {};
    const rd = (t, p) => t === 'i1' ? dv.getInt8(p) : t === 'u1' ? dv.getUint8(p) : dv.getInt16(p, true);
    meta.vars.forEach(v => {
        const sz = SZ[v.type], arr = [];
        for (let k = 0; k < NS; k++) {
            const cell = (r, c) => { const raw = rd(v.type, off + ((k * N + r) * N + c) * sz); if (raw === v.missing) return null; const x = raw * v.scale; return v.tr === 'sqrt' ? x * x : x + v.offset; };
            const q = [[cell(r0, c0), (1 - wy) * (1 - wx)], [cell(r0, c0 + 1), (1 - wy) * wx], [cell(r0 + 1, c0), wy * (1 - wx)], [cell(r0 + 1, c0 + 1), wy * wx]].filter(p => p[0] != null);
            const w = q.reduce((a, p) => a + p[1], 0);
            arr.push(q.length ? q.reduce((a, p) => a + p[0] * p[1], 0) / (w || 1) : null);
        }
        out[v.name] = arr.some(x => x != null) ? arr : null;
        off += NS * N * N * sz;
    });
    let elevM = 0;
    if (meta.hasElev) { const e = (r, c) => dv.getInt16(off + (r * N + c) * 2, true); elevM = e(r0, c0) * (1 - wy) * (1 - wx) + e(r0, c0 + 1) * (1 - wy) * wx + e(r0 + 1, c0) * wy * (1 - wx) + e(r0 + 1, c0 + 1) * wy * wx; }
    return { meta, v: out, elevM };
}
async function wxPoint9Off(lat, lon) { wxNo9 = true; wxNoR = true; try { return await wxPoint(lat, lon); } finally { wxNo9 = false; wxNoR = false; } }
function visRuleSm(T, Td, wKt, tp, sf) {   // (2026-12-23a, CN) the visibility rule, made from 63,574 model steps against METARs (airplot-check rules-2026-12-23a.mjs)
    if (T == null || Td == null || wKt == null) return null;
    const es = (x) => Math.exp(17.625 * x / (243.04 + x)), rh = 100 * es(Td) / es(T);
    tp = tp || 0; sf = sf || 0;
    const rain = Math.max(0, tp - sf) / 3, snow = sf / 3;   // mm/h of water, the step's 3 h total
    if (snow >= 0.05) return snow >= 2 ? 0.5 : snow >= 1 ? 1 : snow >= 0.5 ? 1.5 : snow >= 0.2 ? 2 : rh >= 95 ? 2 : rh >= 90 ? 4 : 6;   // snow lowers it by itself
    if (rain >= 0.05) return rh >= 95 ? (rain >= 2 ? 2 : 3) : rain >= 4 ? 4 : (rain >= 1 || rh >= 90) ? 6 : 10;   // rain: only with mist (saturated air)
    if (rh >= 97) return wKt < 5 ? 0.5 : 2;
    if (rh >= 94) return wKt < 5 ? 3 : wKt < 10 ? 6 : 4;
    if (rh >= 91) return wKt < 5 ? 6 : wKt < 10 ? 10 : 4;
    return 10;
}
function ecfCalcRh(T, Td) { if (T == null || Td == null) return null; const es = (x) => Math.exp(17.625 * x / (243.04 + x)); return Math.max(0, Math.min(100, 100 * es(Td) / es(T))); }
async function wxFromTiles(lat, lon) {
    const P = await wxPoint(lat, lon), { meta, v } = P, run = Date.parse(meta.run);
    if (!run) throw new Error('model data has no run time');
    const n = meta.steps.length, map = (a, f) => a ? a.map(x => x == null ? null : f(x)) : null;
    const spd = (u, w) => u && w ? u.map((x, i) => x == null || w[i] == null ? null : Math.hypot(x, w[i])) : null;
    const dir = (u, w) => u && w ? u.map((x, i) => x == null || w[i] == null ? null : (Math.atan2(-x, -w[i]) * 180 / Math.PI + 360) % 360) : null; // where it blows FROM
    const t0 = new Date(run);
    const tzName = (() => { try { return new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' }).formatToParts(t0).find(p => p.type === 'timeZoneName').value; } catch (e) { return ''; } })();
    const d = { model: meta.model === 'RDPS' ? 'RDPS' : 'ECMWF', src: 'tiles', visEst: meta.vis === 'estimated', res: meta.res, t: meta.steps.map(h => run + h * 3600e3), off: -t0.getTimezoneOffset() * 60000, tz: tzName, tzYours: true, elevM: P.elevM, n, stepH: meta.steps[1] - meta.steps[0], run, made: Date.parse(meta.made) || null, gfs: Date.parse(meta.gfs) || null };
    d.temperature_2m = v.t2; d.dew_point_2m = v.td2;
    d.relative_humidity_2m = v.t2 && v.td2 ? v.t2.map((T, i) => ecfCalcRh(T, v.td2[i])) : null;
    d.cloud_cover = v.tcc; d.cloud_cover_low = v.lcc; d.cloud_cover_mid = v.mcc; d.cloud_cover_high = v.hcc;
    d.precipitation = v.tp; d.snowfall = map(v.sf, x => x * 0.7); // the chart turns snowfall (cm) back into water (÷0.7)
    d.rain = v.tp ? v.tp.map((x, i) => x == null ? null : Math.max(0, x - ((v.sf && v.sf[i]) || 0))) : null;
    // (2026-11-16, CN) the tiles' visibility is worked out at each grid point; mixing 4 grid points (2 in fog at ½ SM,
    // 2 clear at 10) gave "6+" right where the humidity read 97 %. So here it is worked out again with the same rules
    // (wxtiles/vis_rules.py) from this spot's own (mixed) temperature, dew point, wind and precipitation - it then
    // always agrees with the humidity shown.
    d.visibility = meta.vis === 'estimated' && v.t2 && v.td2 && v.u10 && v.v10
        ? v.t2.map((T, i) => { const s = visRuleSm(T, v.td2[i], v.u10[i] == null || v.v10[i] == null ? null : Math.hypot(v.u10[i], v.v10[i]), v.tp ? v.tp[i] : 0, v.sf ? v.sf[i] : 0); return s == null ? (v.vis && v.vis[i] != null ? v.vis[i] * 1609.34 : null) : s * 1609.34; })
        : map(v.vis, x => x * 1609.34);
    d.wind_speed_10m = spd(v.u10, v.v10); d.wind_direction_10m = dir(v.u10, v.v10); d.wind_gusts_10m = v.gust;
    d.cape = v.cape; d.pressure_msl = v.msl; d.freezing_level_height = null;
    d.temperature_925hPa = v.t925; d.temperature_850hPa = v.t850; d.temperature_700hPa = v.t700; d.temperature_500hPa = v.t500;
    d.geopotential_height_850hPa = v.z850; d.geopotential_height_700hPa = v.z700;
    d.geopotential_height_925hPa = map(v.z850, z => z - 690); d.geopotential_height_500hPa = map(v.z700, z => z + 2570); // standard spacing from the levels we have
    d.relative_humidity_850hPa = v.r850; d.relative_humidity_700hPa = v.r700;
    // (2026-11-16) the lowest levels for the ceiling estimate (tiles from 16 Nov on): real heights, humidity, cloud water
    if (v.z925) d.geopotential_height_925hPa = v.z925;
    d.geopotential_height_1000hPa = v.z1000 || null; d.relative_humidity_1000hPa = v.r1000 || null; d.relative_humidity_925hPa = v.r925 || null; d.tclw = v.tclw || null;
    d.wind_speed_850hPa = spd(v.u850, v.v850); d.wind_direction_850hPa = dir(v.u850, v.v850);
    d.wind_speed_700hPa = spd(v.u700, v.v700); d.wind_direction_700hPa = dir(v.u700, v.v700);
    return d;
}
function catOf(ceil, vis) {
    const c = (ceil === null || ceil === undefined || ceil === Infinity) ? 99999 : ceil, v = (vis === null || vis === undefined) ? 99 : vis;
    if (c < 500 || v < 1) return 'LIFR'; if (c < 1000 || v < 3) return 'IFR'; if (c <= 3000 || v <= 5) return 'MVFR'; return 'VFR';
}
function ecfProcess(d) {
    if (!d.temperature_2m) throw new Error('no forecast for this spot');
    const n = d.n;
    const elevFt = (d.elevM || 0) * 3.28084;
    const at = (k, i) => (d[k] ? d[k][i] : null);
    // freezing level (ft ASL): the model's, else where the temperature crosses 0 °C going up the levels
    const fzlAsl = [], ceil = [], vis = [], cat = [], ice = [];
    for (let i = 0; i < n; i++) {
        let f = at('freezing_level_height', i);
        if (f != null) f *= 3.28084;
        else {
            const lv = [[d.elevM || 0, at('temperature_2m', i)], [at('geopotential_height_925hPa', i), at('temperature_925hPa', i)], [at('geopotential_height_850hPa', i), at('temperature_850hPa', i)], [at('geopotential_height_700hPa', i), at('temperature_700hPa', i)], [at('geopotential_height_500hPa', i), at('temperature_500hPa', i)]]
                .filter(([z, t]) => z != null && t != null && z >= (d.elevM || 0) - 1).sort((a, b) => a[0] - b[0]);
            f = null;
            if (lv.length && lv[0][1] <= 0) f = lv[0][0] * 3.28084;
            else for (let k = 1; k < lv.length; k++) if (lv[k - 1][1] > 0 && lv[k][1] <= 0) { const [z0, t0] = lv[k - 1], [z1, t1] = lv[k]; f = (z0 + (z1 - z0) * t0 / (t0 - t1)) * 3.28084; break; }
        }
        fzlAsl.push(f);
        // ceiling estimate (ECMWF open data has no cloud base). (2026-11-16, CN) checked against 484 METARs
        // (wxtiles/check_ceil.py): ceiling < 1000 ft CSI 0.26 -> 0.37, <= 3000 ft 0.50 -> 0.60, category right 61 -> 69 %:
        //   2 m RH >= 96 %                  -> fog / very low stratus: base = spread x 400 ft (100 ft at least)
        //   low cloud >= 40 %               -> the lowest level with RH >= 93 % - the 2 m air, 1000, 925, 850, 700 hPa (700: 2026-11-22, high ground such as YYC) - its
        //                                      height interpolated between the levels by the humidity (2 m: spread x 400 ft)
        //   (no humidity aloft in the data: the old rule, low cloud >= 60 % -> spread x 400 ft)
        //   mid cloud >= 60 %               -> at least ~6,500 ft
        const T = at('temperature_2m', i), Td = at('dew_point_2m', i), lo = at('cloud_cover_low', i), mid = at('cloud_cover_mid', i);
        const base = (T != null && Td != null) ? Math.max(100, (T - Td) * 400) : null;
        const esC = (x) => Math.exp(17.625 * x / (243.04 + x)), rh2 = base != null ? 100 * esC(Td) / esC(T) : null;
        const aloft = [[1000, 'relative_humidity_1000hPa', 'geopotential_height_1000hPa'], [925, 'relative_humidity_925hPa', 'geopotential_height_925hPa'], [850, 'relative_humidity_850hPa', 'geopotential_height_850hPa'], [700, 'relative_humidity_700hPa', 'geopotential_height_700hPa']]
            .map(([p, rk, zk]) => [at(zk, i), at(rk, i)]).filter(([z, r]) => z != null && r != null).map(([z, r]) => [(z - (d.elevM || 0)) * 3.28084, r]).filter(([h]) => h > 50);
        const hasLow = d.relative_humidity_1000hPa || d.relative_humidity_925hPa;
        let c = null;
        if (rh2 != null && rh2 >= 96) c = Math.min(base, 6500);
        else if (hasLow && lo != null && lo >= 40 && rh2 != null) {
            const lv = [[0, rh2]].concat(aloft).sort((a, b) => a[0] - b[0]);
            if (rh2 >= 93) c = base;   // nearly saturated at the ground already: the spread
            for (let k = 1; k < lv.length && c == null; k++) if (lv[k][1] >= 93) { const [h0, r0] = lv[k - 1], [h1, r1] = lv[k]; c = Math.max(100, h0 + (93 - r0) / Math.max(1e-6, r1 - r0) * (h1 - h0)); }
            if (c != null) c = Math.min(c, 6500);
        } else if (!hasLow && lo != null && lo >= 60 && base != null) c = Math.min(base, 6500);
        if (c == null && mid != null && mid >= 60) c = Math.max(base || 0, 6500);
        ceil.push(c);
        const vm = at('visibility', i); vis.push(vm == null ? null : vm / 1609.34);
        cat.push(catOf(c, vm == null ? null : vm / 1609.34));
        // icing possible: a cloud layer (>= 50 %) at a level between 0 and -20 °C with RH >= 80 %
        const icy = (cc, t, rh) => cc != null && cc >= 50 && t != null && t <= 0 && t >= -20 && (rh == null || rh >= 80);
        ice.push({ low: icy(lo, at('temperature_850hPa', i) ?? T, at('relative_humidity_850hPa', i)), mid: icy(mid, at('temperature_700hPa', i), at('relative_humidity_700hPa', i)) });
    }
    d.fzlAgl = fzlAsl.map(f => f == null ? null : Math.max(0, f - elevFt)); d.fzlAsl = fzlAsl;
    d.ceil = ceil; d.vis = d.visibility ? vis : null; d.cat = cat; d.ice = ice; d.elevFt = elevFt;
    return d;
}
export { wxMeta, wxMeta9, wxMetaR, wxPoint, wxFromTiles, ecfProcess, catOf };
