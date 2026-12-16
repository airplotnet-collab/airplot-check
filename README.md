# Airplot model check

Saves what the Airplot forecast chart says and what the METARs and TAFs report, so the forecasts can be scored later.

- Runs by itself every 3 hours: **Actions > Save forecasts and METARs**. Use **Run workflow** to start it by hand.
- What the last run did: [data/status.json](data/status.json)
- Airports: [airports.csv](airports.csv). Add a line to add one (4-letter ICAO code, latitude, longitude). Nothing else needs to change.

| File | What is in it |
|---|---|
| `data/fc/YEAR/MONTH/ecmwf_RUN.json.gz` | One ECMWF run: category, ceiling (ft), visibility (SM) and wind for each step, and the raw model values |
| `data/fc/YEAR/MONTH/rdps_RUN.json.gz` | The same from RDPS, where it has data |
| `data/metar/YEAR/MONTH/DAY.csv` | Every METAR and SPECI of that UTC day |
| `data/taf/YEAR/MONTH/DAY.csv` | Every TAF issued that UTC day |

`chart.mjs` is the forecast chart's own code, copied from `wxmap.html`. If the ceiling, visibility or category rules change there, copy them here too. The raw values are saved, so older forecasts can be scored again with new rules.

Model data: ECMWF open data (CC BY 4.0), modified; Environment and Climate Change Canada RDPS (Open Government Licence - Canada). Reports: aviationweather.gov (NOAA).
