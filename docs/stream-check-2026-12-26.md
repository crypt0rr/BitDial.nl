# BitDial stream check · 26 December 2026

**At 17:41–17:45 UTC, 41 of the 44 supplied URLs returned FLAC format metadata matching their advertised bit depth and sample rate.** All 41 reported two channels. Of these, 39 carried FLAC in Ogg and two used native FLAC. No confirmed format mismatches were found. Three streams could not be verified directly.

## Follow-up at 21:32 UTC

A local run of the scheduled checker returned **38 matches, one format mismatch and five endpoints without a verifiable format**. The seven changed results were checked again independently.

- RadioTEDU Classic and Jazz had recovered. Both returned stereo Ogg FLAC at 24-bit / 48 kHz. This confirms their encoded output. The resolution of the original audio remains unknown.
- Radio Club 80 Clásicos returned stereo Ogg FLAC at 16-bit / 44.1 kHz on both attempts. It had matched the supplied 24-bit / 192 kHz earlier in the day. Keep the discrepancy visible for review.
- Radio Club 80 Retro, Rock Hits and Trance returned 404. Eurobeat returned 200 with a generic binary content type and no recognizable format header. Munich Vinyl Radio remained restricted.

The table below preserves the first check. No URLs or advertised formats were changed.

## Initial check

- **RadioTEDU Classic and Jazz** returned HTTP 404 on repeated requests during this check. [RadioTEDU’s station directory](https://radiotedu.com/wp-json/radiotedu/v1/stations) advertised both exact lossless URLs, including the spelling `cazz-flac`, and marked both stations offline. Its [technical paper, sections 4.1–4.3](https://radiotedu.com/wp-content/uploads/2026/08/layered-audio-delivery-for-efficient-and-resilient-multi-station-internet-radio-a-case-study-of-radiotedu.pdf) describes a 16-bit, 48 kHz stereo input to the encoders. That raises a question about the 24-bit labels. Check the output headers when service resumes. Keep both records pending a later check.
- **Munich Vinyl Radio** returned HTTP 401 on a metadata request even though HEAD returned 200. Its [official playlist](https://stream.munichvinylradio.de/public/mvr/playlist.pls) includes the exact URL. The [station](https://munichvinylradio.de/) advertises 24-bit FLAC at 192 kHz and [restricts reception to Germany](https://munichvinylradio.de/faq/). The restriction is consistent with the result. A check from Germany is still needed for direct verification.
- **Radio Club 80** initially failed local DNS resolution. All five URLs passed through the local resolver after the filter was updated. Rock Hits and Trance redirect to plain HTTP on ports 9040 and 8050 respectively. The other three remained on HTTPS. Seven more catalog URLs use HTTP directly.
- **Sveriges Radio P2** reported 44.1 kHz in one ICY header and 48 kHz in another. The FLAC format metadata confirmed 24-bit, 48 kHz stereo. **EasyRadio** really did report 16-bit, 192 kHz.

## Evidence

Checks ran between 17:41 and 17:45 UTC. Each row gives the original URL, the HTTP status chain for the final metadata check and the supplied versus observed format. The table uses bits per sample and kHz. A dash means no readable format metadata. The catalog retains all 44 URLs and all original playlist labels.

| Station and supplied URL                                                             | HTTP             | Supplied FLAC     | Observed FLAC     | Container   |
| ------------------------------------------------------------------------------------ | ---------------- | ----------------- | ----------------- | ----------- |
| AIDAradio · `https://cdn05.radio.cloud:8128/AIDA-OMNIA-GAI`                          | 200              | 24-bit / 48 kHz   | 24-bit / 48 kHz   | Ogg         |
| BluesWave Radio · `https://blueswave.radio/flacmd`                                   | 200              | 24-bit / 48 kHz   | 24-bit / 48 kHz   | Ogg         |
| Czech Radio D-dur · `https://amp.cesnet.cz:8443/cro-d-dur.flac`                      | 200              | 16-bit / 48 kHz   | 16-bit / 48 kHz   | Ogg         |
| Czech Radio Jazz · `https://amp.cesnet.cz:8443/cro-jazz.flac`                        | 200              | 16-bit / 48 kHz   | 16-bit / 48 kHz   | Ogg         |
| Czech Radio Vltava · `https://amp.cesnet.cz:8443/cro3.flac`                          | 200              | 16-bit / 48 kHz   | 16-bit / 48 kHz   | Ogg         |
| Czech Radio Wave · `https://amp.cesnet.cz:8443/cro-radio-wave.flac`                  | 200              | 16-bit / 48 kHz   | 16-bit / 48 kHz   | Ogg         |
| EasyRadio · `https://live.easyradio.bg/flac`                                         | 200              | 16-bit / 192 kHz  | 16-bit / 192 kHz  | Ogg         |
| EBSsystems.co Radio 2 · `https://radio.ebssystems.co/radio.flac`                     | 200              | 24-bit / 96 kHz   | 24-bit / 96 kHz   | Ogg         |
| Fréquence 3 Dance · `https://frequence3.net-radio.fr/frequence3dance.flac`           | 200              | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Ogg         |
| Fréquence 3 Gold · `https://frequence3.net-radio.fr/frequence3gold.flac`             | 200              | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Ogg         |
| Fréquence 3 World · `https://frequence3.net-radio.fr/frequence3world.flac`           | 200              | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Ogg         |
| Fréquence 3 · `https://frequence3.net-radio.fr/frequence3.flac`                      | 200              | 16-bit / 48 kHz   | 16-bit / 48 kHz   | Ogg         |
| ISEKOI Ambient · `https://public.isekoi-radio.com/listen/ambient/ambientradio.flac`  | 200              | 16-bit / 48 kHz   | 16-bit / 48 kHz   | Ogg         |
| ISEKOI Chill Zone · `https://public.isekoi-radio.com/listen/chill/radio.flac`        | 200              | 16-bit / 48 kHz   | 16-bit / 48 kHz   | Ogg         |
| JB Radio 2 · `https://mediacp.jb-radio.net:8001/flac`                                | 200              | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Ogg         |
| MaXXima · `https://maxxima.mine.nu/maxx.ogg`                                         | 200              | 24-bit / 48 kHz   | 24-bit / 48 kHz   | Ogg         |
| Munich Vinyl Radio · `https://stream.munichvinylradio.de/listen/mvr/stream192k.flac` | 401              | 24-bit / 192 kHz  | —                 | —           |
| Naim Classical · `http://mscp3.live-streams.nl:8250/class-flac.flac`                 | 200              | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Ogg         |
| Naim Jazz · `http://mscp3.live-streams.nl:8340/jazz-flac.flac`                       | 200              | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Ogg         |
| Naim Radio · `http://mscp3.live-streams.nl:8360/flac.flac`                           | 200              | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Ogg         |
| Radio Bias · `https://admin.biasradio.com/radio/8000/flac`                           | 200              | 24-bit / 48 kHz   | 24-bit / 48 kHz   | Ogg         |
| Radio BluesFlac · `https://streams.radiomast.io/radioblues-flac`                     | 302 → 200        | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Ogg         |
| Radio Calico · `https://stream.radio-calico.com/calico`                              | 200              | 24-bit / 48 kHz   | 24-bit / 48 kHz   | Ogg         |
| Radio Club 80 Clásicos · `https://stream.radioclub80.cl:8002/clasicos80.flac`        | 200              | 24-bit / 192 kHz  | 24-bit / 192 kHz  | Ogg         |
| Radio Club 80 Eurobeat · `https://stream.radioclub80.cl:8032/stream.euro80flac`      | 200              | 24-bit / 96 kHz   | 24-bit / 96 kHz   | Ogg         |
| Radio Club 80 Retro · `https://stream.radioclub80.cl:8022/retro80.flac`              | 200              | 24-bit / 192 kHz  | 24-bit / 192 kHz  | Ogg         |
| Radio Club 80 Rock Hits · `https://stream.radioclub80.cl:9042/live.flac`             | 302 → 200 (HTTP) | 24-bit / 96 kHz   | 24-bit / 96 kHz   | Ogg         |
| Radio Club 80 Trance · `https://stream.radioclub80.cl:8052/trance80.flac`            | 302 → 200 (HTTP) | 24-bit / 192 kHz  | 24-bit / 192 kHz  | Ogg         |
| Radio Paradise Beyond · `https://stream.radioparadise.com/beyond-flacm`              | 200              | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Ogg         |
| Radio Paradise Global Mix · `https://stream.radioparadise.com/global-flacm`          | 200              | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Ogg         |
| Radio Paradise KFAT · `https://stream.radioparadise.com/kfat-flac`                   | 200              | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Ogg         |
| Radio Paradise Main Mix · `https://stream.radioparadise.com/flac`                    | 200              | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Ogg         |
| Radio Paradise Mellow Mix · `https://stream.radioparadise.com/mellow-flac`           | 200              | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Ogg         |
| Radio Paradise Rock Mix · `https://stream.radioparadise.com/rock-flac`               | 200              | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Ogg         |
| Radio Paradise Serenity · `https://stream.radioparadise.com/serenity-flac`           | 200              | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Ogg         |
| RadioTEDU Classic · `https://stream.radiotedu.com/classic-flac`                      | 404              | 24-bit / 48 kHz   | —                 | —           |
| RadioTEDU Jazz · `https://stream.radiotedu.com/cazz-flac`                            | 404              | 24-bit / 48 kHz   | —                 | —           |
| Rondo Classic Klasu Pro · `https://iradio.fi/klasupro.flac`                          | 200              | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Native FLAC |
| Rondo Classic Klasu · `https://iradio.fi/klasu.flac`                                 | 200              | 16-bit / 44.1 kHz | 16-bit / 44.1 kHz | Native FLAC |
| SECTOR Classical · `http://89.223.45.5:8000/nota-flac`                               | 200              | 24-bit / 48 kHz   | 24-bit / 48 kHz   | Ogg         |
| SECTOR Jazz · `http://89.223.45.5:8000/jazz-flac`                                    | 200              | 24-bit / 96 kHz   | 24-bit / 96 kHz   | Ogg         |
| SECTOR Progressive · `http://89.223.45.5:8000/progressive-flac`                      | 200              | 24-bit / 48 kHz   | 24-bit / 48 kHz   | Ogg         |
| SECTOR Terra · `http://89.223.45.5:8000/terra-flac`                                  | 200              | 24-bit / 48 kHz   | 24-bit / 48 kHz   | Ogg         |
| Sveriges Radio P2 · `https://live1.sr.se/p2-flac`                                    | 302 → 200        | 24-bit / 48 kHz   | 24-bit / 48 kHz   | Ogg         |

## Scope of verification

The check followed redirects, validated HTTPS certificates and read only format metadata. Several Icecast servers rejected HEAD requests, and some returned placeholder data for small byte ranges. For those endpoints the format check used the identification header directly. The rate, channel count and bit depth come from [FLAC STREAMINFO](https://www.rfc-editor.org/rfc/rfc9639.html#section-8.2), before the audio frames. No audio was played or saved.

This verifies the encoded output format at check time. It cannot establish the resolution of the original recording, rule out upsampling, prove sustained playback or measure an average bitrate. FLAC remains labelled variable bitrate. The [scheduled monitor](../.github/workflows/monitor.yml) now checks format metadata separately from availability and leaves catalog verification dates unchanged.
