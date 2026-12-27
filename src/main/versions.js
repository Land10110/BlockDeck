'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const crypto = require('crypto');
const { cachedJson, getJson, download } = require('./net');
const { tar } = require('./java');
const bedrock = require('./bedrock');

const TYPES = {
  paper: { name: 'Paper', addons: 'plugins', loaders: ['paper', 'spigot', 'bukkit'] },
  purpur: { name: 'Purpur', addons: 'plugins', loaders: ['purpur', 'paper', 'spigot', 'bukkit'] },
  fabric: { name: 'Fabric', addons: 'mods', loaders: ['fabric'] },
  neoforge: { name: 'NeoForge', addons: 'mods', loaders: ['neoforge'] },
  forge: { name: 'Forge', addons: 'mods', loaders: ['forge'] },
  vanilla: { name: 'Vanilla', addons: null, loaders: [] },
  bedrock: { name: 'Bedrock', addons: null, loaders: [], bedrock: true },
};
const URLS = {
  mojang: 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
  paper: 'https://fill.papermc.io/v3/projects/paper',
  purpur: 'https://api.purpurmc.org/v2/purpur',
  fabric: 'https://meta.fabricmc.net/v2/versions',
  neoforge: 'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge',
  neoforgeFiles: 'https://maven.neoforged.net/releases/net/neoforged/neoforge',
  forge: 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json',
  forgeFiles: 'https://maven.minecraftforge.net/net/minecraftforge/forge',
};

const isRelease = (v) => /^\d+(\.\d+)+$/.test(v);
function compare(a, b) {
  const x = a.split(/[.\-+]/).map(Number), y = b.split(/[.\-+]/).map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d;
  }
  return 0;
}
const atLeast = (v, min) => compare(v, min) >= 0;

/** NeoForge numbers its builds after the Minecraft version: 21.1.77 is for 1.21.1, 26.4.1.5 is for 26.4.1. */
function neoforgeTarget(build) {
  if (!/^\d+\.\d+\.\d+(\.\d+)?(-beta)?$/.test(build)) return null;
  const n = build.replace('-beta', '').split('.').map(Number);
  const parts = n.length === 4 ? n.slice(0, 3) : [1, n[0], n[1]];
  if (parts[2] === 0) parts.pop();
  return parts.join('.');
}

async function mojangManifest() { return cachedJson(URLS.mojang); }
async function neoforgeBuilds() {
  const { versions } = await cachedJson(URLS.neoforge);
  const map = new Map();
  for (const b of versions) {
    const mc = neoforgeTarget(b);
    if (!mc) continue;
    if (!map.has(mc)) map.set(mc, []);
    map.get(mc).push(b);
  }
  // Newest finished build if there is one, otherwise newest beta.
  const pick = new Map();
  for (const [mc, list] of map) {
    list.sort(compare);
    pick.set(mc, list.filter((b) => !b.endsWith('-beta')).at(-1) || list.at(-1));
  }
  return pick;
}

async function list(type) {
  let ids = [];
  const beta = new Set();
  if (type === 'vanilla') ids = (await mojangManifest()).versions.filter((v) => v.type === 'release').map((v) => v.id);
  else if (type === 'paper') ids = Object.values((await cachedJson(URLS.paper)).versions).flat();
  else if (type === 'purpur') ids = (await cachedJson(URLS.purpur)).versions;
  else if (type === 'fabric') ids = (await cachedJson(`${URLS.fabric}/game`)).filter((v) => v.stable).map((v) => v.version);
  else if (type === 'neoforge') for (const [mc, b] of await neoforgeBuilds()) { ids.push(mc); if (b.endsWith('-beta')) beta.add(mc); }
  else if (type === 'forge') {
    const { promos } = await cachedJson(URLS.forge);
    ids = [...new Set(Object.keys(promos).map((k) => k.replace(/-(latest|recommended)$/, '')))].filter((v) => atLeast(v, '1.12'));
    for (const v of ids) if (!promos[`${v}-recommended`]) beta.add(v);
  } else if (type === 'bedrock') {
    // Older than 26.70 cannot be joined by a current game or through a tunnel.
    ids = (await bedrock.list()).filter((v) => atLeast(v, '1.26.70'));
  } else throw new Error('Unknown server type.');
  return [...new Set(ids)].filter((v) => isRelease(v) && atLeast(v, '1.8')).sort((a, b) => compare(b, a)).map((id) => ({ id, early: beta.has(id) }));
}

/** One line worth knowing before picking this version, or null. */
async function note(type, version) {
  if (type !== 'paper') return null;
  const builds = await cachedJson(`${URLS.paper}/versions/${version}/builds`);
  return builds.some((b) => b.channel === 'STABLE' || b.channel === 'RECOMMENDED') ? null : `Paper still marks its ${version} builds as ${(builds[0]?.channel || 'early').toLowerCase()}. It works, but back up your world.`;
}

/** The newest version this software calls finished, so nobody is nudged onto a beta. */
async function newestSteady(type) {
  for (const v of (await list(type)).slice(0, 5)) if (!v.early && !(await note(type, v.id))) return v.id;
  return null;
}

async function mojangVersion(version) {
  const entry = (await mojangManifest()).versions.find((v) => v.id === version);
  if (!entry) throw new Error(`Minecraft ${version} was not found.`);
  return cachedJson(entry.url);
}
async function javaFor(version) {
  const major = (await mojangVersion(version)).javaVersion?.majorVersion || 8;
  return major === 16 ? 17 : major; // Java 16 is retired; 17 runs 1.17 fine.
}

function run(java, args, cwd, onLine) {
  return new Promise((resolve, reject) => {
    const p = spawn(java, args, { cwd, windowsHide: true });
    let tail = '';
    const eat = (d) => { tail = (tail + d).slice(-4000); for (const l of String(d).split(/\r?\n/)) if (l.trim()) onLine?.(l); };
    p.stdout.on('data', eat); p.stderr.on('data', eat);
    p.on('error', reject);
    p.on('close', (c) => (c === 0 ? resolve() : reject(new Error(`The installer stopped with an error (code ${c}). The last lines are in the console.`))));
  });
}

function findArgsFile(dir, rel, build) {
  const root = path.join(dir, 'libraries', ...rel);
  if (!fs.existsSync(root)) return null;
  const hit = fs.readdirSync(root).find((d) => d.includes(build) && fs.existsSync(path.join(root, d, 'win_args.txt')));
  return hit ? ['libraries', ...rel, hit, 'win_args.txt'].join('/') : null;
}

/** Fetch the libraries an installer lists before running it. Its own downloader is one at a
 *  time and stalls on large files; it skips anything already here with the right checksum. */
async function prefetch(installer, dir, onProgress) {
  const libs = new Map();
  for (const name of ['install_profile.json', 'version.json']) {
    try { for (const l of JSON.parse(await tar(['-xOf', installer, name])).libraries || []) { const a = l.downloads?.artifact; if (a?.url?.startsWith('https://') && a.sha1) libs.set(a.path, a); } }
    catch { /* older installers have no such file */ }
  }
  const root = path.join(dir, 'libraries'), todo = [...libs.values()], total = todo.length;
  let done = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let a; (a = todo.shift()); ) {
      const dest = path.resolve(root, a.path);
      const have = dest.startsWith(root + path.sep) && fs.existsSync(dest) && crypto.createHash('sha1').update(fs.readFileSync(dest)).digest('hex') === a.sha1;
      if (!have && dest.startsWith(root + path.sep)) await download(a.url, dest, { hash: { algo: 'sha1', value: a.sha1 } }).catch(() => {}); // the installer gets another go at it
      onProgress?.('Downloading libraries', ++done / total);
    }
  }));
}

/** Download the server software into `dir`. Returns how to launch it. */
async function install({ type, version, dir, java, onProgress, onLine, want }) {
  if (type === 'bedrock') return bedrock.install({ version, dir, onProgress });
  const jar = path.join(dir, 'server.jar');
  const label = `${TYPES[type].name} ${version}`;
  const prog = (d, t) => onProgress?.(`Downloading ${label}`, t ? d / t : null);

  if (type === 'vanilla') {
    const dl = (await mojangVersion(version)).downloads?.server;
    if (!dl) throw new Error(`Mojang has no server download for ${version}.`);
    await download(dl.url, jar, { hash: { algo: 'sha1', value: dl.sha1 }, onProgress: prog });
    return { launch: { jar: 'server.jar' }, build: version };
  }
  if (type === 'paper') {
    const builds = await getJson(`${URLS.paper}/versions/${version}/builds`);
    const b = builds.find((x) => x.channel === 'STABLE' || x.channel === 'RECOMMENDED') || builds[0];
    const dl = b?.downloads?.['server:default'];
    if (!dl) throw new Error(`Paper has no build for ${version} yet.`);
    await download(dl.url, jar, { hash: { algo: 'sha256', value: dl.checksums.sha256 }, onProgress: prog });
    return { launch: { jar: 'server.jar' }, build: `${b.id}${/STABLE|RECOMMENDED/.test(b.channel) ? '' : ` (${b.channel.toLowerCase()})`}` };
  }
  if (type === 'purpur') {
    const b = await getJson(`${URLS.purpur}/${version}/latest`);
    await download(`${URLS.purpur}/${version}/${b.build}/download`, jar, { hash: b.md5 ? { algo: 'md5', value: b.md5 } : undefined, onProgress: prog });
    return { launch: { jar: 'server.jar' }, build: b.build };
  }
  if (type === 'fabric') {
    const [loaders, installers] = await Promise.all([cachedJson(`${URLS.fabric}/loader`), cachedJson(`${URLS.fabric}/installer`)]);
    const loader = loaders.find((l) => l.version === want)?.version || (loaders.find((l) => l.stable) || loaders[0]).version;
    const inst = (installers.find((l) => l.stable) || installers[0]).version;
    await download(`${URLS.fabric}/loader/${version}/${loader}/${inst}/server/jar`, jar, { onProgress: prog });
    return { launch: { jar: 'server.jar' }, build: loader };
  }

  // Forge and NeoForge ship an installer that builds the server in place.
  let build, url, rel, full;
  if (type === 'neoforge') {
    build = want || (await neoforgeBuilds()).get(version);
    if (!build) throw new Error(`NeoForge has no build for ${version}.`);
    full = build; rel = ['net', 'neoforged', 'neoforge'];
    url = `${URLS.neoforgeFiles}/${build}/neoforge-${build}-installer.jar`;
  } else {
    const { promos } = await cachedJson(URLS.forge);
    build = want || promos[`${version}-recommended`] || promos[`${version}-latest`];
    if (!build) throw new Error(`Forge has no build for ${version}.`);
    full = `${version}-${build}`; rel = ['net', 'minecraftforge', 'forge'];
    url = `${URLS.forgeFiles}/${full}/forge-${full}-installer.jar`;
  }
  const installer = path.join(dir, 'installer.jar');
  await download(url, installer, { onProgress: prog });
  await prefetch(installer, dir, onProgress);
  onProgress?.(`Installing ${label} (this can take a minute)`, null);
  const quiet = (l) => { if (!/^\s*(Patching|Cant Find Class|Considering|Processing|Reading|Extracted|File exists|Loaded|Output:|Adding|Splitting|Checksum)/i.test(l)) onLine?.(l); };
  // Library mirrors drop connections now and then. The installer keeps what it already has, so just go again.
  try {
    for (let n = 1; ; n++) {
      try { await run(java, ['-jar', 'installer.jar', '--installServer'], dir, quiet); break; }
      catch (e) { if (n === 4) throw e; onLine?.('Some files did not download. Trying again.'); await new Promise((r) => setTimeout(r, 2000)); }
    }
  }
  finally { for (const f of ['installer.jar', 'installer.jar.log']) fs.rmSync(path.join(dir, f), { force: true }); }
  const argsFile = findArgsFile(dir, rel, full);
  if (argsFile) return { launch: { argsFile }, build };
  const old = fs.readdirSync(dir).find((f) => f.startsWith(`forge-${full}`) && f.endsWith('.jar'));
  if (old) return { launch: { jar: old }, build };
  throw new Error(`${label} finished installing but its start file is missing.`);
}

/**
 * Log4Shell (CVE-2021-44228) lets anyone who can type in chat run code on an unpatched
 * 1.7-1.18 server. These are Mojang's published fixes.
 * https://help.minecraft.net/hc/en-us/articles/4416199399693
 */
async function log4jFix(version, dir) {
  if (atLeast(version, '1.18.1')) return [];
  if (atLeast(version, '1.17')) return ['-Dlog4j2.formatMsgNoLookups=true'];
  const [file, url] = atLeast(version, '1.12')
    ? ['log4j2_112-116.xml', 'https://launcher.mojang.com/v1/objects/02937d122c86ce73319ef9975b58896fc1b491d1/log4j2_112-116.xml']
    : ['log4j2_17-111.xml', 'https://launcher.mojang.com/v1/objects/dd2b723346a8dcd48e7f4d245f6bf09e98db9696/log4j2_17-111.xml'];
  const dest = path.join(dir, file);
  if (!fs.existsSync(dest)) await download(url, dest, { hash: { algo: 'sha1', value: url.split('/').at(-2) } });
  return [`-Dlog4j.configurationFile=${file}`, '-Dlog4j2.formatMsgNoLookups=true'];
}

module.exports = { TYPES, list, note, newestSteady, javaFor, install, log4jFix, compare, atLeast, neoforgeTarget };
