'use strict';
// Texture packs for a Java server's friends, handled like mods: a folder of packs with an order, each on or off.
// The ones that are on travel in the friend pack. One of them can also be offered by the server while joining.
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const { getJson, download } = require('./net');
const { sha1, tidyPack, MAX } = require('./texture');
const { UserError, isBedrock } = require('./servers');

const API = 'https://api.modrinth.com/v2', J = encodeURIComponent, INDEX = 'blockdeck-textures.json', CDN = 'cdn.modrinth.com';
const safeName = (n) => `${path.basename(n).replace(/\.(zip|mcpack)$/i, '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').trim().slice(0, 80) || 'Texture pack'}.zip`;

class TextureList {
  constructor(servers, texture) { this.servers = servers; this.texture = texture; }
  ctx(id) { const s = this.servers.get(id); if (isBedrock(s)) throw new UserError('Bedrock servers have their texture pack on the World tab.'); const dir = path.join(s.dir, 'resourcepacks'); fs.mkdirSync(dir, { recursive: true }); return { s, dir }; }
  saved(s) { try { return JSON.parse(fs.readFileSync(path.join(s.dir, INDEX), 'utf8')); } catch { return []; } }
  /** The packs, top one first. The top one wins where two change the same thing. Files put in the folder by hand are picked up. */
  read(id) {
    const { s, dir } = this.ctx(id); let l = this.saved(s);
    const have = new Set(fs.readdirSync(dir).filter((f) => /\.zip$/i.test(f))); l = l.filter((e) => have.has(e.file)); const known = new Set(l.map((e) => e.file));
    for (const file of have) if (!known.has(file)) { const b = fs.readFileSync(path.join(dir, file)); l.push({ file, title: file.replace(/\.zip$/i, ''), sha1: sha1(b), size: b.length, on: true }); }
    return l;
  }
  write(id, l) { const { s } = this.ctx(id); fs.writeFileSync(path.join(s.dir, INDEX), JSON.stringify(l, null, 2)); }
  async list(id) { await this.adopt(id); const { s } = this.ctx(id), l = this.read(id); this.write(id, l); return l.map((e) => ({ file: e.file, name: e.title, icon: e.icon || null, version: e.version || null, projectId: e.projectId || null, size: e.size, enabled: e.on, offered: s.cfg.texture?.sha1 === e.sha1, web: !!e.url })); }
  /** 1.5.0 knew a single pack that only the server handed out. Bring it into the list. */
  async adopt(id) {
    const { s, dir } = this.ctx(id), t = s.cfg.texture; if (!t?.sha1 || this.read(id).some((e) => e.sha1 === t.sha1)) return; const file = safeName(t.title), to = path.join(dir, file);
    try { if (t.kind === 'own') fs.copyFileSync(this.texture.file(t.sha1), to); else await download(t.url, to, { hash: { algo: 'sha1', value: t.sha1 }, max: MAX }); } catch { return; }
    this.put(id, { file, title: t.title, icon: t.icon, version: t.version, url: t.url, sha1: t.sha1, size: t.size });
  }
  /** Add on top, or replace the older version of the same pack where it was. */
  put(id, e) {
    const { s, dir } = this.ctx(id), known = this.saved(s).some((x) => x.file === e.file), l = this.read(id).filter((x) => known || x.file !== e.file), at = l.findIndex((x) => (e.projectId && x.projectId === e.projectId) || x.file === e.file);
    if (at >= 0) { const old = l[at]; if (old.file !== e.file) fs.rmSync(path.join(dir, old.file), { force: true }); l[at] = { ...e, on: old.on }; } else l.unshift({ ...e, on: true });
    this.write(id, l); return e.title;
  }

  async search(id, query, offset = 0) {
    const { s } = this.ctx(id), facets = [['project_type:resourcepack'], [`versions:${s.cfg.version}`]];
    const r = await getJson(`${API}/search?limit=20&offset=${Number(offset) || 0}&index=${query ? 'relevance' : 'downloads'}&query=${J(String(query || '').slice(0, 100))}&facets=${J(JSON.stringify(facets))}`);
    return { total: r.total_hits, hits: r.hits.map((h) => ({ id: h.project_id, slug: h.slug, title: h.title, description: h.description, author: h.author, downloads: h.downloads, icon: h.icon_url || null })) };
  }
  async newest(s, projectId) { const l = await getJson(`${API}/project/${J(projectId)}/version?game_versions=${J(JSON.stringify([s.cfg.version]))}`); return l.find((v) => v.version_type === 'release') || l[0] || null; }
  async add(id, projectId) {
    const { s, dir } = this.ctx(id), p = await getJson(`${API}/project/${J(projectId)}`), v = await this.newest(s, projectId), f = v && (v.files.find((x) => x.primary) || v.files[0]); if (!f) throw new UserError(`${p.title} has no version for ${s.cfg.version} yet.`);
    if (new URL(f.url).hostname !== CDN || !/\.zip$/i.test(f.filename)) throw new UserError('That is not a texture pack BlockDeck can use.'); if (f.size > MAX) throw new UserError('That pack is over 250 MB, which is too big.');
    const file = safeName(f.filename), was = this.read(id).find((e) => e.projectId === p.id), offered = was && s.cfg.texture?.sha1 === was.sha1; await download(f.url, path.join(dir, file), { hash: { algo: 'sha512', value: f.hashes.sha512 } });
    this.put(id, { file, title: p.title, icon: p.icon_url || null, version: v.version_number, projectId: p.id, versionId: v.id, url: f.url, sha1: f.hashes.sha1, sha512: f.hashes.sha512, size: f.size });
    if (offered) await this.offer(id, file); return p.title;
  }
  async addFiles(id, files) { const got = []; for (const src of files) { const { dir } = this.ctx(id), buf = await tidyPack(src), file = safeName(src); fs.writeFileSync(path.join(dir, file), buf); got.push(this.put(id, { file, title: file.slice(0, -4), sha1: sha1(buf), size: buf.length })); } return got; }
  /** A pack somewhere on the internet. It is fetched once, checked, and kept like the others. */
  async addLink(id, link) {
    const { dir } = this.ctx(id); let u; try { u = new URL(String(link).trim()); } catch { throw new UserError('Paste the full link to the .zip file.'); }
    const page = /^(www\.)?modrinth\.com$/.test(u.hostname) && /^\/(?:resourcepack|project)\/([\w-]+)/.exec(u.pathname); if (page) return this.add(id, page[1]);
    if (u.protocol !== 'https:') throw new UserError('The link has to start with https://'); if (/(^|\.)dropbox\.com$/.test(u.hostname)) u.searchParams.set('dl', '1');
    const f = path.join(paths.tmp, `link-${Date.now()}.zip`);
    try {
      await download(u.href, f, { max: MAX }); const raw = fs.readFileSync(f), buf = await tidyPack(f, 'That link does not lead to a .zip file. It has to be the direct download, not a web page.'), file = safeName(decodeURIComponent(u.pathname));
      fs.writeFileSync(path.join(dir, file), buf); return this.put(id, { file, title: file.slice(0, -4), sha1: sha1(buf), size: buf.length, ...(raw.equals(buf) ? { url: u.href } : {}) });
    } finally { fs.rmSync(f, { force: true }); }
  }
  entry(id, file) { const e = this.read(id).find((x) => x.file === file); if (!e) throw new UserError('That texture pack is not there any more.'); return e; }
  toggle(id, file, on) { this.entry(id, file); this.write(id, this.read(id).map((e) => (e.file === file ? { ...e, on: !!on } : e))); if (!on) this.unoffer(id, file); }
  up(id, file) { this.entry(id, file); const l = this.read(id), i = l.findIndex((e) => e.file === file); if (i > 0) [l[i - 1], l[i]] = [l[i], l[i - 1]]; this.write(id, l); }
  async remove(id, file, trash) { const { dir } = this.ctx(id); this.entry(id, file); this.unoffer(id, file); await trash(path.join(dir, file)); this.write(id, this.read(id)); }
  /** Where a pack with this checksum is, if it is in the list. */
  fileOf(id, hash) { const { dir } = this.ctx(id), e = this.read(id).find((x) => x.sha1 === hash); return e ? path.join(dir, e.file) : null; }
  unoffer(id, file) { const { s } = this.ctx(id); if (s.cfg.texture?.sha1 === this.entry(id, file).sha1) this.texture.clear(id); }
  /** Let the server offer this pack to people who join without the friend pack. Minecraft allows one. */
  offer(id, file) {
    const { s, dir } = this.ctx(id), e = this.entry(id, file), kind = e.url ? (new URL(e.url).hostname === CDN ? 'modrinth' : 'link') : 'own'; if (kind === 'own') this.texture.keep(e.sha1, path.join(dir, file));
    return this.texture.use(s, { kind, title: e.title, version: e.version || null, icon: e.icon || null, url: e.url || null, sha1: e.sha1, size: e.size });
  }
  async updates(id) { const { s } = this.ctx(id), out = []; for (const e of this.read(id)) if (e.projectId) { const v = await this.newest(s, e.projectId).catch(() => null); if (v && v.id !== e.versionId) out.push({ name: e.title, projectId: e.projectId, version: v.version_number }); } return out; }
  /** After a version change. A pack without a newer release stays: most still work, Minecraft just calls them older. */
  async follow(id) { for (const u of await this.updates(id)) await this.add(id, u.projectId).catch(() => {}); }

  /** What goes in the friend pack: links where possible, files otherwise, and the setting that switches them on. */
  forFriends(id) { const { dir } = this.ctx(id), on = this.read(id).filter((e) => e.on); return { titles: on.map((e) => e.title), link: on.filter((e) => e.sha512 && e.url && new URL(e.url).hostname === CDN), own: on.filter((e) => !(e.sha512 && e.url && new URL(e.url).hostname === CDN)), all: on, dir }; }
}
/** Minecraft lists packs from the bottom up. Naming them as "incompatible" too only matters for older ones; it drops the rest from that list itself. */
function optionsTxt(files, dataVersion) { const q = files.map((f) => `file/${f}`).reverse(); return `${dataVersion ? `version:${dataVersion}\n` : ''}resourcePacks:${JSON.stringify(['vanilla', ...q])}\nincompatibleResourcePacks:${JSON.stringify(q)}\n`; }
module.exports = { TextureList, optionsTxt };
