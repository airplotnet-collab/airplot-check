// Forecast rules, version 2026-12-14a: visibility, ceiling and flight category from the raw model values, word for word from wxmap.html.
// Never change this file after it is used: a new version is a new file, listed in rules.json.
function visRuleSm(T, Td, wKt, tp, sf) {
    if (T == null || Td == null || wKt == null) return null;
    const es = (x) => Math.exp(17.625 * x / (243.04 + x)), rh = 100 * es(Td) / es(T);
    let v = 10;
    if (rh >= 94) v = wKt < 5 ? (rh >= 97 ? 0.25 : 0.5) : wKt < 10 ? 1 : 4;
    else if (rh >= 91 && wKt < 10) v = 4;
    tp = tp || 0; sf = sf || 0;
    const rain = Math.max(0, tp - sf) / 3, snow = sf / 3;
    v = Math.min(v, rain >= 2 ? 3 : rain >= 0.5 ? 5 : 10);
    v = Math.min(v, snow >= 3 ? 1 : snow > 1.5 ? 2 - (snow - 1.5) / 1.5 : snow >= 0.5 ? 5 - (snow - 0.5) * 2 : snow > 0.05 ? 6 : 10);
    return v;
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
export { visRuleSm, catOf, ecfProcess };
