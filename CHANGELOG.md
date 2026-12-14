# Changelog

## Unreleased

## 2.0.2

- Live TV plays near the edge instead of holding a long buffer, and HEVC is no longer re-encoded, which was what made the picture buffer when other players did not.
- The guide is a timeline. A past program plays from catch-up when the provider keeps it. Right-click a listing to remind yourself or record it, including the rest of a series.
- The program on now and the one after it sit on the player. A live game matched to the channel shows the score, and a card when that score changes.

## 2.0.1

- The live player sits under the top bar, so the picture is no longer cropped.
- Scanlines stay on the title bars. The player and the pages under them are clear.

## 2.0.0

- Sports is the home screen. The window is a black CRT with ice-blue phosphor, scanlines, and a new couch lockup.
- Scoreboards pause while the window is hidden, and Live TV only asks for games on the browse home. Repeated reads of the same scoreboard, library, or channel list are slowed locally before they reach a provider.

## 1.2

- Live TV stays a few seconds behind the edge and retries a stall instead of giving up after one error.
- A provider that stops sending, or a segment transcode that hangs, is cut off so the next request can run.
- HEVC channels, and channels whose only audio is AC-3 or E-AC-3, are re-encoded by one ffmpeg session. H.264 with AAC still plays through the segment proxy.

## 1.0.1

- The installed app serves the window again. 1.0.0's release build packaged the server and left out the web bundle, so the window showed Fastify's "Route GET:/ not found". The release workflow builds the UI before packaging and fails if `web/dist/index.html` is not in the package. A missing bundle is logged, and the window shows that message.

## 1.0.0

- Couchside replaces Unified Media Hub. The app id is `com.kingdrowsy.couchside`, the window and shortcuts are named Couchside, and the installer is `Couchside-Setup-1.0.0.exe`.
- The logo is a white couch with a play cutout. The wordmark is "couch" in white and "side" in purple. The accent is `#6A2DFB`.
- The first launch copies an existing Unified Media Hub profile into the Couchside folder when Couchside does not already have a settings file. The old folder is not deleted or overwritten.
- Settings no longer stays on "Loading settings…" when `settings.json` is empty or cut off. Saves are written atomically, and the page shows an error with Try again.
- Xtream live TV stays about eight seconds behind the live edge, does not speed up to catch up, and resumes a stall at the current picture instead of jumping. The repeat-chunk filter stays off.
- The local server listens on 127.0.0.1 only. Saved logins are encrypted with Electron safeStorage when that is available. Stream proxy URLs are signed, and the window does not navigate off to other sites.
