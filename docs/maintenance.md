# GitHub and Cloudflare

[GitHub Actions](../.github/workflows/validate.yml) builds and tests BitDial, then deploys the validated files to **Cloudflare Workers Static Assets**. [Wrangler](../wrangler.jsonc) creates or updates the Worker named `bitdial` and attaches `bitdial.nl`. Leave Cloudflare's own Git integration disconnected to avoid a second deployment pipeline.

## Prepare for the first release

### 1. Create the production environment in GitHub

1. Open [Settings → Environments](https://github.com/crypt0rr/BitDial.nl/settings/environments), select **New environment**, enter `production` and click **Configure environment**.
2. Under **Deployment branches and tags**, choose **Selected branches and tags**. Add a **Branch** rule for exactly `main`. Leave required environment reviewers off for automatic deployment after PR review. [GitHub environment settings](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
3. Open [Settings → Secrets and variables → Actions → Variables](https://github.com/crypt0rr/BitDial.nl/settings/variables/actions). Add a **repository variable** named `DEPLOY_ENABLED` with value `false`. GitHub checks this before starting the deployment job. Leave it off through the first approved merge.

### 2. Connect Cloudflare

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/), select the account that owns `bitdial.nl`. Confirm the zone is **Active**. Check **DNS → Records** and **Workers & Pages** for an existing site or Worker on that hostname before continuing. The [custom domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) supplies the root DNS record and certificate automatically. Leave the root hostname free for Wrangler.
2. Press **Ctrl+K** or **Cmd+K** and select [Copy account ID](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/). Save it as `CLOUDFLARE_ACCOUNT_ID` under **production → Environment secrets → Add environment secret** in GitHub. The zone ID is a separate value.
3. Open [Cloudflare Account API tokens](https://dash.cloudflare.com/?to=/:account/api-tokens). Choose **Create token → Permission policies → Edit Cloudflare Workers** and name it `BitDial GitHub deploy`. Restrict it to the owning account and the `bitdial.nl` domain. Keep Workers Scripts and Workers Routes edit permissions. BitDial uses no KV or R2 storage. Review the [Workers CI setup](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) before creating the token.
4. Save the token value as a second **production environment secret** named `CLOUDFLARE_API_TOKEN`. Keep credentials out of Git, logs and chat.

### 3. Require validation before merging

1. Open a PR containing the site and workflows. Wait for **Validate and deploy → validate** to pass. The PR job builds the site, runs tests and checks the deployment bundle with `npx wrangler deploy --dry-run`. A skipped **deploy** job is expected.
2. Open [Settings → Branches](https://github.com/crypt0rr/BitDial.nl/settings/branches) and edit the existing `main` protection rule. Keep the PR requirement, enable **Require status checks to pass before merging**, select **validate** from GitHub Actions and save. Leave **deploy** out of the required checks because it only runs on `main`. If the check is missing, verify a [recent successful run](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks).
3. Review the site and approve the release before merging. A PR requirement with zero required approvals allows a solo maintainer to merge their own PR. Require one approval if a second reviewer is available and independent review is desired.

### 4. Publish and verify

1. After the approved merge, confirm validation on `main` is green. When ready to publish, change the [repository variable](https://github.com/crypt0rr/BitDial.nl/settings/variables/actions) `DEPLOY_ENABLED` to `true`. Changing the variable alone does not run a deployment.
2. In [Actions → Validate and deploy](https://github.com/crypt0rr/BitDial.nl/actions/workflows/validate.yml), select **Run workflow**, choose `main` and confirm. [Manual runs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) become available after the workflow is on the default branch.
3. Confirm **validate** and **deploy** both pass. The last step compares the public homepage, sitemap and three playlists with the build and checks the sitemap reference in robots.txt. Verification checks all six paths in parallel. Each failed path gets up to seven attempts with a 15-second timeout per request and delays of 2, 4, 8, 16, 30 and 30 seconds. Retries never redeploy. For persistent mismatches, compare the run’s `site` artifact with the public response and use the logged byte offset, Cloudflare Ray ID, cache status and ETag to investigate. Open [BitDial.nl](https://bitdial.nl/) and try a playlist download. If initial verification fails, check the custom domain and certificate in Cloudflare before retrying. A failed verification can occur after publication.
4. Leave `DEPLOY_ENABLED=true` for subsequent merges. Each push to `main` must pass validation and still be the latest revision at the release check. Set the variable to `false` to pause future deployments. The existing site stays online.

The homepage may contain four [Cloudflare Search for Agents](https://developers.cloudflare.com/ai-search/how-to/search-for-agents/) meta tags. The verifier accepts the original HTML or one exact block anywhere in the head of the homepage. All other homepage bytes, the sitemap and the playlists must match the build. If Cloudflare changes the block, compare the response against the build artifact and review the new tags before updating the verifier and its tests.

### Roll back a release

1. Set `DEPLOY_ENABLED` to `false`. Otherwise the next merge publishes the faulty revision again.
2. In Cloudflare, open **Workers & Pages → bitdial → Deployments**. Open the menu next to the last good version and select **Rollback**. A [version](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) contains all pages and playlists, so no build is needed.
3. Revert the faulty commit through a PR. After the merge, set `DEPLOY_ENABLED` to `true` and run **Validate and deploy** on `main`.

Re-running the workflow of an older release does not publish it. The release check only accepts the latest revision of `main` and reports **Not deployed** for any other.

### Optional www redirect

Once the root site works, configure `www.bitdial.nl` in the same zone. Check for an existing `www` record first. For an unused redirect-only hostname, add a **proxied** A record named `www` pointing to the [placeholder address](https://developers.cloudflare.com/dns/manage-dns-records/how-to/create-dns-records/) `192.0.2.0`.

Under **Rules → Overview → Create rule → Redirect Rule**, use [Cloudflare's wildcard redirect](https://developers.cloudflare.com/rules/url-forwarding/examples/redirect-www-to-root/) with request URL `http*://www.bitdial.nl/*`, target `https://bitdial.nl/${2}`, status **301** and **Preserve query string** enabled. The second wildcard captures the path. Test that `https://www.bitdial.nl/?genre=Jazz` keeps the filter.

## Search discovery

The build generates [the sitemap](https://bitdial.nl/sitemap.xml) from the published catalog. Each station has one page for all its published variants. Archived-only stations disappear from navigation and the sitemap, and their old addresses show the 404 page. Filtered results use the homepage canonical URL. Playlist downloads remain accessible with an `X-Robots-Tag` of `noindex`.

After deployment, check [robots.txt](https://bitdial.nl/robots.txt) for the sitemap link. [Cloudflare may prepend managed directives](https://developers.cloudflare.com/bots/additional-configurations/managed-robots-txt/). Check that search crawlers can access the homepage, station pages and bundled assets.

For indexing reports, verify ownership in [Google Search Console](https://search.google.com/search-console/) and [Bing Webmaster Tools](https://www.bing.com/webmasters/). Submit `https://bitdial.nl/sitemap.xml` once per service and inspect the homepage and a station URL. The [sitemap](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap) updates on each release. Submission helps discovery but does not guarantee indexing.

## Browser security headers

Astro copies [the header rules](../public/_headers) to `dist/_headers`. [Cloudflare Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/headers/) applies them when serving files. The existing deploy workflow publishes them on merge. No new secrets, Worker code or dashboard rules are required. If a future Worker generates responses itself, set the relevant headers in that code too.

| Header                       | Purpose and compatibility                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Content-Security-Policy      | Deny resources by default. Allow local scripts, stylesheets, fonts and images, including flags and artwork. Let the player read HTTPS streams and hand the audio to the browser as a `blob:` address. Block inline scripts and styles, workers, frames, plug-ins, base URL changes and form submissions. The help dialog closes locally. GitHub and station websites are navigation links. |
| Permissions-Policy           | Disable camera, microphone, location, screen capture, payments, USB and clipboard reads. Limit clipboard writes and autoplay permission to this origin. Playback starts with a listener action and resumes after a refresh if the browser allows it.                                                                                                                                       |
| Cross-Origin-Opener-Policy   | Isolate the page from unrelated cross-origin windows. External links need no opener access.                                                                                                                                                                                                                                                                                                |
| Cross-Origin-Resource-Policy | Limit embedding of bundled `/_astro/` assets to the same origin. Keep public playlist downloads available to external players.                                                                                                                                                                                                                                                             |
| X-Frame-Options              | Deny framing alongside CSP `frame-ancestors 'none'`.                                                                                                                                                                                                                                                                                                                                       |
| X-Content-Type-Options       | Keep `nosniff`. Playlists retain the `audio/x-mpegurl` type and attachment disposition.                                                                                                                                                                                                                                                                                                    |
| Referrer-Policy              | Keep `no-referrer` so filters and search terms stay out of requests to other sites.                                                                                                                                                                                                                                                                                                        |

The browser connects directly to HTTPS broadcasters, including redirects and custom ports. For a fast start, [the player](../src/lib/live.ts) reads an Ogg FLAC stream itself and passes the unchanged FLAC frames on in small MP4 fragments. It also shows the artist and title when the station puts them in that stream, and the format, the [bits in use](#bits-in-use) and the average bitrate of the last ten seconds. This needs `https:` in `connect-src` and works for broadcasters that send `Access-Control-Allow-Origin`, which most Icecast servers do. They then receive the site address in the `Origin` header. For other streams, and in Safari versions that play Ogg FLAC, the browser connects itself. When a listener switches, the old station plays on until the new one has sound. **Next**, **Previous** and **Surprise me** give a station 10 seconds to start and pass at most three. [The other pages of the site](../src/lib/pages.ts) open in the same document, so that the station plays on. This uses the [Navigation API](https://developer.mozilla.org/en-US/docs/Web/API/Navigation_API), available from Chrome 105, Firefox 147 and Safari 26.2. Older browsers load each page and stop the station. Every browser does so for the first page after a release that changed the scripts or styles, and then resumes the station if autoplay is allowed. CSP allows no HTTP, except to a local copy of the site. HTTP streams and known HTTP downgrades use external players. Avoid [COEP require-corp](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cross-Origin-Embedder-Policy) because independent stations may omit cross-origin opt-in headers. Review CSP before enabling third-party scripts, analytics or Cloudflare features that inject code.

Cloudflare already redirects HTTP to HTTPS and sends [Strict-Transport-Security](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/http-strict-transport-security/) with `max-age=31536000; includeSubDomains` on the apex and www. Keep HSTS at the zone level and maintain valid TLS on all subdomains. Avoid duplicate header rules or enabling preload as part of this deployment. The www redirect is handled separately at the edge.

Run `npm run validate` to test the built site under Wrangler. After deployment, check the following responses for a single copy of each policy, the playlist attachment headers and the www redirect with its query intact. Astro development mode does not apply the Workers rules.

```sh
curl -fsSI https://bitdial.nl/
curl -fsSI https://bitdial.nl/playlists/Lossless-Radio.m3u
curl -fsSI 'https://www.bitdial.nl/?genre=Jazz'
```

Browsers can reuse the hashed `/_astro/` files for ten minutes, which covers a visit to several pages. Avoid a longer lifetime, `immutable` or `stale-while-revalidate` there. Header rules also apply to 404 responses, so a file that is briefly missing during a release would stay missing in the visitor's browser.

## Configure the GitHub App

The site can deploy without this App. Configure it for automatic review PRs from suggestions or scheduled checks.

1. [Register a GitHub App](https://github.com/settings/apps/new) under the repository owner's account. Choose a unique name, use the repository URL as the homepage, leave callback URLs blank, deselect **Active** under Webhook and choose **Only on this account**. [Registration guide](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app)
2. Under **Repository permissions**, grant **Contents** and **Pull requests** each **Read and write**. Leave other optional permissions off. Create the App, then [install it](https://docs.github.com/en/apps/using-github-apps/installing-your-own-github-app) with **Install App → Only select repositories → BitDial.nl**.
3. On the App's **General** page, copy the **Client ID** into the [repository variable](https://github.com/crypt0rr/BitDial.nl/settings/variables/actions) `MONITOR_APP_CLIENT_ID`. Under **Private keys**, [generate a private key](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/managing-private-keys-for-github-apps). Save the complete PEM text with its header, footer and line breaks in the [repository secret](https://github.com/crypt0rr/BitDial.nl/settings/secrets/actions) `MONITOR_APP_PRIVATE_KEY`.
4. Keep the default Actions token read-only. The workflows request issue permissions per job and use the [App installation token](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow) to open PRs that trigger normal CI. No automatic approval or merge is needed.
5. Keep the App from merging its own PRs, because every merge publishes the site. Under [Settings → Rules → Rulesets](https://github.com/crypt0rr/BitDial.nl/settings/rules), create a branch ruleset for the default branch with only **Restrict updates**. Put just the **Repository admin** role on the bypass list and set it to **Exempt**, so admins can merge as usual. The branch protection of `main` still applies to them: every change needs a PR with a passing `validate`. Collaborators without the admin role cannot merge.

## Enable automation

Enable GitHub Issues and add these [repository variables](https://github.com/crypt0rr/BitDial.nl/settings/variables/actions) one at a time. Unset switches default to off.

- **`SUGGESTIONS_ENABLED=true`** enables [maintainer-approved checks](../.github/workflows/suggestion.yml). Create the [label](https://github.com/crypt0rr/BitDial.nl/labels) `check-stream` first. The App opens a PR when a suggestion passes validation.
- **`MONITOR_ENABLED=true`** enables [scheduled availability and audio checks](../.github/workflows/monitor.yml). Run **Stream availability and audio specifications** manually on `main` once and review the **BitDial stream availability** issue.
- **`FORMAT_PROPOSALS=true`** and **`ARCHIVE_PROPOSALS=true`** independently enable monitor PRs. Both require the monitor and the App. Review the report before enabling either switch.

[Renovate](https://docs.renovatebot.com/getting-started/installing-onboarding/) runs separately. If using the hosted App, grant it access to this repository and keep [the configuration](../renovate.json) in Git. Routine updates and lock file maintenance open on Mondays. Keep that window a full day wide, because the hosted App may [visit the repository only once a day](https://docs.renovatebot.com/mend-hosted/job-scheduling/). Updates of direct npm dependencies wait until a version is three days old, so a compromised release is more likely to be found first. Lock file maintenance does not wait and can bring in newer versions of indirect dependencies.

Security PRs for direct dependencies use the public OSV database and skip both the schedule and the wait. To cover transitive packages too, enable **Dependency graph** and **Dependabot alerts** under [Settings → Advanced Security](https://github.com/crypt0rr/BitDial.nl/settings/security_analysis). Renovate [reads those alerts](https://docs.renovatebot.com/configuration-options/#vulnerabilityalerts) when they are on.

Review the Node version rule when adopting the next LTS major. The TypeScript rule stays at 6 until `@astrojs/check` accepts version 7 as a peer dependency. The SVGO overrides select patched versions of its CSS selector dependencies until upstream adopts them.

## Review a stream suggestion

Enable Issues. GitHub makes [issue templates](https://docs.github.com/en/communities/using-templates-to-encourage-useful-issues-and-pull-requests/configuring-issue-templates-for-your-repository) and [issue event workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#issues) available from the default branch. The form works independently of the optional checker.

1. Review the submitted address against the broadcaster's information. Check for credentials, temporary links, regional restrictions and the correct replacement ID. Apply `check-stream` only after review. Opening or editing an issue alone never starts a request.
2. The checker uses the issue text from the label event. Before contacting a stream, it checks for duplicates and invalid targets. A duplicate URL report identifies the published or archived stream. A naming conflict report identifies which station already uses the name, filename or stream ID. For a distinct channel, add the channel name to **Station name** and reapply the label. It validates public destinations on redirects and checks both FLAC metadata and the [audio signal](#audio-signal-checks). If the format is supported and the audio check passes, it prepares one station JSON change and runs `npm run validate` against it.
3. After validation, a separate job reconstructs the station file from the approved form and measured format. It confirms the file matches the validated edit and checks that `main` and the issue are still current. The App opens a PR from a `bitdial-suggestion/` branch and the checker replies on the issue with the PR number.
4. Review the [catalog fields](../CONTRIBUTING.md#editing-stations), verify the submitted website and metadata, and check restrictions in **Additional details**. The bot never imports this text. The PR says when there is some, so add what listeners need to know as a `note`. Older forms still work. Wait for the PR checks and human approval. The workflow never merges. Merging the PR closes the suggestion issue.

The bot credits the issue opener on new suggestion PRs and commits using their GitHub username and ID-based noreply address. It skips bots and unavailable identities. Keep the repository squash merge default set to include commit details (`COMMIT_MESSAGES`) and retain the contributor’s `Co-authored-by` trailer at the end of the squash commit message. After merging, check the commit on `main` for the contributor’s profile link.

If the issue changes or `main` moves during validation, the checker says so on the issue. Review the latest suggestion and remove and reapply the label. If the site checks fail, the run summary still shows the proposed edit. Closed or unlabeled issues are skipped. A recheck links to any existing open suggestion PR for that issue and preserves reviewer edits. To regenerate from a revised submission, close the old PR first and reapply the label.

With `MONITOR_APP_CLIENT_ID` unset, the checker offers a downloadable patch for 14 days. A configured App with missing credentials reports an error in the workflow.

New stations take their country, genres, network, website and languages from the form. Fields left empty stay unknown. Replacements retain the stream ID, other variants and station details. The check refreshes format and redirect evidence and resets bitrate to variable. The issue's free-form details stay out of generated changes. Additional variants, restricted streams and unsupported formats need a manual decision.

## Reading the scheduled report

The monitor is scheduled to check published URLs from `main` at 00:17, 06:17, 12:17 and 18:17 UTC. GitHub can start a run hours late or drop it, so expect two to four checks a day. Manual runs use the same checks. PR validation uses synthetic fixtures without contacting broadcasters. If a broadcaster answers with an error and `Retry-After`, the monitor skips that stream until then, for up to 24 hours.

The monitor records the scan start time and workflow run ID in the artifact. Streaks use scan time, even if reporting is delayed. Older artifacts and duplicate observations cannot advance the counts. Existing tracking issues gain a timestamp on the next accepted scan. After a revert, the older version ignores state fields and entries it does not know, which restarts only those counts. A version without this rule stops with `Unrecognized key`. In that case, close the tracking issue to start with a new one.

The reporter saves an accepted scan to the tracking issue before attempting PR changes. If App authentication or a PR operation fails, check the failed step and use **Re-run failed jobs** to retry from the same artifact within two days. The reporter checks for existing proposals and can use a fresh branch after a partial write. A retry leaves observation counts unchanged. If the artifact has expired, use the next scheduled check. Do the same if `main` has moved or a newer scan has run. The rerun then passes without changing anything and shows a notice. A merge during a scan does not discard it. The counts are saved, and mentions and PRs wait for the next run without a merge. If the tracking issue itself cannot be saved, check the workflow's issue permissions.

Each scan reads the [FLAC STREAMINFO metadata](https://www.rfc-editor.org/rfc/rfc9639.html#section-8.2) for native FLAC or [Ogg FLAC](https://www.rfc-editor.org/rfc/rfc9639.html#section-10.1). It compares codec, bit depth and sample rate, plus channel count and container when present in the catalog. Only structured observations are saved in the run artifact. The check cannot measure variable bitrate, sustained playback or the resolution of the original recording. The [bits in use](#bits-in-use) only show how much of a format is filled.

The Actions summary and the **BitDial stream availability** issue list four outcomes. GitHub limits the size of an issue, so a very long list continues in the summary only.

- **Matched** means the observed format agrees with all declared fields.
- **Mismatched** lists the expected and observed values for review. A switch to MP3, AAC, Ogg Opus or Vorbis is also flagged.
- **Unverified** means the endpoint returned media headers but the format metadata was missing, unsupported or unreadable. The media type is shown in parentheses.
- **Unavailable or skipped** means availability checks prevented a format check. The tracking issue lists the outcome and its cause, such as `HTTP 503`, `timeout`, `CERT_HAS_EXPIRED` for an expired certificate or `ENOTFOUND` for a missing domain.

A successful check clears a failure streak. The tracking issue marks a stream as **Unstable** when at least 5 of its last 28 checks failed and it is not already listed for review.

Mismatches and unverified formats produce an Actions warning. They never trigger archive proposals or write directly to the catalog. Review differences against the broadcaster’s information before editing the catalog. A clean subsequent check clears the warning in the tracking issue.

Edits to the tracking issue notify nobody. A second issue, **BitDial streams need review**, therefore mentions the repository owner when it opens and in one comment for each stream added later. It lists streams that failed for 24 hours, streams with the same audio fault in three consecutive checks, streams that served another codec than FLAC for 24 hours and a monitoring pause or a large outage of 24 hours. A refusal that matches a restriction in the catalog is left out. The issue closes when no stream qualifies. If you close it yourself, it stays closed until another stream needs review. Proposal PRs mention the owner too.

The **Browser playback changes** section flags successful HTTPS checks when a redirect to HTTP appears or disappears. Some hosts send media players to HTTP but serve browsers over HTTPS, so the check repeats such a request as a browser and only counts a redirect that browsers get too. Verify from another location before updating `redirectsToHttp` in the station file. These advisories leave format counts unchanged and never trigger a PR on their own.

### Audio signal checks

The suggestion and monitor jobs install FFmpeg on the runner. No Cloudflare settings, extra secrets or new GitHub permissions are needed. Both jobs reuse the checked HTTP response, including the original FLAC header. FFmpeg reads only from a pipe with a fixed native FLAC or Ogg demuxer. The probe allows 15 seconds for connection and identification, 45 seconds total per attempt and up to 40 MiB of input. It discards audio after analysis. Only structured results go to the publisher.

For each supported stream, the checker measures 20 seconds of decoded audio. The analysis uses 48 kHz PCM and preserves separate channels. Format verification still uses the source header. The Actions summary reports RMS and peak levels in dBFS and the longest continuous silence. A signal can be music, speech or noise. A passing check cannot establish what is playing or guarantee uninterrupted playback.

- **Silent** means every channel stayed below −60 dBFS for at least 18 consecutive seconds. Very quiet material can trigger a false positive.
- **Stalled** means no data arrived after connection, or the header or sample ended early or timed out.
- **Undecodable** means the decoder received data after the FLAC header but could not produce audio.
- **Unverified** means the format could not be sampled. Review the format warning separately.

A failed audio check gets one more attempt after at least 60 seconds. Scheduled scans batch retries after the first pass, keeping at most eight hosts at once and one request per original host. A suggestion needs a complete sample with a detected signal to open a PR. If a quiet passage caused a warning, check playback independently and reapply `check-stream`.

The first accepted audio scan starts a seven-day observation period for audio archive proposals. Review the levels during this period, particularly for classical and ambient streams. Existing HTTP monitoring continues independently.

After that period, five consecutive confirmed observations of the same fault spanning at least 24 hours qualify for an archive PR under the [existing archive controls](#archive-proposals). Earlier observations count. Recovery, a changed URL, a different failure or more than 36 hours without a check resets the audio streak. Restricted streams stay under manual review. Incomplete scans, widespread outages and audio failures affecting at least a quarter of the catalog pause escalation. No automated removal is merged.

### Bits in use

Some 24-bit streams carry audio of 16 bits or less and fill the rest with zeros. FLAC encoders leave out the lowest bits when they are zero in every sample of a frame, and note how many in the [subframe header](https://www.rfc-editor.org/rfc/rfc9639.html#section-9.2). The [player](../src/lib/live.ts) and the scheduled check read that number from [the same code](../src/lib/ogg-flac.ts), without decoding more audio. The value is the one that holds for most frames, because processing at the station can fill all bits for a moment. Silence does not count. Native FLAC streams have no value, because that format does not tell where a frame begins.

The Actions summary lists the value of each stream. The catalog keeps it in `bitsUsed` for streams of more than 16 bits, and the directory shows it below the format. A difference of one bit is ignored. The value never affects the format, the filters, the playlists or an archive proposal.

Keep the wording neutral. A low value can come from a volume control, an older encoder or a source of CD quality, and a broadcaster may not know. Filled bits do not prove a 24-bit recording either. Dither, resampling and most processing fill them too.

### Format change proposals

With `FORMAT_PROPOSALS=true`, the monitor proposes a change after at least **14 identical observations spanning seven days** with no different reading in between. The first reading starts the clock. Report-only observations count toward the threshold. Unavailable and unreadable responses are skipped. A changed URL, a revised catalog format, a different observation or more than 36 hours without a reading restarts the streak. Incomplete scans and widespread outages pause processing.

Each proposal updates only the affected stream’s supported FLAC fields and verification evidence. The PR lists differences, affected playlists and observation dates. A lasting change of the bits in use follows the same rules and gets a PR of its own. It waits until the catalog lists the right format. Unsupported formats and codec changes stay advisory. If the streak ends, the bot closes its outdated proposal. Closing a PR manually suppresses further proposals for that streak. Normal validation and human review apply before merge.

### Archive proposals

The first archive PR can open 14 days after the tracking issue was created. The issue shows the date. Five consecutive 404/410 checks over at least 96 hours qualify for a proposal after confirmation. A shorter period would often catch stations that are only off air at night. Restricted feeds and ambiguous failures require review. A stream with a recorded restriction that refuses the check is listed as **Restricted** and needs no action. Incomplete scans and widespread failures pause escalation. The tracking issue then shows when the pause began and lists the unavailable streams by host. After three days, failures count again, so that an outage at one or two large broadcasters cannot hold back the other streams. Audio faults on a quarter of the catalog stay out of the counts, because the decoder may cause them. On each complete scan that passes the outage checks, enabled archive automation closes its stale PRs after recovery, URL replacement, a new restriction or a broken HTTP or audio failure streak. This also covers recoveries while proposals were disabled. Deferred checks preserve the previous decision. Closing a proposal manually suppresses it for that streak. Closing the tracking issue resets history and restarts the 14 days. See the [website plan](../PLAN.md) for the selection rules and review policy.
