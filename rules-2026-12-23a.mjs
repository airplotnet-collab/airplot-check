// Forecast rules, version 2026-12-23a: 2026-12-21b (blended with the newest METAR) with a new visibility rule, word for word from wxmap.html.
// The visibility rule was made from 63,574 model steps (ECMWF and RDPS, 15 - 22 Dec 2026, 128 airports) against the METAR at the same hour:
//   the old rule made far too much fog (2 m RH 94 %+ and calm: 1/2 SM, but 67 % of those hours were over 5 SM) and too low visibility in rain
//   (0.5 mm/h: 5 SM, but rain alone leaves 6+ SM in 74 % of light-rain METARs; the visibility drops in rain only with mist, in saturated air).
// Each case gets the category most of its METARs had, or the worse one when that came at least ~1 time in 3; a "6" or "3" marks a case where the
// next category worse came about 1 time in 4 or 5, so the TAF writer's uncertainty TEMPO can show it.
//   snow (the snow itself lowers the visibility, no mist needed): 0.05-0.2 mm/h (water) 6 SM (4 SM at RH 90 %+, 2 SM at 95 %+), 0.2-0.5 mm/h 2 SM,
//        0.5-1 1 1/2 SM, 1-2 1 SM, 2+ 1/2 SM
//   rain: alone 6+ SM (6 SM from 1 mm/h, 4 SM from 4 mm/h); in saturated air (RH 95 %+) with mist: 3 SM, 2 SM from 2 mm/h
//   no precipitation: RH 97 %+ fog 1/2 SM in calm air (under 5 kt), else mist 2 SM; RH 94-97 % 3 SM calm, 6 SM at 5-10 kt, 4 SM at 10 kt+;
//        RH 91-94 % 6 SM calm, 4 SM at 10 kt+
// (all 63,574 steps, vs the old rule: flight category on visibility alone right 73 -> 78 %; CSI for 5 SM or less 0.21 -> 0.21, under 3 SM 0.14 -> 0.16,
//  under 1 SM 0.11 -> 0.11; how often it says so, against how often it happens: 5 SM or less 1.00 -> 0.64, under 1 SM 2.14 -> 0.89)
import { catOf, ecfProcess } from './rules-2026-12-14a.mjs';
export { metarBlend } from './rules-2026-12-21b.mjs';
function visRuleSm(T, Td, wKt, tp, sf) {
    if (T == null || Td == null || wKt == null) return null;
    const es = (x) => Math.exp(17.625 * x / (243.04 + x)), rh = 100 * es(Td) / es(T);
    tp = tp || 0; sf = sf || 0;
    const rain = Math.max(0, tp - sf) / 3, snow = sf / 3;   // mm/h of water, the step's 3 h total
    if (snow >= 0.05) return snow >= 2 ? 0.5 : snow >= 1 ? 1 : snow >= 0.5 ? 1.5 : snow >= 0.2 ? 2 : rh >= 95 ? 2 : rh >= 90 ? 4 : 6;
    if (rain >= 0.05) return rh >= 95 ? (rain >= 2 ? 2 : 3) : rain >= 4 ? 4 : (rain >= 1 || rh >= 90) ? 6 : 10;
    if (rh >= 97) return wKt < 5 ? 0.5 : 2;
    if (rh >= 94) return wKt < 5 ? 3 : wKt < 10 ? 6 : 4;
    if (rh >= 91) return wKt < 5 ? 6 : wKt < 10 ? 10 : 4;
    return 10;
}
export { visRuleSm, catOf, ecfProcess };
