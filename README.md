# BlockDeck

Create, run and share Minecraft servers from your own Windows PC. Java (Paper, Purpur, Fabric, Forge, NeoForge, Vanilla) and Bedrock.

## Install

1. Open **Releases** on the right and download `BlockDeck-Setup-<version>.exe`.
2. Run it. The app is not signed, so Windows may say "unknown publisher": choose **More info**, then **Run anyway**.

Needs 64-bit Windows 10 or 11 (or Windows Server 2019 or newer) and at least 4 GB of RAM. Java is downloaded for you.

## Let friends join

Start a server, open **Play worldwide**, press **Connect playit.gg** and approve it in the browser. Send friends the address that appears.

Bedrock friends enter the address and port 19132 under Play, Servers, Add Server. That works on phones, tablets and Minecraft for Windows. Xbox, PlayStation and Switch cannot type in a server address.

## Java and Bedrock friends together

On a Paper, Purpur, Fabric or NeoForge server, open **Play worldwide** and press **Turn on crossplay**. This adds [Geyser](https://geysermc.org) and Floodgate. Paper and Purpur work from 1.20.5; Fabric and NeoForge only on the newest Minecraft. Bedrock friends cannot see blocks or items that a mod adds.

## More

- **Modpacks:** New server, then Modpack, installs a pack from Modrinth.
- **Friend pack:** on a modded server, the Mods tab makes one file with every mod and texture pack friends need, your homemade ones and the server address included.
- **Move:** Backups, then Save as one file. On the other PC: New server, then Bring in a server. The World tab takes a single-player world or a `.mcworld`.
- **Player saves:** every player is saved every 10 seconds, and the Backups tab puts one player back to an earlier moment without touching the world.
- **Textures from mods:** when a mod only lives on the server but needs its own textures, BlockDeck takes them out of the mod and everyone who joins downloads them automatically, with plain Minecraft. They are sent from your PC through a free [Cloudflare quick tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/) ([terms](https://www.cloudflare.com/website-terms/)), because playit.gg refuses downloads on a Minecraft address. Only that one file can be reached. **Skip** turns it off.
- **Texture packs:** a list next to your mods. The ones that are on go into the friend pack, already switched on; one can also be offered by the server while joining. Bedrock servers have theirs on the World tab.
- **World** and **Players** tabs: time, weather, rules, game modes, items and teleports without typing commands.
- **Automate:** daily restart, stop when empty, repeated messages, start with Windows, and Discord messages.

## New Minecraft versions

Version lists and mods are read live, so a new Minecraft version shows up without updating BlockDeck. When one is ready for your server, a notice lists which of your mods can come along.

## Build it yourself

    npm install && npx install-electron
    npm start          # run from source
    npm test           # automated tests (needs Java on PATH)
    npm run dist       # build dist/BlockDeck-Setup-<version>.exe

Servers, backups and Java are kept in `%USERPROFILE%\BlockDeck`.

- `src/main`: engine. `servers.js` runs servers, `versions.js` downloads them, `mods.js` is Modrinth, `tunnel.js` is playit.gg, `upnp.js` is router port forwarding, `backups.js` is zips, `bedrock.js` is Mojang's Bedrock server, `crossplay.js` is Geyser, `upgrade.js` moves a server to another version, `packs.js` is modpacks and friend packs, `move.js` moves servers and worlds, `controls.js` turns buttons into commands, `automation.js` and `discord.js` do what they say, `updates.js` looks for a newer BlockDeck, `playersaves.js` and `helper/` save the players, `texturelist.js` is the list of texture packs, `texture.js` lets a server offer one, `modtextures.js` takes textures out of mods, `sender.js` gives them a web address.
- `src/ui`: the window. It has no direct access to files or programs; it asks `main.js` through `preload.js`.
- `src/ui/scene.js` draws the block world behind the glass, `glass.js` the lenses and motion. **Glass and motion** in the app switches both off; that is the default on PCs without a graphics chip.
- `test/real-install.js`, `test/real-services.js`, `test/real-bedrock.js`, `test/real-crossplay.js`, `test/real-more.js`, `test/real-saves.js`: manual checks against the live download sites.

Font: Rubik (SIL Open Font License). Icons: Phosphor (MIT). Their licenses are in `src/ui/licenses`.

Not affiliated with Mojang or Microsoft.
