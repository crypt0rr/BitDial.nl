# BitDial.nl - Find your frequency. Maximize your bitrate.

BitDial.nl helps listeners find a public lossless radio stream, check its audio specifications and copy the URL into their own player. A visitor should be able to do all three from the home page.

**Recommendation** — Generate a static directory with Astro, publish it on Cloudflare Workers Static Assets and manage the catalog through GitHub pull requests. Use GitHub Actions for validation, deployment and a separate scheduled stream check. No CMS, database, accounts or audio proxy are needed.

## What goes in the directory

The supplied playlists contain **44 unique stream URLs**. All are labelled FLAC. The two smaller playlists match subsets of the largest, including the names and audio labels. The second upload of the eight-stream playlist is identical. These are counts from the files, before any live verification.

| Download                | Selection rule                 | Initial streams |
| ----------------------- | ------------------------------ | --------------: |
| `Lossless-Radio.m3u`    | All published lossless streams |              44 |
| `24-bit-Radio.m3u`      | Exactly 24-bit                 |              19 |
| `24-bit-96-192-kHz.m3u` | 24-bit at either 96 or 192 kHz |               8 |

Keep all 44 in the initial review, including the 25 labelled 16-bit. Use the three selections as both quick filters and downloadable playlists. **All lossless** opens by default. Label the other two **24-bit** and **24-bit · 96/192 kHz** so listeners know exactly what qualifies. EasyRadio is labelled 16-bit / 192 kHz and belongs only in All lossless. The eleven 24-bit / 48 kHz streams belong in the first two lists.

Of the supplied URLs, 37 use HTTPS and seven use HTTP. Preserve the exact schemes, ports, paths and capitalization. Mark HTTP visibly. Replace an address with HTTPS only after confirming the equivalent feed. Keep the Germany-only restriction on Munich Vinyl Radio visible in every view and in playlist titles.

## The listening workflow

1. **Find a station.** Put a compact wordmark, tagline, search box and the three quick filters above the first results. Start with an alphabetical list and a live count. Match names, channel names and genres, ignoring case and accents so `frequence` finds Fréquence 3.
2. **Narrow the results.** Offer genre, country, bit depth and sample rate. Combine different filters with AND and selections within a filter with OR. Show removable selections, a clear-all action and an empty state that explains how to broaden the search. Keep filters in the URL for sharing and back navigation.
3. **Check the details.** Use compact rows on desktop and stacked cards on mobile. Show the station and channel, genre, country, access limits, format, bit depth, sample rate and bitrate. Expand in place for channels, language, source, verification date and station homepage. Distinguish the broadcaster's country from listening restrictions.
4. **Copy the stream.** Always display the full URL as selectable, wrapping text beside a **Copy URL** button. Confirm success accessibly and support manual selection if clipboard access fails. Include a short instruction to paste into a player's “Open network stream” field. Offer **Download M3U** for one stream or a complete preset.
5. **Keep a selection.** Save stations with a star under **My stations**, download any filtered list as one M3U and share it with a link. Store the selection in the browser only, without accounts or server code. Opening a shared list never changes the visitor's own list.
6. **Turn the dial.** Step through the playable stations of the list with **Next** and **Previous** in the player, on a headset or on a lock screen. **Surprise me** picks a random one. The old station plays on until the new one has sound, and stations that do not start are passed. Opening another page of the site does not interrupt the sound either.

For example, choosing **24-bit · 96/192 kHz** and searching **Retro** should leave one result from the supplied data.

> **Radio Club 80 Retro**<br>
> FLAC · 24-bit · 192 kHz · Variable bitrate<br>
> `https://stream.radioclub80.cl:8022/retro80.flac`<br>
> **Copy URL** · **Download M3U** · **Details**

Use a restrained radio-dial motif, one accent color, high contrast and tabular numerals for comparable specifications. Keep the list and URLs readable with JavaScript disabled. Use native controls, visible keyboard focus and a screen-reader announcement for result counts and copy feedback. Browsing, searching and copying must make **zero requests to stream hosts**. Only a listener pressing Play, **Next**, **Previous** or **Surprise me** may start a direct HTTPS stream. Stop disconnects it. Keep copy and download options available for every stream.

## One catalog in Git

Store one JSON file per station or distinct channel in `src/data/stations/`. Group related channels under an optional network name. A station can have multiple stream variants. For example, Radio Paradise Main Mix and Mellow Mix should be independently searchable, while two formats of Main Mix would share a station record.

| Record      | Fields and rules                                                                                                                                                                          |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Station     | Stable slug, display name, optional network, genre tags, country, languages and official website. Allow unknown values during curation.                                                   |
| Stream      | Stable ID, exact public URL, codec, optional container, bit depth, sample rate in integer Hz, channels, bitrate mode and optional kbps value.                                             |
| Access      | Geographic restrictions and a short public note. Keep these separate from the station name.                                                                                               |
| Evidence    | Source reference, whether specifications are supplied, broadcaster-published or measured, and the date of the last verification when available. Record the source of any numeric bitrate. |
| Publication | A per-stream status of `published` or `archived`, with a reason and date for archived entries. Only published streams appear on the site or in downloads.                                 |

**Bitrate needs its own field.** The playlists give sample rate and bit depth. They supply no kbps values or channel counts. [FLAC bitrate varies with the signal](https://xiph.org/flac/faq.html). Show “Variable” by default for FLAC. If a broadcaster supplies a typical rate, label it as such. Show a measured average only with its measurement window and date. The player can show the average of the last ten seconds while somebody listens. Never substitute uncompressed PCM throughput for the stream's bitrate. Use “Unknown” for missing details and avoid inferring a codec from a URL extension, particularly MaXXima's `.ogg` address.

Import the largest M3U once, compare the generated smaller sets against the originals and flag any conflicts. Preserve accents and access notes. Curate missing genres, countries, languages and official sources before enabling those filters.

Let contributors [suggest a station or replacement URL](CONTRIBUTING.md) with a GitHub form or edit one station file in a PR. A maintainer can [check a suggestion](docs/maintenance.md#review-a-stream-suggestion) and review the automatically generated PR. Keep a separate “Report a problem” link for broken streams.

Use [Astro content collections](https://docs.astro.build/en/guides/content-collections/) for schema validation. Generate the HTML, individual downloads and three UTF-8 extended M3U files from the same records and selection functions. Serve playlists as attachments. Keep generated output out of Git. A changed URL should need one edit and update every relevant download.

## Hosting and releases

Choose [Cloudflare Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/get-started/) with an assets-only configuration pointing to `dist/`. [Astro prerenders the site](https://docs.astro.build/en/guides/on-demand-rendering/) at build time. There is no request-time application code. [Cloudflare Pages](https://developers.cloudflare.com/pages/configuration/preview-deployments/) is also a good fit if automatic same-repository PR previews are the priority. Both support [free static asset requests](https://developers.cloudflare.com/workers/static-assets/migration-guides/migrate-from-pages/). Workers lets us keep deployment in the same workflow as validation and leaves the option of a scheduled Worker later.

Use [GitHub Actions with Wrangler](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) as the sole production deployment path. After validation on `main`, deploy the tested build artifact for that commit. Serialize deployments, skip superseded commits and restrict the Cloudflare token to the production job. Bind [`bitdial.nl` as a custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) and redirect `www.bitdial.nl` to it. Smoke-test the home page and downloads after release. Keep the previous known-good deployment available for rollback.

## Checks on every change

Run the same required validation workflow on every pull request and push to `main`, including documentation, Renovate and automated catalog PRs. Avoid path filters that skip the required check. Protect `main` against direct pushes and require a passing result before merge.

| Check              | What must pass                                                                                                                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reproducible build | Clean install with `npm ci`, formatting, lint, type checks, unit tests and a production build. Validate workflow and Renovate configuration too.                                                                                            |
| Catalog            | Validate the entire schema, unique IDs and URLs, supported public HTTP(S) addresses, units, valid tags, access notes and consistent bitrate fields. Reject embedded credentials, control characters and playlist line injection.            |
| Content changes    | Summarize added, changed, archived and removed streams, affected presets and old/new counts in the PR check. Flag an unexpected bulk removal for review.                                                                                    |
| Generated files    | Parse every M3U back in. Compare names, URLs and membership with the catalog and rendered directory. Check internal links, UTF-8 text and exclusion of archived streams. Use 44/19/8 as import fixtures, never permanent production counts. |
| User experience    | Test desktop and mobile layouts, keyboard use, filter combinations, copy success and fallback, downloads, and absence of browser requests to broadcasters before Play. Use local fixtures for stream failure scenarios.                     |

Resolve the newest compatible stable releases at project setup. Start with the [latest supported Node.js LTS](https://nodejs.org/en/about/previous-releases), npm, Astro, TypeScript, Playwright and Wrangler. Prefer plain CSS, a small browser script and Node's built-in test runner for unit tests. Pin the runtime in `.nvmrc` and the package manager in `package.json`, commit `package-lock.json` and pin GitHub Actions by commit SHA with version comments. Document any compatibility exception.

Configure Renovate for [npm packages and lockfile maintenance](https://docs.renovatebot.com/modules/manager/npm/), [GitHub Actions](https://docs.renovatebot.com/modules/manager/github-actions/) and [the Node version file](https://docs.renovatebot.com/modules/manager/nvm/). Group routine updates weekly, handle security updates promptly and review major upgrades separately.

## Detecting broken streams

Keep live availability separate from merge checks. A broadcaster outage should never prevent an unrelated fix from shipping. Run a scheduled GitHub Actions job every six hours at minute 17 UTC, plus a manual run for maintainers. Check only reviewed URLs from `main`. On PRs, report new or changed destinations for review without contacting them from untrusted code.

**Probe conservatively.** Use a bounded GET because a HEAD response alone cannot confirm a stream. Allow at most three redirects and 15 seconds to identify up to 79 bytes of format metadata, with one connection per host and eight overall. Check response status and recognizable media headers, detect HTML error pages returned with HTTP 200, then [check 20 seconds of FLAC audio](docs/maintenance.md#audio-signal-checks) within a 45-second deadline. Keep only diagnostic metadata. Compare FLAC STREAMINFO with the declared codec, bit depth, sample rate, channels and container. Include mismatches and unverified formats in the tracking issue and run summary. Keep format warnings separate from URL failure counts.

Run probes without write credentials. Apply [public address checks](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html) to the initial destination and each redirect, including IPv6 and literal IPs. Connect only to validated addresses, preserve TLS verification and never forward credentials. Pass structured results to a separate, narrowly permissioned reporting job.

| Observation                                                                                         | Action                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First failure                                                                                       | Record the UTC timestamp and reason. Keep the listing unchanged. Retry at the next scheduled run.                                                                                |
| Recovery                                                                                            | Clear the failure streak. Close any pending bot proposal for that URL and record the recovery.                                                                                   |
| Repeated 404 or 410                                                                                 | After at least five consecutive definitive failures spanning at least 96 hours, open or update one PR to archive that stream. Recheck the current URL before proposing the edit. |
| Timeout, TLS or DNS error, 5xx, rate limit, access denial, unexpected content or ambiguous response | Retry. After 24 hours, surface a maintainer review item. Respect retry instructions. Require manual confirmation for regional or runner-specific failures.                       |
| Failures on at least 25% of streams across multiple hosts, or an incomplete run                     | Pause archive proposals, report the monitoring problem and leave failure streaks unchanged. Count widespread failures again after three days.                                    |

Track unresolved failures in one bot-maintained GitHub issue keyed by stream ID and exact URL. Store first and last failure times, last result, consecutive count and any open PR. Reset on URL change. Ignore duplicate runs and treat missing history as a fresh start. Keep this operational history out of the public catalog.

[Scheduled Actions can be delayed or disabled after public repository inactivity](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule), so use elapsed time as well as counts and check the last successful run during maintenance.

Start in report-only mode for two weeks. Once false positives have been reviewed, use a [scoped GitHub App token](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow) so bot PRs trigger normal CI automatically. Include failure evidence and affected downloads. **Never auto-merge removals.** A maintainer can replace the URL, confirm a restriction or approve archiving just the failed variant. If it was the last published variant, hide that station while retaining its history.

## Delivery order

1. **Catalog and validation.** Import the 44 records, reconcile the three playlists, document unknown fields and add tests for duplicates, restrictions and selection boundaries. Establish required CI and Renovate.
2. **Directory and downloads.** Build the searchable page, copy action and exports. Verify the Retro search, the EasyRadio exception, the Germany-only label and manual copy on a phone.
3. **Launch.** Start scheduled checks in report-only mode. Review the first availability report, resolve questionable entries, deploy the validated artifact to Cloudflare and verify the domain, redirects and downloaded playlists in a local player.
4. **Ongoing maintenance.** Review two weeks of monitoring results, simulate failure and recovery, then enable reviewable archive PRs. Keep monitoring advisory if the runner produces unreliable results.
