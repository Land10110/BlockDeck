'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getJson, download } = require('./net');
const { TYPES } = require('./versions');
const { UserError } = require('./servers');

const API = 'https://api.modrinth.com/v2';
const INDEX = 'blockdeck-addons.json';
const J = encodeURIComponent;

class Mods {
  constructor(servers) { this.servers = servers; }
  ctx(id) {
    const s = this.servers.get(id), t = TYPES[s.cfg.type];
    if (!t.addons) throw new UserError('Vanilla servers cannot run mods. Switch the type to Paper (plugins) or Fabric (mods) in Settings.');
    const dir = path.join(s.dir, t.addons);
    fs.mkdirSync(dir, { recursive: true });
    return { s, t, dir, kind: t.addons === 'plugins' ? 'plugin' : 'mod' };
  }
  index(s) { try { return JSON.parse(fs.readFileSync(path.join(s.dir, INDEX), 'utf8')); } catch { return {}; } }
  saveIndex(s, ix) { fs.writeFileSync(path.join(s.dir, INDEX), JSON.stringify(ix, null, 2)); }

  list(id) {
    const { s, dir } = this.ctx(id), ix = this.index(s);
    return fs.readdirSync(dir).filter((f) => /\.jar(\.disabled)?$/i.test(f)).map((file) => {
      const key = file.replace(/\.disabled$/i, '');
      return { file, name: ix[key]?.title || key.replace(/\.jar$/i, ''), icon: ix[key]?.icon || null, version: ix[key]?.version || null, projectId: ix[key]?.projectId || null, clientToo: !!ix[key]?.clientToo, enabled: !/\.disabled$/i.test(file), size: fs.statSync(path.join(dir, file)).size };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }

  async search(id, query, offset = 0) {
    const { s, t, kind } = this.ctx(id);
    const facets = [t.loaders.map((l) => `categories:${l}`), [`versions:${s.cfg.version}`], [`project_type:${kind}`], ['server_side:required', 'server_side:optional']];
    const r = await getJson(`${API}/search?limit=20&offset=${Number(offset) || 0}&index=${query ? 'relevance' : 'downloads'}&query=${J(String(query || '').slice(0, 100))}&facets=${J(JSON.stringify(facets))}`);
    return { total: r.total_hits, hits: r.hits.map((h) => ({ id: h.project_id, slug: h.slug, title: h.title, description: h.description, author: h.author, downloads: h.downloads, icon: h.icon_url || null, clientToo: kind === 'mod' && h.client_side === 'required' })) };
  }

  async versionsFor(projectId, s, t) {
    const list = await getJson(`${API}/project/${J(projectId)}/version?game_versions=${J(JSON.stringify([s.cfg.version]))}&loaders=${J(JSON.stringify(t.loaders))}`);
    return list.find((v) => v.version_type === 'release') || list[0] || null;
  }
  async install(id, projectId) {
    const added = [], missing = [], seen = new Set();
    await this.installOne(id, { projectId }, added, missing, seen, true);
    return { added, missing, needsRestart: !!this.servers.get(id).proc };
  }
  /** Install one exact release (already looked up), plus what it depends on. */
  async installVersion(id, projectId, version, oldFile) {
    const added = [], missing = [];
    const file = await this.installOne(id, { projectId, version }, added, missing, new Set(), true);
    if (oldFile && oldFile.replace(/\.disabled$/i, '') !== file) { const { dir } = this.ctx(id); this.unlink(dir, oldFile.replace(/\.disabled$/i, '')); }
    return { file, added, missing };
  }
  async installOne(id, want, added, missing, seen, top) {
    const { s, t, dir, kind } = this.ctx(id);
    let v = want.version || null;
    if (!v && want.versionId) { v = await getJson(`${API}/version/${J(want.versionId)}`); if (!v.game_versions.includes(s.cfg.version)) v = null; }
    const pid = want.projectId || v?.project_id;
    if (!pid || seen.has(pid)) return;
    seen.add(pid);
    if (!top && Object.entries(this.index(s)).some(([f, e]) => e.projectId === pid && fs.existsSync(path.join(dir, f)))) return;
    const project = await getJson(`${API}/project/${J(pid)}`);
    v ||= await this.versionsFor(pid, s, t);
    if (!v) { if (top) throw new UserError(`${project.title} has no release for ${s.cfg.version} yet.`); missing.push(project.title); return; }
    const file = v.files.find((f) => f.primary) || v.files[0];
    const name = path.basename(file.filename);
    if (!/^[^<>:"/\\|?*]+\.jar$/i.test(name)) throw new UserError('That download is not a normal .jar file, so it was skipped.');
    if (new URL(file.url).hostname !== 'cdn.modrinth.com') throw new UserError('That download is not hosted on Modrinth, so it was skipped.');
    await download(file.url, path.join(dir, name), { hash: { algo: 'sha512', value: file.hashes.sha512 } });
    const ix = this.index(s);
    for (const [f, e] of Object.entries(ix)) if (e.projectId === pid && f !== name) { this.unlink(dir, f); delete ix[f]; }
    ix[name] = { projectId: pid, versionId: v.id, version: v.version_number, title: project.title, icon: project.icon_url || null, clientToo: kind === 'mod' && project.client_side === 'required' };
    this.saveIndex(s, ix);
    added.push(project.title);
    for (const d of v.dependencies || []) if (d.dependency_type === 'required') await this.installOne(id, { projectId: d.project_id, versionId: d.version_id }, added, missing, seen, false);
    return name;
  }
  fileOf(v) { return path.basename((v.files.find((f) => f.primary) || v.files[0]).filename); }
  unlink(dir, f) {
    for (const x of [f, `${f}.disabled`]) {
      try { fs.rmSync(path.join(dir, x), { force: true }); }
      catch (e) { if (/EBUSY|EPERM/.test(e.code)) throw new UserError('The running server is using that file. Stop the server first.'); throw e; }
    }
  }
  file(dir, f) { if (path.basename(f) !== f || !/\.jar(\.disabled)?$/i.test(f)) throw new UserError('That is not an add-on file.'); return path.join(dir, f); }
  toggle(id, f, on) {
    const { dir } = this.ctx(id), from = this.file(dir, f);
    const to = on ? from.replace(/\.disabled$/i, '') : from.replace(/(\.disabled)?$/i, '.disabled');
    try { if (from !== to) fs.renameSync(from, to); }
    catch (e) { if (/EBUSY|EPERM/.test(e.code)) throw new UserError('The running server is using that file. Stop the server first.'); throw e; }
  }
  async remove(id, f, trash) {
    const { s, dir } = this.ctx(id);
    try { await trash(this.file(dir, f)); } catch { throw new UserError('Could not remove that file. If the server is on, stop it first.'); }
    const ix = this.index(s); delete ix[f.replace(/\.disabled$/i, '')]; this.saveIndex(s, ix);
  }
  addLocal(id, files) {
    const { dir } = this.ctx(id); const ok = [];
    for (const f of files) {
      if (!/\.jar$/i.test(f)) throw new UserError(`${path.basename(f)} is not a .jar file.`);
      fs.copyFileSync(f, path.join(dir, path.basename(f))); ok.push(path.basename(f));
    }
    return ok;
  }
  /** Give files that did not come from the Mods tab their proper names and pictures. */
  async identify(id) {
    const { s, kind } = this.ctx(id), ix = this.index(s), all = Object.entries(this.hashes(id)).filter(([, m]) => !ix[m.file.replace(/\.disabled$/i, '')]); if (!all.length) return;
    const known = await getJson(`${API}/version_files`, { method: 'POST', body: { hashes: all.map(([h]) => h), algorithm: 'sha512' } }), ids = [...new Set(Object.values(known).map((v) => v.project_id))], info = {};
    for (let i = 0; i < ids.length; i += 100) for (const p of await getJson(`${API}/projects?ids=${J(JSON.stringify(ids.slice(i, i + 100)))}`)) info[p.id] = p;
    for (const [h, m] of all) { const v = known[h], p = v && info[v.project_id]; if (p) ix[m.file.replace(/\.disabled$/i, '')] = { projectId: p.id, versionId: v.id, version: v.version_number, title: p.title, icon: p.icon_url || null, clientToo: kind === 'mod' && p.client_side === 'required' }; }
    this.saveIndex(s, ix);
  }
  hashes(id) {
    const { dir } = this.ctx(id), out = {};
    for (const m of this.list(id)) out[crypto.createHash('sha512').update(fs.readFileSync(path.join(dir, m.file))).digest('hex')] = m;
    return out;
  }
  /** What would happen to each add-on if this server moved to another Minecraft version. */
  async plan(id, type, version, skip = []) {
    const s = this.servers.get(id), t = TYPES[type];
    // Plugins and mods live in different folders, so nothing carries over between them.
    if (!t.addons || t.addons !== TYPES[s.cfg.type].addons) return { ready: [], missing: [], unknown: [] };
    const all = this.hashes(id), mine = Object.fromEntries(Object.entries(all).filter(([, m]) => !skip.includes(m.file.replace(/\.disabled$/i, ''))));
    const hashes = Object.keys(mine), ready = [], missing = [], unknown = [];
    if (!hashes.length) return { ready, missing, unknown };
    const ask = (route, extra) => getJson(`${API}/${route}`, { method: 'POST', body: { hashes, algorithm: 'sha512', ...extra } });
    const known = await ask('version_files', {});
    const next = await ask('version_files/update', { loaders: t.loaders, game_versions: [version] });
    for (const h of hashes) {
      const m = mine[h], v = next[h];
      if (v?.game_versions.includes(version)) ready.push({ file: m.file, name: m.name, enabled: m.enabled, version: v });
      else (known[h] ? missing : unknown).push({ file: m.file, name: m.name, enabled: m.enabled });
    }
    return { ready, missing, unknown };
  }
  async updates(id) {
    const { s, t } = this.ctx(id), hashes = this.hashes(id);
    if (!Object.keys(hashes).length) return [];
    const r = await getJson(`${API}/version_files/update`, { method: 'POST', body: { hashes: Object.keys(hashes), algorithm: 'sha512', loaders: t.loaders, game_versions: [s.cfg.version] } });
    return Object.entries(r).filter(([h, v]) => hashes[h] && v.version_type === 'release' && !v.files.some((f) => f.hashes.sha512 === h)).map(([h, v]) => ({ file: hashes[h].file, name: hashes[h].name, projectId: v.project_id, version: v.version_number }));
  }
}
module.exports = { Mods };
