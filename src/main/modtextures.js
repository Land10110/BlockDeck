'use strict';
// Some mods only live on the server but carry pictures, models and sounds that players must have to see things right.
// Those are taken out of the mods and made into one texture pack that everyone downloads while joining.
const fs = require('fs');
const path = require('path');
const { zip, unzip } = require('./zip');
const { sha1, MAX } = require('./texture');
const { TYPES, atLeast } = require('./versions');
const { UserError, isBedrock } = require('./servers');

// What players see or hear. A mod's own icon and its translations alone are no reason to make everyone download something.
const LOOK = /^assets\/[^/]+\/(?:(?:textures|models|items|blockstates|font|sounds|equipment|particles)\/.|sounds\.json$)/;
// The number Minecraft expects in a texture pack, for servers whose own files are not there yet.
const FORMATS = [['1.21.11', 75], ['1.21.9', 69], ['1.21.7', 64], ['1.21.6', 63], ['1.21.5', 55], ['1.21.4', 46], ['1.21.2', 42], ['1.21', 34], ['1.20.5', 32], ['1.20.3', 22], ['1.20.2', 18], ['1.20', 15], ['1.19.4', 13], ['1.19.3', 12], ['1.19', 9], ['1.18', 8], ['1.17', 7], ['1.16.2', 6], ['1.15', 5], ['1.13', 4], ['1.11', 3], ['1.9', 2]];
const json = (b) => JSON.parse(b.toString('utf8').replace(/^\uFEFF/, ''));

/** Read the number from the server's own copy of Minecraft. */
function packFormat(s) {
  const v = s.cfg.version, lib = path.join('libraries', 'net', 'minecraft', 'server'), in_ = (d) => { try { return fs.readdirSync(path.join(s.dir, d)).filter((f) => f.endsWith('.jar')).map((f) => path.join(d, f)); } catch { return []; } };
  for (const f of [path.join('versions', v, `server-${v}.jar`), path.join('.fabric', 'server', `${v}-server.jar`), path.join('cache', `mojang_${v}.jar`), ...in_(path.join(lib, v)), 'server.jar']) try {
    const d = json(unzip(path.join(s.dir, f)).get('version.json')()), p = d.pack_version; if (d.id !== v) continue;
    if (p?.resource_major) return [p.resource_major, p.resource_minor || 0]; const n = typeof p === 'number' ? p : p?.resource; if (n) return [n, 0];
  } catch { /* another kind of server */ }
  return [FORMATS.find(([from]) => atLeast(v, from))?.[1] || 1, 0];
}
function mcmeta(s) { const [n, m] = packFormat(s), at = m ? [n, m] : n; return JSON.stringify({ pack: { description: `Textures for ${s.cfg.name}`, pack_format: n, ...(n >= 65 ? { min_format: at, max_format: [n, 999] } : {}) } }, null, 2); }

/** Lay one pack over another. Lists that several mods add to are joined, the way the game does it with separate packs. */
function lay(into, name, data) {
  const old = into.get(name), kind = old && (/^assets\/[^/]+\/(?:(lang|font|atlases)\/.+|(sounds))\.json$/.exec(name) || []), k = kind && (kind[1] || kind[2]);
  if (k) try {
    const a = json(old), b = json(data); let j = { ...a, ...b }; if (k === 'font') j = { ...j, providers: [...(b.providers || []), ...(a.providers || [])] }; if (k === 'atlases') j = { ...j, sources: [...(a.sources || []), ...(b.sources || [])] };
    into.set(name, Buffer.from(JSON.stringify(j))); return;
  } catch { /* not readable, so the newer one wins */ }
  into.set(name, data);
}

class ModTextures {
  constructor(servers, mods, texture, textures) { this.servers = servers; this.mods = mods; this.texture = texture; this.textures = textures; this.seen = new Map(); this.asked = new Set(); }
  can(s) { return !isBedrock(s) && !!TYPES[s.cfg.type].addons; }
  /** What one mod carries. Remembered until the file changes. */
  look(file) {
    const st = fs.statSync(file), key = `${st.size}|${st.mtimeMs}`, was = this.seen.get(file); if (was?.key === key) return was; const r = { key, files: 0, server: false, name: null };
    try { const z = unzip(file); for (const n of z.keys()) if (LOOK.test(n)) r.files++; if (r.files && z.has('fabric.mod.json')) { const d = json(z.get('fabric.mod.json')()); r.server = d.environment === 'server'; r.name = String(d.name || '').slice(0, 60) || null; } } catch { /* not a readable mod */ }
    this.seen.set(file, r); return r;
  }
  /** The mods that carry textures, and whether everyone gets them.
   *  A mod that is not on Modrinth is taken along: nobody can look up what it needs. One that is there says so itself. */
  list(id) {
    const s = this.servers.get(id); if (!this.can(s)) return []; const { dir } = this.mods.ctx(id), pick = s.cfg.modPack?.pick || {};
    return this.mods.list(id).filter((m) => m.enabled).map((m) => { const l = this.look(path.join(dir, m.file)); return l.files ? { file: m.file, key: l.key, name: m.projectId ? m.name : l.name || m.name, icon: m.icon, files: l.files, on: pick[m.file] ?? (l.server || !m.projectId) } : null; }).filter(Boolean);
  }
  /** Make the pack if a mod needs one. Runs before every start and when something changes; the same mods give the same file. */
  async build(id) {
    const s = this.servers.get(id); if (!this.can(s)) return null; const strange = this.mods.list(id).filter((m) => m.enabled && !m.projectId).map((m) => `${id}|${m.file}|${m.size}`); if (strange.some((k) => !this.asked.has(k))) { await this.mods.identify(id).catch(() => {}); for (const k of strange) this.asked.add(k); }
    const { dir } = this.mods.ctx(id), on = this.list(id).filter((m) => m.on), old = s.cfg.modPack || {}; let made = null, why = null;
    const sig = sha1(JSON.stringify([s.cfg.name, packFormat(s), s.cfg.texture?.sha1, on.map((m) => [m.file, m.key])])); if (on.length && old.sig === sig && old.sha1 && fs.existsSync(this.texture.file(old.sha1))) return old;
    if (on.length) {
      const files = new Map(), top = s.cfg.texture && this.textures.fileOf(id, s.cfg.texture.sha1);
      for (const m of on) { const z = unzip(fs.readFileSync(path.join(dir, m.file))); for (const [n, get] of z) if (n.startsWith('assets/') && !n.includes('..')) lay(files, n, get()); }
      files.set('pack.mcmeta', Buffer.from(mcmeta(s))); if (top) for (const [n, get] of unzip(fs.readFileSync(top))) lay(files, n, get()); // the game takes one pack, so the one you offer goes on top of it
      const data = zip([...files].sort(([a], [b]) => (a < b ? -1 : 1)));
      if (data.length > MAX) why = 'The textures of your mods are over 250 MB together, which Minecraft refuses. Skip some of them on the Mods tab, under Texture packs.';
      else { const names = on.map((m) => m.name); made = { sig, sha1: sha1(data), size: data.length, title: [...names, top && s.cfg.texture.title].filter(Boolean).slice(0, 3).join(', '), mods: names, with: top ? s.cfg.texture.title : null }; this.texture.put(made.sha1, data); }
    }
    const mine = s.cfg.texture || old.sha1, by = this.servers.readProps(id)['resource-pack']; if (by && !mine) made = null; // someone set up a pack by hand; leave it
    const next = { pick: old.pick || {}, required: old.required !== false, ...(made || {}) }; if (JSON.stringify(next) !== JSON.stringify(old) && (made || old.pick)) this.servers.setExtra(id, { modPack: next });
    if (old.sha1 && !made) this.texture.apply(s); this.texture.tidy(); if (why) throw new UserError(why); return made;
  }
  async choose(id, file, on) { const s = this.servers.get(id), m = this.list(id).find((x) => x.file === file); if (!m) return; const p = s.cfg.modPack || {}; this.servers.setExtra(id, { modPack: { ...p, pick: { ...p.pick, [file]: !!on } } }); await this.build(id); }
}
module.exports = { ModTextures, packFormat, mcmeta, lay, LOOK };
