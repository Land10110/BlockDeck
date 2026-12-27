'use strict';
// Modpacks from Modrinth as servers, and the other way round: a pack file with exactly what friends need to join.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const paths = require('./paths');
const { getJson, download } = require('./net');
const { tar } = require('./java');
const { zip } = require('./zip');
const { TYPES } = require('./versions');
const { layOver } = require('./bedrock');
const { UserError } = require('./servers');

const API = 'https://api.modrinth.com/v2', J = encodeURIComponent;
// The hosts the pack format allows files to come from.
const HOSTS = new Set(['cdn.modrinth.com', 'github.com', 'raw.githubusercontent.com', 'gitlab.com']);
const LOADERS = { 'fabric-loader': 'fabric', neoforge: 'neoforge', forge: 'forge' };

async function search(query, offset = 0) {
  const facets = [['project_type:modpack'], ['server_side:required', 'server_side:optional'], ['categories:fabric', 'categories:forge', 'categories:neoforge']];
  const r = await getJson(`${API}/search?limit=12&offset=${Number(offset) || 0}&index=${query ? 'relevance' : 'downloads'}&query=${J(String(query || '').slice(0, 100))}&facets=${J(JSON.stringify(facets))}`);
  return { total: r.total_hits, hits: r.hits.map((h) => ({ id: h.project_id, slug: h.slug, title: h.title, description: h.description, author: h.author, downloads: h.downloads, icon: h.icon_url || null })) };
}
async function releases(projectId) {
  const list = await getJson(`${API}/project/${J(projectId)}/version`);
  return list.filter((v) => v.files.some((f) => f.filename.endsWith('.mrpack')) && v.loaders.some((l) => TYPES[l])).slice(0, 40).map((v) => ({ id: v.id, name: v.version_number, game: v.game_versions.at(-1), loader: v.loaders.find((l) => TYPES[l]), kind: v.version_type }));
}
const readIndex = async (file) => JSON.parse(await tar(['-xOf', file, 'modrinth.index.json']));
function needs(index) {
  const [key, build] = Object.entries(index.dependencies || {}).find(([k]) => LOADERS[k]) || [];
  if (!key || !index.dependencies.minecraft) throw new UserError('This pack uses a mod loader BlockDeck does not support (only Fabric, Forge and NeoForge).');
  return { type: LOADERS[key], version: index.dependencies.minecraft, build };
}

class Packs {
  constructor(servers, mods) { this.servers = servers; this.mods = mods; }
  packFile(versionId) { return path.join(paths.tmp, `pack-${versionId.replace(/\W/g, '')}.mrpack`); }
  async fetch(versionId) {
    const v = await getJson(`${API}/version/${J(versionId)}`), f = v.files.find((x) => x.filename.endsWith('.mrpack')), file = this.packFile(v.id);
    if (!f || new URL(f.url).hostname !== 'cdn.modrinth.com') throw new UserError('That pack has no download BlockDeck can use.');
    if (!fs.existsSync(file)) await download(f.url, file, { hash: { algo: 'sha512', value: f.hashes.sha512 } });
    return { file, v };
  }
  /** Make a server from a pack. The pack decides the loader and the Minecraft version. */
  async create(o) {
    const { file, v } = await this.fetch(o.pack), n = needs(await readIndex(file)), p = await getJson(`${API}/project/${J(v.project_id)}`);
    return this.servers.create({ ...o, type: n.type, version: n.version, extra: { wantBuild: n.build, pack: { projectId: v.project_id, versionId: v.id, slug: p.slug, title: p.title, version: v.version_number, icon: p.icon_url || null, done: false } } });
  }
  /** Runs inside the install, after the loader is in place. */
  async unpack(s, onProgress) {
    const { file } = await this.fetch(s.cfg.pack.versionId), index = await readIndex(file), out = path.join(s.dir, `.pack-${Date.now()}`);
    const todo = index.files.filter((f) => f.env?.server !== 'unsupported'), total = todo.length; let done = 0; const failed = [];
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let f; (f = todo.shift()); ) {
        const dest = paths.inside(s.dir, f.path), url = f.downloads.find((u) => { try { return new URL(u).protocol === 'https:' && HOSTS.has(new URL(u).hostname); } catch { return false; } });
        try { if (!url) throw new Error('no allowed download'); if (!fs.existsSync(dest) || crypto.createHash('sha512').update(fs.readFileSync(dest)).digest('hex') !== f.hashes.sha512) await download(url, dest, { hash: { algo: 'sha512', value: f.hashes.sha512 } }); }
        catch (e) { failed.push(path.basename(f.path)); this.servers.note(s, `${path.basename(f.path)}: ${e.message}`, 'warn'); }
        onProgress(`Downloading the mods in ${s.cfg.pack.title}`, ++done / total);
      }
    }));
    if (failed.length) throw new Error(`${failed.length} of the pack's files did not download. Try the setup again.`);
    fs.mkdirSync(out);
    try {
      await tar(['-xf', file, '-C', out]);
      const keep = path.join(s.dir, 'server.properties'), mine = fs.existsSync(keep) ? fs.readFileSync(keep, 'utf8') : null;
      for (const part of ['overrides', 'server-overrides']) if (fs.existsSync(path.join(out, part))) merge(path.join(out, part), s.dir);
      if (mine !== null) fs.writeFileSync(keep, mine); // the port and choices made in BlockDeck win
    } finally { fs.rmSync(out, { recursive: true, force: true }); }
    this.servers.setExtra(s.cfg.id, { pack: { ...s.cfg.pack, done: true } });
    await this.mods.identify(s.cfg.id).catch(() => {});
    fs.rmSync(file, { force: true });
  }

  /** Which of this server's mods a friend's game needs, and where they can be downloaded. */
  async forFriends(id) {
    const { s, dir } = this.mods.ctx(id); if (TYPES[s.cfg.type].addons !== 'mods') throw new UserError('Friends join this kind of server with normal Minecraft, so they need no mods.');
    const all = Object.entries(this.mods.hashes(id)).filter(([, m]) => m.enabled), known = all.length ? await getJson(`${API}/version_files`, { method: 'POST', body: { hashes: all.map(([h]) => h), algorithm: 'sha512' } }) : {};
    const ids = [...new Set(Object.values(known).map((v) => v.project_id))], projects = ids.length ? await getJson(`${API}/projects?ids=${J(JSON.stringify(ids))}`) : [], side = Object.fromEntries(projects.map((p) => [p.id, p]));
    const link = [], own = [], skip = [];
    for (const [hash, m] of all) {
      const v = known[hash], p = v && side[v.project_id], f = v?.files.find((x) => x.hashes.sha512 === hash);
      if (p?.client_side === 'unsupported') skip.push(m.name);
      else if (f && new URL(f.url).hostname === 'cdn.modrinth.com') link.push({ name: p?.title || m.name, file: m.file, url: f.url, size: f.size, sha1: f.hashes.sha1, sha512: hash });
      else if (await serverOnly(path.join(dir, m.file))) skip.push(m.name); else own.push({ name: m.name, file: m.file });
    }
    return { link, own, skip };
  }
  /** A .mrpack opens in the Modrinth App and Prism Launcher with everything set up, server address included. */
  async friendPack(id, address, plain) {
    const { s, dir } = this.mods.ctx(id), f = await this.forFriends(id), jar = (m) => fs.readFileSync(path.join(dir, m.file));
    if (plain) { const got = []; for (const m of f.link) got.push([m.file, jar(m)]); for (const m of f.own) got.push([m.file, jar(m)]); return { data: zip([['READ ME.txt', `${s.cfg.name}\r\n\r\n1. Install ${TYPES[s.cfg.type].name} for Minecraft ${s.cfg.version}.\r\n2. Put every .jar file from this zip in your .minecraft\\mods folder.\r\n3. Start Minecraft with ${TYPES[s.cfg.type].name} and join: ${address || 'ask for the address'}\r\n`], ...got]), names: [...f.link, ...f.own].map((m) => m.name), skip: f.skip }; }
    const key = Object.keys(LOADERS).find((k) => LOADERS[k] === s.cfg.type);
    const index = { formatVersion: 1, game: 'minecraft', versionId: new Date().toISOString().slice(0, 10), name: s.cfg.name, summary: `Everything needed to join ${s.cfg.name}`, files: f.link.map((m) => ({ path: `mods/${m.file}`, hashes: { sha1: m.sha1, sha512: m.sha512 }, env: { client: 'required', server: 'optional' }, downloads: [m.url], fileSize: m.size })), dependencies: { minecraft: s.cfg.version, [key]: s.cfg.build } };
    const entries = [['modrinth.index.json', JSON.stringify(index, null, 2)], ...f.own.map((m) => [`overrides/mods/${m.file}`, jar(m)])];
    if (address) entries.push(['overrides/servers.dat', serversDat(s.cfg.name, address)]);
    return { data: zip(entries), names: [...f.link, ...f.own].map((m) => m.name), skip: f.skip };
  }
}
/** Copy a folder over another, keeping what is already there and not replaced. */
function merge(src, dst) { for (const e of fs.readdirSync(src, { withFileTypes: true })) { const a = path.join(src, e.name), b = path.join(dst, e.name); if (e.isDirectory()) { fs.mkdirSync(b, { recursive: true }); merge(a, b); } else if (e.isFile()) fs.copyFileSync(a, b); } }
/** A mod can say in its own description that it only belongs on the server. */
async function serverOnly(jar) { try { return JSON.parse(await tar(['-xOf', jar, 'fabric.mod.json'])).environment === 'server'; } catch { return false; } }
/** Minecraft's own server list file, holding one server. */
function serversDat(name, ip) {
  const str = (t) => { const b = Buffer.from(t, 'utf8'), n = Buffer.alloc(2); n.writeUInt16BE(b.length); return Buffer.concat([n, b]); }, tag = (k, n, v) => Buffer.concat([Buffer.from([k]), str(n), v]);
  return Buffer.concat([Buffer.from([10]), str(''), tag(9, 'servers', Buffer.from([10, 0, 0, 0, 1])), tag(8, 'name', str(name)), tag(8, 'ip', str(ip)), Buffer.from([0, 0])]);
}
module.exports = { Packs, search, releases, needs, merge, serversDat, layOver };
