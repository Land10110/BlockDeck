# BlockDeck

Create, run and share Minecraft servers from your own Windows PC.

## Install

1. Open **Releases** on the right and download `BlockDeck-Setup-<version>.exe`.
2. Run it. The app is not signed, so Windows may say "unknown publisher": choose **More info**, then **Run anyway**.

Needs 64-bit Windows 10 or 11 (or Windows Server 2019 or newer) and at least 4 GB of RAM. Java is downloaded for you.

## Let friends join

Start a server, open **Play worldwide**, press **Connect playit.gg** and approve it in the browser. Send friends the address that appears.

## Build it yourself

    npm install && npx install-electron
    npm start          # run from source
    npm test           # automated tests (needs Java on PATH)
    npm run dist       # build dist/BlockDeck-Setup-<version>.exe

Servers, backups and Java are kept in `%USERPROFILE%\BlockDeck`.

- `src/main`: engine. `servers.js` runs servers, `versions.js` downloads them, `mods.js` is Modrinth, `tunnel.js` is playit.gg, `upnp.js` is router port forwarding, `backups.js` is zips.
- `src/ui`: the window. It has no direct access to files or programs; it asks `main.js` through `preload.js`.
- `test/real-install.js`, `test/real-services.js`: manual checks against the live download sites.

Not affiliated with Mojang or Microsoft.
