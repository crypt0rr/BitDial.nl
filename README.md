# BitDial.nl

Find your frequency. Maximize your bitrate.

[![Demo of BitDial.nl: search, filter and play lossless radio](docs/demo.gif)](https://bitdial.nl/)

Discover lossless internet radio by genre, country or audio quality. Play supported streams in your browser or use a URL or M3U playlist in your own player. Save your favorite stations without an account and share them with a link.

## Suggest a stream

[Suggest a station on GitHub](https://github.com/crypt0rr/BitDial.nl/issues/new?template=stream.yml) with its name and public stream URL. To replace a link, expand the station on BitDial.nl and choose **Suggest a new URL**.

## Run locally

Use the [project Node.js version](.nvmrc) and [npm version](package.json), then run

```sh
npm ci --ignore-scripts
npm run dev
```

Open [localhost:4321](http://localhost:4321/).

See [Contributing](CONTRIBUTING.md) for catalog edits and tests, or [Maintenance](docs/maintenance.md) for automation and deployment.

BitDial.nl is licensed under the [MIT License](LICENSE).
