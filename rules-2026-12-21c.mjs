// Forecast rules, version 2026-12-21c: the new ceiling rule of 2026-12-21a, blended with the newest METAR. metarBlend() is word for word from wxmap.html.
export { visRuleSm, catOf, ecfProcess } from './rules-2026-12-21a.mjs';
// The newest METAR leads, then the model takes over: the METAR counts exp(-hours / 36), so about half after a day and a quarter after two days. Averages of the logarithm; no ceiling counts as 10,000 ft.
// (checked against the METARs of 15 - 20 Dec 2026, first 24 h: flight category right 65 -> 74 %)
function metarBlend(c, v, o, hrs) { // c ft or null, v SM or null; o = { ceil, vis, sky } of the METAR (sky false = it says nothing about cloud); hrs since the METAR
    const TOP = 10000, w = Math.exp(-Math.max(0, hrs) / 36), mix = (a, b) => Math.exp(w * Math.log(a) + (1 - w) * Math.log(b));
    const cc = (x) => x == null || x === Infinity ? TOP : Math.min(TOP, Math.max(50, x)), cv = (x) => x >= 6 ? 10 : Math.max(0.1, x);
    if (o.sky) { const x = mix(cc(o.ceil), cc(c)); c = x >= 0.97 * TOP ? null : x; }
    if (o.vis != null && v != null) v = mix(cv(o.vis), Math.min(10, Math.max(0.1, v)));
    return { ceil: c, vis: v };
}
export { metarBlend };
