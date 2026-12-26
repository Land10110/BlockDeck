'use strict';
// Mojang's Bedrock Dedicated Server: download, update in place, player lists and live backups.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const paths = require('./paths');
const props = require('./properties');
const { cachedJson, download } = require('./net');
const { tar } = require('./java');

const LINKS = 'https://net-secondary.web.minecraft-services.net/api/v1.0/download/links';
const ARCHIVE = 'https://raw.githubusercontent.com/Bedrock-OSS/BDS-Versions/main/versions.json';
const FILES = 'https://www.minecraft.net/bedrockdedicatedserver/bin-win/bedrock-server-';
const EXE = 'bedrock_server.exe';
const PACKS = ['behavior_packs', 'resource_packs'];
const BUILT_IN = /^(vanilla|chemistry|editor|experimental|server_|offhand_parity|persona)/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function latest() {
  const { result } = await cachedJson(LINKS, 60 * 60e3);
  const url = result.links.find((l) => l.downloadType === 'serverBedrockWindows')?.downloadUrl || '';
  const v = /bedrock-server-([\d.]+)\.zip$/.exec(url)?.[1];
  if (!v) throw new Error('Mojang did not say which Bedrock version is current. Try again later.');
  return v;
}
/** Mojang publishes only the newest version; the older ones come from a community list of the same official files. */
async function list() {
  const [now, old] = await Promise.all([latest(), cachedJson(ARCHIVE).then((j) => j.windows.versions).catch(() => [])]);
  return [now, ...old];
}

/** Move a folder or file into place. Virus scanners briefly lock new files, so try more than once. */
async function place(from, to) {
  fs.rmSync(to, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  for (let n = 1; ; n++) {
    try { return fs.renameSync(from, to); }
    catch (e) { if (n === 6) return fs.cpSync(from, to, { recursive: true }); await sleep(250 * n); }
  }
}
/** Lay `src` over `dir`. Pack folders are merged so packs the user added stay. */
async function layOver(src, dir) {
  for (const item of fs.readdirSync(src)) {
    const from = path.join(src, item), to = path.join(dir, item);
    if (PACKS.includes(item) && fs.existsSync(to)) for (const p of fs.readdirSync(from)) await place(path.join(from, p), path.join(to, p));
    else await place(from, to);
  }
}
const signedByMicrosoft = (file) => new Promise((res) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$s = Get-AuthenticodeSignature -LiteralPath $env:BD_FILE; "$($s.Status)|$($s.SignerCertificate.Subject)"'], { windowsHide: true, env: { ...process.env, BD_FILE: file } }, (e, out) => res(!e && /^Valid\|.*O=Microsoft Corporation/.test(out.trim()))));

async function install({ version, dir, onProgress }) {
  const zip = path.join(paths.tmp, `bedrock-${version}-${Date.now()}.zip`), out = `${zip}.d`;
  try {
    await download(`${FILES}${version}.zip`, zip, { onProgress: (d, t) => onProgress?.(`Downloading Bedrock ${version}`, t ? d / t : null) });
    onProgress?.('Unpacking', null);
    fs.mkdirSync(out, { recursive: true });
    await tar(['-xf', zip, '-C', out]);
    if (!(await signedByMicrosoft(path.join(out, EXE)))) throw new Error('The Bedrock download is not signed by Microsoft, so it was thrown away. Try again.');
    // The new version's settings file wins on comments and new options, the user's file on values.
    const mine = path.join(dir, 'server.properties'), fresh = path.join(out, 'server.properties');
    if (fs.existsSync(mine)) fs.writeFileSync(fresh, props.update(fs.readFileSync(fresh, 'utf8'), props.parse(fs.readFileSync(mine, 'utf8'), true), true));
    for (const f of ['allowlist.json', 'permissions.json']) if (fs.existsSync(path.join(dir, f))) fs.rmSync(path.join(out, f), { force: true });
    await layOver(out, dir);
  } finally {
    fs.rmSync(zip, { force: true });
    fs.rmSync(out, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  return { launch: { exe: EXE }, build: version };
}

// ---- player lists: plain files the server rereads on request, so they work while it is off too ----
const readList = (s, f) => { try { return JSON.parse(fs.readFileSync(path.join(s.dir, f), 'utf8')); } catch { return []; } };
const writeList = (s, f, v) => fs.writeFileSync(path.join(s.dir, f), JSON.stringify(v, null, 2));
function people(s) {
  const known = s.cfg.known || {}, allow = readList(s, 'allowlist.json');
  const nameOf = (x) => known[x] || allow.find((a) => a.xuid === x)?.name || `Player ${x}`;
  return { admins: readList(s, 'permissions.json').filter((p) => p.permission === 'operator').map((p) => ({ name: nameOf(p.xuid), xuid: p.xuid })), invited: allow.map((a) => ({ name: a.name })) };
}
function invite(s, name, on) {
  const rest = readList(s, 'allowlist.json').filter((a) => a.name?.toLowerCase() !== name.toLowerCase());
  writeList(s, 'allowlist.json', on ? [...rest, { ignoresPlayerLimit: false, name }] : rest);
}
function setAdmin(s, xuid, on) {
  const rest = readList(s, 'permissions.json').filter((p) => p.xuid !== xuid);
  writeList(s, 'permissions.json', on ? [...rest, { permission: 'operator', xuid }] : rest);
}

// ---- backups ----
const KEEP = ['server.properties', 'allowlist.json', 'permissions.json', 'keys', 'config', 'world_templates'];
/** What to back up, as [folder, ./item] pairs. Built-in packs come back with any install, so they are left out. */
function backupItems(s, worldsFrom) {
  const items = KEEP.filter((f) => fs.existsSync(path.join(s.dir, f))).map((f) => [s.dir, `./${f}`]);
  for (const p of PACKS) if (fs.existsSync(path.join(s.dir, p))) for (const d of fs.readdirSync(path.join(s.dir, p))) if (!BUILT_IN.test(d)) items.push([s.dir, `./${p}/${d}`]);
  if (fs.existsSync(path.join(worldsFrom, 'worlds'))) items.push([worldsFrom, './worlds']);
  return items;
}
/** "a b/db/1.ldb:12, a b/level.dat:5" -> [[path, bytes]] */
const parseSaved = (line) => line.split(', ').map((x) => { const i = x.lastIndexOf(':'); return [x.slice(0, i), Number(x.slice(i + 1))]; }).filter(([f, n]) => f && Number.isInteger(n));

/** Copy a running world safely: the server names each file and how many bytes of it are complete. */
async function snapshot(s, stage) {
  const tell = (c) => s.proc?.stdin.write(`${c}\n`);
  let ready = false, files = null;
  s.tap = (line) => { if (/Files are now ready to be copied/.test(line)) ready = true; else if (ready && !files) files = parseSaved(line); };
  tell('save hold');
  try {
    for (let n = 0; !files; n++) { if (n > 60 || !s.proc) throw new Error('The server did not finish saving, so no backup was made. Try again.'); await sleep(500); if (!files) tell('save query'); }
    for (const [rel, bytes] of files) {
      const from = paths.inside(path.join(s.dir, 'worlds'), rel), to = paths.inside(path.join(stage, 'worlds'), rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      const fd = fs.openSync(from, 'r');
      try { const buf = Buffer.alloc(bytes); let at = 0; while (at < bytes) { const n = fs.readSync(fd, buf, at, bytes - at, at); if (!n) throw new Error('A world file changed during the backup. Try again.'); at += n; } fs.writeFileSync(to, buf); }
      finally { fs.closeSync(fd); }
    }
  } finally { s.tap = null; tell('save resume'); }
}
module.exports = { latest, list, install, layOver, people, invite, setAdmin, backupItems, snapshot, parseSaved, EXE };
