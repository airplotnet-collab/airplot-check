// TAF Map's own METAR and TAF reading code, copied from wxmap.html (2026-12-14a), so a category here is the category the site shows.
// Changes, at the end of this file: a METAR is cut at its trend (NOSIG / TEMPO / BECMG: what is coming, not what is there now), a TAF's INTER group is read as TEMPO
// (Australia and the Pacific islands), and the T / Q numbers at the end of some TAFs are left out. Also: a TAF's month and year come from the day it was issued (REF), not from today, so old TAFs can be read too.
import { catOf } from './chart.mjs';
let REF = new Date();
const COVER_OKTAS = { FEW: 2, SCT: 4, BKN: 6, OVC: 8, VV: 9 };
const GI_KEY = { wDir: 'wind', wSpd: 'wind', wGust: 'wind', vrb: 'wind', vis: 'vis', cavok: 'vis', ceil: 'ceil', cover: 'ceil', wx: 'wx', nsw: 'wx' };
const WX_RANK = (w) => !w ? 0 : /TS/.test(w) ? 90 : /FZ(RA|DZ)/.test(w) ? 85 : /\+SN|\+RA|GR/.test(w) ? 80 : /(PL|IC|GS)/.test(w) ? 75 : /SN|SG/.test(w) ? 70
    : /\+/.test(w) ? 65 : /RA/.test(w) ? 60 : /DZ/.test(w) ? 50 : /(SS|DS|SQ|FC|PO)/.test(w) ? 55 : /FG/.test(w) ? 45 : /BR/.test(w) ? 30 : /(HZ|FU|VA|DU|SA)/.test(w) ? 20 : 10;
function pick(o, ks) { const r = {}; ks.forEach(k => { r[k] = o[k]; }); return r; }
function ddhhToMs(dd, hh, issueMs) { // a TAF day / hour -> ms, in the month around the issue time
    const ref = new Date(issueMs || Date.now());
    let y = ref.getUTCFullYear(), m = ref.getUTCMonth();
    if (dd < ref.getUTCDate() - 15) m++; else if (dd > ref.getUTCDate() + 15) m--;
    return Date.UTC(y, m, dd, hh); // hh 24 rolls into the next day by itself
}
function worstOf(cands) {
    const P = cands[0], g0 = P.gi || {}, out = { wind: { src: 'P', gi: g0.wind, ...pick(P.e, ['wDir', 'wSpd', 'wGust', 'vrb']) }, vis: { src: 'P', gi: g0.vis, v: P.e.vis }, ceil: { src: 'P', gi: g0.ceil, v: P.e.ceil, cover: P.e.cover, tok: P.e.ceilTok }, wx: { src: 'P', gi: g0.wx, v: P.e.wx }, groups: [] };
    for (const c of cands) {
        const e = c.e;
        if (c.src !== 'P') out.groups.push(c.label);
        const w = (x) => Math.max(x.wSpd || 0, x.wGust || 0);
        const gi = c.gi || {};
        if (e.wSpd !== null && w(e) > w(out.wind)) out.wind = { src: c.src, gi: gi.wind, ...pick(e, ['wDir', 'wSpd', 'wGust', 'vrb']) };
        if (e.vis !== null && (out.vis.v === null || e.vis < out.vis.v - 1e-6)) out.vis = { src: c.src, gi: gi.vis, v: e.vis };
        if (e.ceil !== null && e.ceil !== Infinity && (out.ceil.v === null || out.ceil.v === Infinity || e.ceil < out.ceil.v)) out.ceil = { src: c.src, gi: gi.ceil, v: e.ceil, cover: e.cover, tok: e.ceilTok };
        if (e.wx && WX_RANK(e.wx) > WX_RANK(out.wx.v)) out.wx = { src: c.src, gi: gi.wx, v: e.wx };
    }
    if (out.ceil.cover === null) out.ceil.cover = P.e.cover;
    return out;
}
function parseElems(txt) { // one group's weather: { wDir, wSpd, wGust, vrb, vis (SM), ceil (ft | Infinity), cover, wx, nsw }
    const e = { wDir: null, wSpd: null, wGust: null, vrb: false, vis: null, ceil: null, cover: null, wx: null, nsw: false };
    const toks = txt.replace(/\bT[XN]M?\d+\/\d{4}Z\b/g, '').split(/\s+/).filter(Boolean);
    for (let i = 0; i < toks.length; i++) {
        const t = toks[i];
        let m;
        if ((m = t.match(/^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS)$/))) {
            const k = m[4] === 'MPS' ? 1.94384 : 1;
            e.vrb = m[1] === 'VRB'; e.wDir = e.vrb ? null : +m[1]; e.wSpd = Math.round(+m[2] * k); e.wGust = m[3] ? Math.round(+m[3] * k) : null; continue;
        }
        if (t === 'CAVOK') { e.vis = 6.5; e.ceil = Infinity; e.cover = 0; continue; }
        if ((m = t.match(/^P?(\d+)SM$/))) { e.vis = t.startsWith('P') ? 6.5 : +m[1]; continue; }
        if ((m = t.match(/^(\d+)\/(\d+)SM$/))) { let v = +m[1] / +m[2]; if (i > 0 && /^\d$/.test(toks[i - 1])) v += +toks[i - 1]; e.vis = v; continue; }
        if (/^\d{4}$/.test(t) && !/\//.test(t)) { e.vis = t === '9999' ? 6.5 : +t / 1609.34; continue; }
        if ((m = t.match(/^(FEW|SCT|BKN|OVC|VV)(\d{3})/))) {
            const ft = +m[2] * 100, ok = COVER_OKTAS[m[1]];
            if ((m[1] === 'BKN' || m[1] === 'OVC' || m[1] === 'VV') && (e.ceil === null || ft < e.ceil)) { e.ceil = ft; e.ceilTok = m[1] + m[2]; } // (2026-11-21s) the layer itself, for the map labels
            if (e.cover === null || ok > e.cover) e.cover = ok;
            if (e.ceil === null) e.ceil = Infinity; // clouds given, none a ceiling (yet)
            continue;
        }
        if (/^(SKC|NSC|CLR|NCD)$/.test(t)) { e.ceil = Infinity; e.cover = 0; continue; }
        if (t === 'NSW') { e.nsw = true; continue; }
        if (/^[+-]?(VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?(DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PO|SQ|FC|SS|DS)+$/.test(t) || /^[+-]?TS$/.test(t)) {
            if (/^VC/.test(t)) continue;
            e.wx = e.wx ? e.wx + ' ' + t : t;
        }
    }
    return e;
}
function parseTaf(raw) {
    const text = raw.replace(/\s+/g, ' ').replace(/=\s*$/, '').trim();
    const im = text.match(/\b(\d{2})(\d{2})(\d{2})Z\b/);
    const issueMs = im ? Date.UTC(REF.getUTCFullYear(), REF.getUTCMonth(), +im[1], +im[2], +im[3]) : Date.now();
    const vm = text.match(/\b(\d{2})(\d{2})\/(\d{2})(\d{2})\b/);
    if (!vm) return null;
    const vFrom = ddhhToMs(+vm[1], +vm[2], issueMs), vTo = ddhhToMs(+vm[3], +vm[4], issueMs);
    const body = text.slice(text.indexOf(vm[0]) + vm[0].length).split(/\bRMK\b/)[0];
    const SEP = /\b(FM\d{6}|BECMG \d{4}\/\d{4}|TEMPO \d{4}\/\d{4}|PROB\d{2} TEMPO \d{4}\/\d{4}|PROB\d{2} \d{4}\/\d{4})\b/g;
    const marks = []; let m;
    while ((m = SEP.exec(body))) marks.push({ at: m.index, kw: m[0] });
    const groups = [{ type: 'BASE', from: vFrom, to: vTo, e: parseElems(marks.length ? body.slice(0, marks[0].at) : body), txt: (marks.length ? body.slice(0, marks[0].at) : body).trim() }];
    const head = text.slice(0, text.indexOf(vm[0]) + vm[0].length).trim(), tail = text.slice(text.indexOf(vm[0]) + vm[0].length + body.length).trim(); // (2026-11-13) for the marked TAF text
    marks.forEach((mk, i) => {
        const seg = body.slice(mk.at + mk.kw.length, i + 1 < marks.length ? marks[i + 1].at : body.length);
        let g;
        const fm = mk.kw.match(/^FM(\d{2})(\d{2})(\d{2})/);
        if (fm) g = { type: 'FM', from: ddhhToMs(+fm[1], +fm[2], issueMs) + (+fm[3]) * 60000, to: vTo };
        else {
            const p = mk.kw.match(/(\d{2})(\d{2})\/(\d{2})(\d{2})$/);
            const pr = mk.kw.match(/^PROB(\d{2})/);
            g = { type: mk.kw.startsWith('BECMG') ? 'BECMG' : pr ? 'PROB' + pr[1] : 'TEMPO', from: ddhhToMs(+p[1], +p[2], issueMs), to: ddhhToMs(+p[3], +p[4], issueMs) };
        }
        g.e = parseElems(seg); g.kw = mk.kw; g.txt = seg.trim();
        groups.push(g);
    });
    const amd = /^TAF\s+(AMD|COR)\b|\b(AMD|COR)\s+[A-Z][A-Z0-9]{3}\s+\d{6}Z/.test(text) ? (/\bCOR\b/.test(text.slice(0, 30)) ? 'COR' : 'AMD') : '';
    return { raw: text, issueMs, vFrom, vTo, groups, amd, head, tail };
}
function forecastAt(taf, t) {
    if (!taf || t < taf.vFrom || t >= taf.vTo) return null;
    // (2026-11-13) gi: which group (index in taf.groups) each element came from - so the TAF text can mark
    // the very groups that make the worst case (e.g. "1/2SM" and "VV002")
    let prev = null, prevGi = {}; const cands = [];
    const allGi = (i) => ({ wind: i, vis: i, ceil: i, wx: i });
    taf.groups.forEach((g, gi) => {
        if (g.type === 'BASE') { prev = { ...g.e }; prevGi = allGi(gi); return; }
        if (g.type === 'FM') { if (g.from <= t) { prev = { ...g.e }; prevGi = allGi(gi); } return; }
        if (g.type === 'BECMG' && g.from <= t) {
            const merged = { ...prev }, mGi = { ...prevGi }; Object.keys(g.e).forEach(k => { if (g.e[k] !== null && g.e[k] !== false) { merged[k] = g.e[k]; mGi[GI_KEY[k] || k] = gi; } });
            if (g.e.nsw) { merged.wx = null; mGi.wx = gi; }
            if (t >= g.to) { prev = merged; prevGi = mGi; } else cands.push({ src: 'P', e: merged, gi: mGi });
        }
    });
    if (!prev) return null;
    cands.unshift({ src: 'P', e: prev, gi: prevGi });
    taf.groups.forEach((g, gi) => {
        if (!/^(TEMPO|PROB)/.test(g.type) || t < g.from || t >= g.to) return;
        const merged = { ...prev }, mGi = { ...prevGi }; Object.keys(g.e).forEach(k => { if (g.e[k] !== null && g.e[k] !== false) { merged[k] = g.e[k]; mGi[GI_KEY[k] || k] = gi; } });
        if (g.e.nsw) { merged.wx = null; mGi.wx = gi; }
        cands.push({ src: g.type === 'TEMPO' ? 'T' : 'PROB', label: g.type, e: merged, only: g.e, gi: mGi });
    });
    const out = worstOf(cands);
    out.prev = { vis: prev.vis, ceil: prev.ceil, wx: prev.wx, wDir: prev.wDir, wSpd: prev.wSpd, wGust: prev.wGust, vrb: prev.vrb }; // (2026-12-21) + weather and wind of the main forecast, for the summary
    return out;
}
function parseMetar(raw, st) {
    const all = raw.trim().split(/\s+/);
    const rmkAt = all.indexOf('RMK');
    const parts = rmkAt >= 0 ? all.slice(0, rmkAt) : all, rmk = rmkAt >= 0 ? all.slice(rmkAt).join(' ') : '';
    const d = { icao: st.code, name: st.name, lat: st.lat, lon: st.lon, raw, time: '', vis: null, temp: null, dew: null, slp: null, pressKind: '',
                windDir: null, windSpd: null, windGust: 0, cloudsSorted: [], cloudCover: null, weather: '' };
    const tm = raw.match(/\b(\d{2})(\d{2})(\d{2})Z\b/); if (tm) d.time = tm[1] + '/' + tm[2] + tm[3] + 'Z';
    // wind
    for (const p of parts) {
        const w = p.match(/^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS|KMH)$/);
        if (!w) continue;
        const k = w[4] === 'MPS' ? 1.94384 : w[4] === 'KMH' ? 0.539957 : 1;
        d.windDir = w[1] === 'VRB' ? null : parseInt(w[1]); d.windSpd = Math.round(parseInt(w[2]) * k); d.windGust = w[3] ? Math.round(parseInt(w[3]) * k) : 0;
        if (w[1] === 'VRB') d.vrb = true;
        break;
    }
    // visibility
    if (parts.includes('CAVOK')) d.vis = 6.2;
    const smAt = parts.findIndex(p => /^[PM]?\d+(\/\d+)?SM$/.test(p)); // (2026-11-13) P6SM too (was missed: no visibility)
    if (smAt >= 0) {
        const vp = parts[smAt].replace(/^[PM]/, '').replace(/SM$/, ''); let whole = 0;
        if (smAt > 0 && /^\d+$/.test(parts[smAt - 1])) whole = parseInt(parts[smAt - 1]);
        if (vp.includes('/')) { const [n, q] = vp.split('/').map(Number); d.vis = whole + n / q; } else d.vis = whole + parseFloat(vp);
    } else if (d.vis === null) {
        const vm = parts.slice(2).find(p => /^\d{4}(NDV)?$/.test(p));
        if (vm) d.vis = Math.min(9999, parseInt(vm)) / 1609.34;
    }
    // temp / dew
    for (const p of parts) {
        const t = p.match(/^(M?\d{1,2})\/(M?\d{1,2})?$/);
        if (t) { const v = (s) => s.startsWith('M') ? -parseInt(s.slice(1)) : parseInt(s); d.temp = v(t[1]); d.dew = t[2] ? v(t[2]) : null; break; }
    }
    // pressure: sea-level pressure from RMK SLPxxx when given, else the altimeter / QNH
    const sm = rmk.match(/\bSLP(\d{3})\b/);
    if (sm) { const v = parseInt(sm[1]); d.slp = v >= 500 ? 900 + v / 10 : 1000 + v / 10; d.pressKind = 'SLP'; }
    else {
        const q = parts.find(p => /^Q\d{4}$/.test(p)), a = parts.find(p => /^A\d{4}$/.test(p));
        if (q) { d.slp = parseInt(q.slice(1)); d.pressKind = 'QNH'; }
        else if (a) { d.slp = Math.round(parseInt(a.slice(1)) / 100 * 33.8639 * 10) / 10; d.pressKind = 'QNH'; }
    }
    // clouds
    d.cloudsSorted = parts.filter(p => /^(FEW|SCT|BKN|OVC|VV)(\d{3}|\/\/\/)/.test(p))
        .map(c => { const m = c.match(/\d{3}/); return { code: c, val: m ? parseInt(m[0]) : 999 }; }).sort((a, b) => a.val - b.val);
    const rankOf = (c) => /^VV/.test(c) ? 9 : /^OVC/.test(c) ? 8 : /^BKN/.test(c) ? 6 : /^SCT/.test(c) ? 4 : /^FEW/.test(c) ? 2 : 0;
    if (d.cloudsSorted.length) d.cloudCover = d.cloudsSorted.reduce((m, c) => Math.max(m, rankOf(c.code)), 0);
    else if (parts.some(p => /^(CLR|SKC|NSC|NCD|CAVOK)$/.test(p) || /^NCD/.test(p))) d.cloudCover = 0;
    // present weather
    d.weather = parts.slice(2).filter(p => {
        const s = p.replace(/^[+\-]/, '').replace(/^VC/, '');
        if (/^(RMK|NOSIG|TEMPO|BECMG)$/.test(p)) return false;
        return /^(FZ|SH|BL|TS|MI|PR|BC|DR)?(DZ|RA|SN|SG|IC|PL|GR|GS|UP|FG|BR|HZ|FU|VA|DU|SA|PY|SQ|PO|FC|SS|DS){0,3}$/.test(s) && s.length >= 2 && !/^\d/.test(s)
            && /(DZ|RA|SN|SG|IC|PL|GR|GS|UP|FG|BR|HZ|FU|VA|DU|SA|PY|SQ|PO|FC|SS|DS|TS)/.test(s);
    }).join(' ');
    return d;
}
function metarCeilFt(d) { const s = (d.cloudsSorted || []).find(c => /^(BKN|OVC|VV)/.test(c.code)); return s && s.val < 999 ? s.val * 100 : Infinity; }
function categoryOf(f) { return catOf(f.ceil.v, f.vis.v); }
export const readTaf = (raw, issued) => { REF = new Date(issued); return parseTaf(raw.replace(/\bINTER\b/g, 'TEMPO').replace(/\sT(\sM?\d{2}){2,}\sQ(\s\d{3,4}){2,}/, '')); };
const readMetar = (raw, st) => { const m = raw.match(/^(.*?)\s(?:NOSIG|TEMPO|BECMG)\b.*?(\sRMK\b.*)?$/s); return Object.assign(parseMetar(m ? m[1] + (m[2] || '') : raw, st), { raw }); };
export { forecastAt, readMetar as parseMetar, metarCeilFt, categoryOf };
