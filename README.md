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
