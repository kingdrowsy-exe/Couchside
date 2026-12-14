# Couchside

![Couchside](build/logo-lockup.svg)

Couchside is an all-in-one media player for Plex, Silo, MediaHub/Emby, and Xtream IPTV, for Windows.

## Install

Download [Couchside-Setup-1.2.0.exe](https://github.com/kingdrowsy-exe/Couchside/releases/download/v1.2/Couchside-Setup-1.2.0.exe) from [Releases](https://github.com/kingdrowsy-exe/Couchside/releases). The installer is unsigned, so Windows SmartScreen may say it is unrecognized.

Couchside 1.0.0 opens on `Route GET:/ not found` because that package left out the window. Use 1.2.0. The ice-blue redesign in this repository is not in that installer. On Windows, build this copy with the commands below and run `npm start`.

## Features

- Sports scores and schedules as the home screen, matched to IPTV channels
- Live TV from an Xtream Codes provider
- On Demand from Plex, Silo, and Emby (MediaHub)
- Search across those libraries
- Optional TMDB shelves and a Trakt watchlist
- One player that keeps playing while you change pages

## Build from source

Node.js 22.

```bash
npm install
npm run install:all
npm test
npm start
npm run dist
```

## More

[Changelog](CHANGELOG.md) · [Security](SECURITY.md)

The installer bundles FFmpeg from [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static) (GPL-3.0-or-later) and runs it only to convert audio the player cannot decode.
