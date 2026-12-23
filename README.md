# Airplot model check

Saves what the Airplot forecast chart says and what the METARs and TAFs report, so the forecasts can be scored later. It also puts them side by side.

**The page: https://airplotnet-collab.github.io/airplot-check/** - a summary first (% right for flight category, ceiling, visibility, weather and wind: ECMWF, RDPS, TAF and the Persistence fcst), a world map with the same numbers (global, continent, region, country, airport). Tap a place on the map to see what was wrong there and why, and to download the list of misses, the last 24 hours as a grid, charts for each airport, and how the error grows with the forecast hour.

The same as a table: [data/match/latest.csv](data/match/latest.csv), the last 24 hours, model next to METAR and TAF.

- Runs by itself every 3 hours: **Actions > Save forecasts and METARs**. Use **Run workflow** to start it by hand.
- What the last run did: [data/status.json](data/status.json)
- Airports: [airports.csv](airports.csv). 128, in 11 regions, at least 5 on every continent. Add a line to add one (4-letter ICAO code, latitude, longitude, elevation, name, region, reason). Nothing else needs to change: the next run reads the newest forecast again for the new ones.

| File | What is in it |
|---|---|
| `data/fc/YEAR/MONTH/ecmwf_RUN.json.gz` | One ECMWF run: category, ceiling (ft), visibility (SM) and wind for each step, and the raw model values |
| `data/fc/YEAR/MONTH/rdps_RUN.json.gz` | The same from RDPS, where it has data |
| `data/metar/YEAR/MONTH/DAY.csv` | Every METAR and SPECI of that UTC day |
| `data/taf/YEAR/MONTH/DAY.csv` | Every TAF issued that UTC day |
| `data/match/latest.csv` | Last 24 hours: for each airport and hour, what the chart was showing at that time |
| `data/match/YEAR/MONTH/DAY.csv.gz` | One complete day, every run that forecast it: for the scores |
| `data/match/summary.json` | The counts behind the Summary page: the last 7 and 30 days |
| `data/match/versions.json`, `history.json` | Every version of the forecast rules, scored on the same forecasts, and day by day |
| `data/match/chart.json`, `data/match/score.json` | What the page draws |

In the match files:

- **match**: `yes`, `too low` (the model was worse than it really was) or `too high` (the weather was worse than the model said).
- **hours_ahead** counts from when the run was on the site. Below 0 means that hour had already passed when people could see it: leave those out of any score.
- **taf_cat / taf_worst**: the newest TAF issued before the run was on the site, its main forecast and its worst case.
- **no_change_...**: the **Persistence fcst**: the weather stays as it was when the run came on the site.
- **model_wx, metar_wx, taf_wx, no_change_wx**: what fell in the 3 hours up to that time: `dry`, `R` rain or drizzle, `S` snow, `Z` freezing rain, freezing drizzle or ice pellets, `U` something the station could not name. The model has precipitation from 0.3 mm in the step.

What counts as right in the summary: the same flight category; ceiling and visibility each in the same category range; the same kind of weather; wind speed within 5 kt and direction within 30 degrees. `summary.json` splits the hours ahead at 6, 12, 24 and 48.

How the errors are counted: no ceiling, or one above 6,500 ft, counts as 6,500 ft, and only hours when the model or the METAR had a ceiling below 5,000 ft are used. Visibility above 6 SM counts as 6, and only hours when one of the two was below 6 SM are used.

## Changing the forecast rules

`rules.json` lists every version, oldest first. Each has its own file, `rules-ID.mjs` (visibility, ceiling and category from the raw model values). Never change a file that was used: add a new one.

1. A new idea: upload its file and add it to `rules.json` with `"state": "candidate"`. The next run scores it on all the saved days, beside the live one. The site does not change.
2. It is better: change `wxmap.html`, and set its state to `"live"`. The next run makes the last 31 days again with it. Every score on the page is then of the new version.
3. It is worse: leave it out of the site and set its state to `"off"`.

The newest version with `"live"` is the one that counts. `start` is when the version was made: "Since the update" only counts model runs that came later. `node match.mjs all` makes every saved day again, also the ones older than 31 days.

`read.mjs` is TAF Map's own METAR and TAF reading code, copied from `wxmap.html`, with these changes: the weather and wind of a TAF's main forecast are read too, the trend at the end of a METAR (TEMPO, BECMG) is not read as the weather now, INTER in a TAF is read like TEMPO, and the T / Q numbers at the end of some TAFs are left out.

The model does not know about smoke, dust or smog. Where the visibility is often low because of them (Delhi, Mumbai, Dhaka, Dubai, Tehran, West Africa), expect misses that are not the ceiling or fog rules' fault.

`chart.mjs` is the forecast chart's own code, copied from `wxmap.html`. If the ceiling, visibility or category rules change there, copy them here too. The raw values are saved, so older forecasts can be scored again with new rules.

Model data: ECMWF open data (CC BY 4.0), modified; Environment and Climate Change Canada RDPS (Open Government Licence - Canada). Reports: aviationweather.gov (NOAA).

## For the next update (notes for Claude, or anyone who works on this)

**Start here:** read this file, `rules.json`, the live `rules-ID.mjs`, `rules.mjs` and `match.mjs`. The repo is public: https://github.com/airplotnet-collab/airplot-check

**Two different jobs**
- *A new forecast rule* (ceiling, visibility, category): only a new `rules-ID.mjs` and `rules.json` change. `match.mjs` and `index.html` stay as they are.
- *A new way of scoring* (what counts as right): change `count()` and `takeV()` in `match.mjs`, `judge()` in `index.html`, and the texts "What counts as right" here and on the page. All of them must agree. The numbers before and after such a change cannot be compared, so say so.

**How to make a new rule**
1. Find the biggest misses first: the map on the page, tap Global, "What was wrong"; or read `data/match/YEAR/MONTH/DAY.csv.gz`.
2. The raw model values are in `data/fc` (`raw` for every airport and step). Join them with the METAR columns of the day files by model, run, airport and hour.
3. Design the rule on some days and test it on other days. Change one thing at a time. Keep it simple.
4. Compare ceiling, visibility, flight category, bad weather caught and false alarms, for ECMWF and RDPS, by region. A rule that raises the % but catches less bad weather is not better.
5. Copy the live rules file, change it, name it `rules-YYYY-MM-DDa.mjs`, and add it to `rules.json` as a candidate, with `start` = the time it was made.
6. Run `node match.mjs` on a copy of the repo and open the Rules page, before it is uploaded.
7. Judge it with "Since the update" after 2 to 4 weeks. Only then make it live.

**When it goes live:** put the same functions (`visRuleSm`, `ecfProcess`, `catOf`) in `wxmap.html` and in `chart.mjs` with the new version date, and set the state to `"live"`. `wxmap.html` is in the Airplot site, not in this repo: ask for the newest file first. The GFA (`aviationwx.js`) has its own rules and is not scored here.

**Blending with the METAR:** a rules file can also export `metarBlend()`. `match.mjs` then gives it the newest METAR from the time the run came on the site, never a later one. In `wxmap.html` it is used in the airport forecast chart (switch in the chart's Settings, on by default), with the newest METAR when the page is opened, so it can do a little better there. The GFA and a spot without an airport are not blended.

**State on 23 Dec 2026:** live 2026-12-23a (a new visibility rule, made from 63,574 model steps against the METARs of 15 - 22 Dec: far less fog and mist, rain alone no longer lowers the visibility - mist in saturated air does - and snow by its rate; blended with the METAR; wxmap.html 2026-12-23e, and the tiles' vis_rules.py). It was made from the same days it is scored on: judge it with "Since the update". Candidates: 2026-12-21a and 2026-12-21c (the new ceiling rule). Before: 2026-12-21b.

**How the owner works:** uploads complete files with the GitHub web page (no local computer), so send whole files and direct links, and say if the workflow must be run. On / off controls are green switches, and colours are always in steps with a box legend.
