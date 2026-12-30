# Contributing to BitDial.nl

## Suggest a stream on GitHub

- **New station** — [open the suggestion form](https://github.com/crypt0rr/BitDial.nl/issues/new?template=stream.yml). Enter the station name and the direct URL you would paste into a music player.
- **Replacement URL** — expand the station on BitDial.nl and choose **Suggest a new URL**. The form fills in the station and stream ID. Paste the new link.
- **Broken stream without a replacement** — choose **Report a problem** in the station details.

Submit one stream per issue. Use permanent, public links and leave out credentials or access tokens. For a new station, fill in any known country code (such as `NL`), genres, network, website and languages. Separate multiple genres or languages with commas. These fields populate the proposed station file. URL replacements keep existing station details.

Use **Additional details** for listening restrictions and notes for reviewers. This text stays on the issue.

You can leave the audio specifications to the reviewer. Once a maintainer [approves the check](docs/maintenance.md#review-a-stream-suggestion), the workflow can open a pull request and link it on your issue. Regional blocks and unfamiliar formats may need manual review. No fork or local setup is required to suggest a stream.

## Editing stations

Copy [an example station](src/data/stations/munich-vinyl-radio.json) to a unique lowercase, hyphenated JSON filename in [the catalog](src/data/stations/). Use one file per channel and one entry in `streams` per variant. Keep the filename stable after publication because it determines the station page URL, for example `/stations/munich-vinyl-radio/`. The [schema and playlist rules](src/lib/catalog.ts) are shared by the build and validation tools.

- Give every station its own name. Add a city, country or channel name if two broadcasters share one.
- Keep stream IDs stable and unique even if the broadcaster changes the URL. Saved stations and shared links refer to them. Publish only public, credential-free HTTP(S) addresses. Keep ports, paths and capitalization intact.
- Use an ISO two-letter country code for the broadcaster and a separate `restriction` for geographical limits. Enter `null` for an unknown country, website or channel count and empty arrays for unknown genres or languages.
- Reuse the spelling of existing genres, languages and networks. Validation rejects variants such as `hip hop` beside `Hip-Hop`, which would become separate filters.
- List the main genre first. It picks the symbol on the station's artwork, such as a piano for classical or a guitar for rock. Channels with the same `network` share a color. The [genre rules](src/lib/cover.ts) use a neutral radio symbol for genres they do not recognize. Do not add station logos, which belong to the broadcasters.
- Use integer Hz and bits per sample. Set `container` to `Ogg`, `Native FLAC`, `MP4`, `CAF` or `WAV`, or leave it out if unknown. For FLAC, use `{"mode":"variable"}` unless a sourced typical or measured bitrate is available. Measured values require kbps, source, measurement duration in seconds and date.
- For streams of more than 16 bits, `bitsUsed` holds the [bits in use](docs/maintenance.md#bits-in-use) and the date of the measurement. The stream check fills it in. Leave it out in a new entry, and remove it when you change the URL or the format.
- A `note` such as `Also known as SECTOR Nota.` or `Formerly known as OpenSky Radio.` makes another name searchable.
- Record where the audio specifications came from in `source`. Use `supplied`, `broadcaster` or `measured`. Add `verified` in YYYY-MM-DD format only after checking the specifications.
- To withdraw a variant, set `status` to `archived` and include `archive` with `date` and `reason`. The build omits archived entries. To republish, set `status` back to `published` and remove `archive`.

The initial catalog comes from the supplied Lossless-Radio playlist. Genre and country tags are editorial metadata. Some examples of station references are [BluesWave](https://blueswave.radio/fm223/radiochannel/blueswave-radio-flac/), [RadioTEDU](https://radiotedu.com/en/), [Radio Club 80](https://stations.radioclub80.cl/) and [Radio Calico](https://www.radio-calico.com/radio-calico/). The [26 December 2026 format checks](docs/stream-check-2026-12-26.md) document both the original observations and later changes. The expanded details show the format source, verification date and known access limits. Recheck the format and any HTTP redirects when changing a URL. Clear stale verification dates and redirect flags until confirmed.

## Test a pull request

After [local setup](README.md#run-locally), install FFmpeg with your package manager and make sure `ffmpeg` is on your PATH. Audio tests generate synthetic signals locally. Install Chromium once and run the checks from the repository root.

```sh
npx playwright install chromium
npm run validate
```

Validation covers formatting, lint, type checks, unit tests, the static build and Chromium tests against local Wrangler. It works without a Cloudflare login or access to stream hosts. Pull requests that change more than a proposed station also run the browser tests in Firefox and WebKit. To repeat that, install the engine with `npx playwright install firefox` and run `npx playwright test --project=firefox`. Firefox needs a sound output for the playback tests. Run `npm run format` to apply formatting. The build generates the site and playlists in `dist/`.

For a quick manual check, open [the local directory](http://localhost:4321/), press **/** to search, and try the [Retro filter](http://localhost:4321/?preset=hi&q=retro) or [jazz stations](http://localhost:4321/?genre=Jazz). Check that copying a URL, saving with the star and downloading an M3U work for your station.
