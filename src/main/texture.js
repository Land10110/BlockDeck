'use strict';
// A texture pack every friend gets while joining. Java servers hand out a link: packs from Modrinth are downloaded from
// there, your own file comes from this PC through playit.gg. Bedrock servers send the pack themselves.
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const paths = require('./paths');
const { getJson, download } = require('./net');
const { tar } = require('./java');
const { zip } = require('./zip');
const { atLeast } = require('./versions');
const { UserError, isBedrock } = require('./servers');
const { find } = require('./move');

const API = 'https://api.modrinth.com/v2', J = encodeURIComponent, MAX = 250 * 1024 * 1024, PORT = 25590; // the game refuses packs over 250 MB
const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');
const filesIn = (dir, base = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesIn(path.join(dir, e.name), `${base}${e.name}/`) : e.isFile() ? [[`${base}${e.name}`, fs.readFileSync(path.join(dir, e.name))]] : []));

class Texture {
  constructor(servers) { this.servers = servers; this.store = path.join(paths.base, 'texture-packs'); this.port = null; }
  file(hash) { return path.join(this.store, `${hash}.zip`); }

  async search(id, query) {
    const s = this.servers.get(id), facets = [['project_type:resourcepack'], [`versions:${s.cfg.version}`]];
    const r = await getJson(`${API}/search?limit=12&index=${query ? 'relevance' : 'downloads'}&query=${J(String(query || '').slice(0, 100))}&facets=${J(JSON.stringify(facets))}`);
    return r.hits.map((h) => ({ id: h.project_id, slug: h.slug, title: h.title, description: h.description, downloads: h.downloads, icon: h.icon_url || null }));
  }
  async pick(id, projectId) {
    const s = this.servers.get(id), list = await getJson(`${API}/project/${J(projectId)}/version?game_versions=${J(JSON.stringify([s.cfg.version]))}`), p = await getJson(`${API}/project/${J(projectId)}`);
    const v = list.find((x) => x.version_type === 'release') || list[0], f = v && (v.files.find((x) => x.primary) || v.files[0]); if (!f) throw new UserError(`${p.title} has no version for ${s.cfg.version}.`);
    if (new URL(f.url).hostname !== 'cdn.modrinth.com') throw new UserError('That pack is not hosted on Modrinth.'); if (f.size > MAX) throw new UserError('That pack is over 250 MB, which Minecraft refuses.');
    return this.use(s, { kind: 'modrinth', title: p.title, version: v.version_number, icon: p.icon_url || null, url: f.url, sha1: f.hashes.sha1, size: f.size });
  }
  use(s, t) { this.servers.setExtra(s.cfg.id, { texture: { required: s.cfg.texture?.required ?? false, ...t } }); return this.apply(s); }

  /** A pack that already sits somewhere on the internet. It is fetched once to check it and to know its checksum. */
  async fromLink(id, link) {
    const s = this.servers.get(id); let u; try { u = new URL(String(link).trim()); } catch { throw new UserError('Paste the full link to the .zip file.'); }
    if (u.protocol !== 'https:') throw new UserError('The link has to start with https://'); if (/(^|\.)dropbox\.com$/.test(u.hostname)) u.searchParams.set('dl', '1');
    const f = path.join(paths.tmp, `link-${Date.now()}.zip`);
    try {
      await download(u.href, f, { max: MAX }); const list = await tar(['-tf', f]).catch(() => { throw new UserError('That link does not lead to a .zip file. It has to be the direct download, not a web page.'); });
      if (!list.split(/\r?\n/).some((x) => /^(\.\/)?pack\.mcmeta$/.test(x))) throw new UserError('That is not a texture pack Minecraft can load: pack.mcmeta has to be at the top of the .zip.');
      const buf = fs.readFileSync(f); return this.use(s, { kind: 'link', title: decodeURIComponent(path.basename(u.pathname)).replace(/\.zip$/i, '').slice(0, 60) || 'Texture pack', version: null, icon: null, url: u.href, sha1: sha1(buf), size: buf.length });
    } finally { fs.rmSync(f, { force: true }); }
  }

  /** Your own pack. People often zip the folder instead of what is in it; that is put right here. */
  async own(id, src) {
    const s = this.servers.get(id), tmp = path.join(paths.tmp, `tex-${Date.now()}`); if (fs.statSync(src).size > MAX) throw new UserError('That pack is over 250 MB, which Minecraft refuses.'); fs.mkdirSync(tmp);
    try {
      await tar(['-xf', src, '-C', tmp]).catch(() => { throw new UserError('That file could not be opened. Pick a .zip or .mcpack file.'); });
      if (isBedrock(s)) return this.bedrock(s, tmp, src);
      const root = find(tmp, 'pack.mcmeta', 3); if (!root) throw new UserError(find(tmp, 'manifest.json', 3) ? 'That is a Bedrock pack, and this is a Java server.' : 'That is not a Java texture pack: it has no pack.mcmeta file.');
      const buf = root === tmp ? fs.readFileSync(src) : zip(filesIn(root)), hash = sha1(buf); fs.mkdirSync(this.store, { recursive: true }); fs.writeFileSync(this.file(hash), buf);
      return this.use(s, { kind: 'own', title: path.basename(src).replace(/\.(zip|mcpack)$/i, '').slice(0, 60), version: null, icon: null, url: null, sha1: hash, size: buf.length });
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  /** Bedrock: the pack goes in the server's folder and is switched on for the world. */
  bedrock(s, tmp, src) {
    const root = find(tmp, 'manifest.json', 3); if (!root) throw new UserError(find(tmp, 'pack.mcmeta', 3) ? 'That is a Java texture pack, and this is a Bedrock server.' : 'That is not a Bedrock pack: it has no manifest.json file.');
    const m = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8').replace(/^\uFEFF/, '').replace(/^\s*\/\/.*$/gm, '')), h = m.header || {}; if (!(m.modules || []).some((x) => x.type === 'resources') || !/^[0-9a-f-]{36}$/i.test(h.uuid || '')) throw new UserError('That pack does not hold textures.');
    this.dropBedrock(s); const folder = `blockdeck_${h.uuid.toLowerCase()}`, to = path.join(s.dir, 'resource_packs', folder); fs.rmSync(to, { recursive: true, force: true }); fs.cpSync(root, to, { recursive: true });
    return this.use(s, { kind: 'bedrock', title: String(h.name || path.basename(src)).startsWith('pack.') ? path.basename(src).replace(/\.\w+$/, '') : String(h.name || path.basename(src)).slice(0, 60), version: (h.version || []).join?.('.') || null, icon: null, url: null, uuid: h.uuid, ver: h.version, folder, size: fs.statSync(src).size });
  }
  worldFile(s) { return path.join(s.dir, 'worlds', this.servers.readProps(s.cfg.id)['level-name'] || 'Bedrock level', 'world_resource_packs.json'); }
  dropBedrock(s) { const t = s.cfg.texture; if (t?.folder && /^blockdeck_[0-9a-f-]{36}$/.test(t.folder)) fs.rmSync(path.join(s.dir, 'resource_packs', t.folder), { recursive: true, force: true }); const f = this.worldFile(s); if (t?.uuid && fs.existsSync(f)) try { fs.writeFileSync(f, JSON.stringify(JSON.parse(fs.readFileSync(f, 'utf8')).filter((p) => p.pack_id !== t.uuid), null, 2)); } catch { /* the server rewrites it */ } }

  /** The address friends download your own pack from, or null while there is none. `reach` gives "host:port". */
  link(t) { const at = this.reach?.(); return t.kind === 'own' ? (at ? `http://${at}/${t.sha1}.zip` : null) : t.url; }
  /** Write the choice into the server's settings. Runs again before every start, since the address can change. */
  apply(s) {
    const t = s.cfg.texture;
    if (isBedrock(s)) {
      if (t) { const f = this.worldFile(s); fs.mkdirSync(path.dirname(f), { recursive: true }); let l = []; try { l = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* none yet */ } fs.writeFileSync(f, JSON.stringify([{ pack_id: t.uuid, version: t.ver }, ...l.filter((p) => p.pack_id !== t.uuid)], null, 2)); }
      this.servers.writeProps(s, { 'texturepack-required': !!t?.required }); return this.state(s.cfg.id);
    }
    const url = t && this.link(t), p = { 'resource-pack': url || '', 'resource-pack-sha1': url ? t.sha1 : '', 'require-resource-pack': !!(url && t.required) };
    if (atLeast(s.cfg.version, '1.17')) p['resource-pack-prompt'] = url ? JSON.stringify({ text: `${s.cfg.name} uses the texture pack "${t.title}".` }) : ''; if (atLeast(s.cfg.version, '1.20.3')) p['resource-pack-id'] = '';
    const had = this.servers.readProps(s.cfg.id); if (t || 'resource-pack' in had) this.servers.writeProps(s, p); return this.state(s.cfg.id);
  }
  require(id, on) { const s = this.servers.get(id); if (!s.cfg.texture) return null; this.servers.setExtra(id, { texture: { ...s.cfg.texture, required: !!on } }); return this.apply(s); }
  clear(id) { const s = this.servers.get(id); if (isBedrock(s)) this.dropBedrock(s); this.servers.setExtra(id, { texture: null }); return this.apply(s); }
  state(id) { const s = this.servers.get(id), t = s.cfg.texture; return t ? { kind: t.kind, title: t.title, version: t.version, icon: t.icon, size: t.size, required: !!t.required, ready: t.kind === 'bedrock' || !!this.link(t), restart: !!s.proc && s.textureStarted !== this.stamp(s) } : { kind: null, restart: !!s.proc && !!s.textureStarted }; }
  stamp(s) { const t = s.cfg.texture; return t ? `${t.sha1 || t.uuid}|${t.required}|${t.kind === 'bedrock' ? '' : this.link(t)}` : ''; }

  // ---- handing out your own file ----
  needed() { return [...this.servers.map.values()].some((s) => s.cfg.texture?.kind === 'own'); }
  /** Only answers for packs that are in use, by their exact checksum. Nothing else on this PC can be asked for. */
  listen() {
    if (this.http || !this.needed()) return Promise.resolve(this.port);
    return new Promise((res) => {
      const srv = http.createServer((q, r) => {
        const h = /^\/([0-9a-f]{40})\.zip$/.exec(q.url || '')?.[1], ok = h && [...this.servers.map.values()].some((s) => s.cfg.texture?.sha1 === h) && fs.existsSync(this.file(h)); if (!ok || !['GET', 'HEAD'].includes(q.method)) { r.writeHead(404).end(); return; }
        r.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': fs.statSync(this.file(h)).size }); if (q.method === 'HEAD') r.end(); else fs.createReadStream(this.file(h)).on('error', () => r.destroy()).pipe(r);
      });
      let p = PORT; srv.on('error', () => { if (++p > PORT + 20) { res(null); return; } srv.listen(p, '0.0.0.0'); }); srv.listen(p, '0.0.0.0', () => { this.http = srv; this.port = p; srv.requestTimeout = 20e3; res(p); });
    });
  }
  close() { this.http?.close(); this.http = null; }
}
module.exports = { Texture, sha1, PORT };
