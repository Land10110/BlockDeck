'use strict';
// A texture pack the server offers while someone joins. Java servers hand out a link: packs from Modrinth are downloaded
// from there, an own file comes from this PC (sender.js). Bedrock servers send the pack themselves.
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const paths = require('./paths');
const { tar } = require('./java');
const { zip } = require('./zip');
const { atLeast } = require('./versions');
const { UserError, isBedrock } = require('./servers');
const { find } = require('./move');

const MAX = 250 * 1024 * 1024, PORT = 25590; // the game refuses packs over 250 MB
const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');
const filesIn = (dir, base = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesIn(path.join(dir, e.name), `${base}${e.name}/`) : e.isFile() ? [[`${base}${e.name}`, fs.readFileSync(path.join(dir, e.name))]] : []));

/** Read a Java texture pack. People often zip the folder instead of what is in it; that is put right here. */
async function tidyPack(src, notZip = 'That file could not be opened. Pick a .zip file.') {
  if (fs.statSync(src).size > MAX) throw new UserError('That pack is over 250 MB, which Minecraft refuses.'); const tmp = path.join(paths.tmp, `tex-${Date.now()}`); fs.mkdirSync(tmp);
  try {
    await tar(['-xf', src, '-C', tmp]).catch(() => { throw new UserError(notZip); });
    const root = find(tmp, 'pack.mcmeta', 3); if (!root) throw new UserError(find(tmp, 'manifest.json', 3) ? 'That is a Bedrock pack, and this is a Java server.' : 'That is not a Java texture pack: it has no pack.mcmeta file.');
    return root === tmp ? fs.readFileSync(src) : zip(filesIn(root));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

class Texture {
  constructor(servers) { this.servers = servers; this.store = path.join(paths.base, 'texture-packs'); this.port = null; }
  file(hash) { return path.join(this.store, `${hash}.zip`); }

  /** What a Java server hands out: the textures its mods need (with the pack you offer on top), or else just that pack. */
  given(s) { const m = s.cfg.modPack; return m?.sha1 && !isBedrock(s) ? { kind: 'own', sha1: m.sha1, title: m.title, size: m.size, required: m.required !== false, mods: m.mods } : s.cfg.texture; }
  /** Checksums that may be asked for: today's pack, and the one a running server still names since it started. */
  giving(s) { return [this.given(s)?.sha1, s.proc && s.textureStarted?.split('|')[0]].filter(Boolean); }
  use(s, t) { this.servers.setExtra(s.cfg.id, { texture: { required: s.cfg.texture?.required ?? false, ...t } }); return this.apply(s); }

  /** Keep a copy to hand out under its checksum. */
  keep(hash, from) { fs.mkdirSync(this.store, { recursive: true }); if (!fs.existsSync(this.file(hash))) fs.copyFileSync(from, this.file(hash)); }
  put(hash, data) { fs.mkdirSync(this.store, { recursive: true }); if (!fs.existsSync(this.file(hash))) { const t = `${this.file(hash)}.part`; fs.writeFileSync(t, data); fs.renameSync(t, this.file(hash)); } }
  /** Forget copies no server uses any more. */
  tidy() { const used = new Set([...this.servers.map.values()].flatMap((s) => [s.cfg.texture?.sha1, ...this.giving(s)])); try { for (const f of fs.readdirSync(this.store)) if (/^[0-9a-f]{40}\.zip$/.test(f) && !used.has(f.slice(0, 40))) fs.rmSync(path.join(this.store, f), { force: true }); } catch { /* none yet, or still being sent */ } }
  async own(id, src) {
    const s = this.servers.get(id), tmp = path.join(paths.tmp, `tex-${Date.now()}`); if (fs.statSync(src).size > MAX) throw new UserError('That pack is over 250 MB, which is too big.'); fs.mkdirSync(tmp);
    try { await tar(['-xf', src, '-C', tmp]).catch(() => { throw new UserError('That file could not be opened. Pick a .mcpack or .zip file.'); }); return this.bedrock(s, tmp, src); } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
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

  /** The address friends download your own pack from, or null while there is none. `reach` gives the start of the link. */
  link(t) { const at = this.reach?.(); return t.kind === 'own' ? (at ? `${at}/${t.sha1}.zip` : null) : t.url; }
  /** Write the choice into the server's settings. Runs again before every start, since the address can change. */
  apply(s) {
    const t = this.given(s);
    if (isBedrock(s)) {
      if (t) { const f = this.worldFile(s); fs.mkdirSync(path.dirname(f), { recursive: true }); let l = []; try { l = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* none yet */ } fs.writeFileSync(f, JSON.stringify([{ pack_id: t.uuid, version: t.ver }, ...l.filter((p) => p.pack_id !== t.uuid)], null, 2)); }
      this.servers.writeProps(s, { 'texturepack-required': !!t?.required }); return this.state(s.cfg.id);
    }
    const url = t && this.link(t), p = { 'resource-pack': url || '', 'resource-pack-sha1': url ? t.sha1 : '', 'require-resource-pack': !!(url && t.required) };
    if (atLeast(s.cfg.version, '1.17')) p['resource-pack-prompt'] = url ? JSON.stringify({ text: t.mods ? `${s.cfg.name} needs these textures: ${t.title}.` : `${s.cfg.name} uses the texture pack "${t.title}".` }) : ''; if (atLeast(s.cfg.version, '1.20.3')) p['resource-pack-id'] = '';
    const had = this.servers.readProps(s.cfg.id); if (t || 'resource-pack' in had) this.servers.writeProps(s, p); return this.state(s.cfg.id);
  }
  require(id, on) { const s = this.servers.get(id); if (this.given(s)?.mods) { this.servers.setExtra(id, { modPack: { ...s.cfg.modPack, required: !!on } }); return this.apply(s); } if (!s.cfg.texture) return null; this.servers.setExtra(id, { texture: { ...s.cfg.texture, required: !!on } }); return this.apply(s); }
  clear(id) { const s = this.servers.get(id); if (isBedrock(s)) this.dropBedrock(s); this.servers.setExtra(id, { texture: null }); return this.apply(s); }
  state(id) { const s = this.servers.get(id), t = this.given(s); return t ? { kind: t.kind, title: t.title, version: t.version, icon: t.icon, mods: t.mods || null, size: t.size, required: !!t.required, ready: t.kind === 'bedrock' || !!this.link(t), restart: !!s.proc && s.textureStarted !== this.stamp(s) } : { kind: null, restart: !!s.proc && !!s.textureStarted }; }
  stamp(s) { const t = this.given(s); return t ? `${t.sha1 || t.uuid}|${t.required}|${t.kind === 'bedrock' ? '' : this.link(t)}` : ''; }

  // ---- handing out your own file ----
  needed() { return [...this.servers.map.values()].some((s) => this.given(s)?.kind === 'own'); }
  /** Only answers for packs that are in use, by their exact checksum. Nothing else on this PC can be asked for. */
  listen() {
    if (this.http || !this.needed()) return Promise.resolve(this.port);
    return new Promise((res) => {
      const srv = http.createServer((q, r) => {
        const h = /^\/([0-9a-f]{40})\.zip$/.exec(q.url || '')?.[1], ok = h && [...this.servers.map.values()].some((s) => this.giving(s).includes(h)) && fs.existsSync(this.file(h)); if (!ok || !['GET', 'HEAD'].includes(q.method)) { r.writeHead(404).end(); return; }
        r.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': fs.statSync(this.file(h)).size }); if (q.method === 'HEAD') r.end(); else fs.createReadStream(this.file(h)).on('error', () => r.destroy()).pipe(r);
      });
      let p = PORT; srv.on('error', () => { if (++p > PORT + 20) { res(null); return; } srv.listen(p, '0.0.0.0'); }); srv.listen(p, '0.0.0.0', () => { this.http = srv; this.port = p; srv.requestTimeout = 20e3; res(p); });
    });
  }
  close() { this.http?.close(); this.http = null; }
}
module.exports = { Texture, tidyPack, sha1, PORT, MAX };
