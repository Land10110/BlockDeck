'use strict';
// Lets Bedrock players join a Java server, with Geyser (translates the game) and Floodgate
// (lets them in without a Java account). Which versions work is read from the projects' own
// release lists, so new Minecraft versions need no BlockDeck update.
const fs = require('fs');
const path = require('path');
const { cachedJson, getJson, download } = require('./net');
const { compare, atLeast } = require('./versions');
const { UserError } = require('./servers');

const GEYSER = 'wKkoqHrH', FLOODGATE = 'bWrNNfkb', VIAVERSION = 'P1OZGk5p';
const API = 'https://api.modrinth.com/v2';
const FLOODGATE_SITE = 'https://download.geysermc.org/v2/projects/floodgate/versions/latest/builds/latest';
const SIGNALING = 'https://nethernet.playit.gg';
const LOADER = { paper: 'paper', purpur: 'paper', fabric: 'fabric', neoforge: 'neoforge' };
const NAMES = { fabric: 'Fabric', neoforge: 'NeoForge' };

const releases = (project, loader) => cachedJson(`${API}/project/${project}/version?loaders=${encodeURIComponent(JSON.stringify([loader]))}`, 30 * 60e3);
const top = (list) => [...list].sort(compare).at(-1);

/** Can this kind of server have crossplay? Only the newest Geyser counts: phones always run the newest Bedrock. */
async function support(type, version) {
  const loader = LOADER[type];
  if (!loader) return { ok: false, why: 'Crossplay needs a Paper, Purpur, Fabric or NeoForge server.' };
  const newest = (await releases(GEYSER, loader))[0];
  if (!newest) return { ok: false, why: 'Geyser has no download for this kind of server right now.' };
  const games = newest.game_versions.filter((v) => /^\d+(\.\d+)+$/.test(v)), max = top(games), min = [...games].sort(compare)[0];
  if (compare(version, max) > 0) return { ok: false, why: `Geyser does not support ${version} yet. It usually follows within days, and this button will start working by itself.` };
  if (loader !== 'paper') {
    // The mod versions run on one Minecraft version only.
    if (!games.includes(version)) return { ok: false, why: `On ${NAMES[loader]}, Geyser only runs on Minecraft ${max}, and this server is on ${version}. Update this server, or make a Paper server, where older versions work too.` };
    return { ok: true, geyser: newest, speaks: max };
  }
  if (!atLeast(version, min)) return { ok: false, why: `Geyser needs Minecraft ${min} or newer, and this server is on ${version}.` };
  return { ok: true, geyser: newest, speaks: max, via: version !== max };
}

class Crossplay {
  constructor(servers, mods) { this.servers = servers; this.mods = mods; }

  async state(id) {
    const s = this.servers.get(id), on = !!s.cfg.crossplay && !s.cfg.crossplay.paused;
    const sup = await support(s.cfg.type, s.cfg.version).catch((e) => ({ ok: false, why: e.message }));
    return { on, ok: sup.ok, why: sup.why || null, port: s.cfg.crossplay?.port || null, ready: !!s.crossReady, needsRestart: on && !!s.proc && s.crossStarted !== this.stamp(s), clientMods: s.cfg.type === 'fabric' || s.cfg.type === 'neoforge' ? this.mods.list(id).filter((m) => m.enabled && m.clientToo).map((m) => m.name) : [] };
  }
  /** Changes when a restart is needed to pick something up. */
  stamp(s) { return s.cfg.crossplay ? `${s.cfg.crossplay.port}|${s.cfg.crossplay.token || ''}` : ''; }

  async enable(id) {
    const s = this.servers.get(id), sup = await support(s.cfg.type, s.cfg.version);
    if (!sup.ok) throw new UserError(sup.why);
    const loader = LOADER[s.cfg.type], added = [];
    const files = [...new Set([...(s.cfg.crossplay?.files || [])])];
    const put = async (projectId, v) => { const r = await this.mods.installVersion(id, projectId, v); added.push(...r.added); files.push(r.file); };
    await put(GEYSER, sup.geyser);
    if (loader === 'paper') files.push(await this.floodgatePlugin(id));
    else {
      const v = (await releases(FLOODGATE, loader)).find((x) => x.game_versions.includes(s.cfg.version));
      if (!v) throw new UserError(`Floodgate has no release for ${s.cfg.version} yet. Try again in a few days.`);
      await put(FLOODGATE, v);
    }
    if (sup.via) {
      const ok = (await releases(VIAVERSION, loader)).filter((v) => v.game_versions.includes(s.cfg.version) && v.game_versions.includes(sup.speaks));
      const v = ok.find((x) => x.version_type === 'release') || ok[0];
      if (!v) throw new UserError(`ViaVersion, which Geyser needs on ${s.cfg.version}, is not ready for this version yet.`);
      await put(VIAVERSION, v);
    }
    // Bedrock players have no Mojang chat key, so a server that insists on one would silence them.
    if (atLeast(s.cfg.version, '1.19')) this.servers.writeProps(s, { 'enforce-secure-profile': false });
    const port = s.cfg.crossplay?.port || (await this.servers.freePort(true));
    this.servers.setExtra(id, { crossplay: { ...s.cfg.crossplay, port, files: [...new Set(files)], paused: false, checkedAt: Date.now() } });
    return { added: [...added, ...(loader === 'paper' ? ['Floodgate'] : [])], needsRestart: !!s.proc };
  }
  /** Floodgate's Paper plugin is only on its own site. */
  async floodgatePlugin(id) {
    const { s, dir } = this.mods.ctx(id), b = await getJson(FLOODGATE_SITE), d = b.downloads.spigot;
    await download(`${FLOODGATE_SITE}/downloads/spigot`, path.join(dir, 'floodgate-spigot.jar'), { hash: { algo: 'sha256', value: d.sha256 } });
    const ix = this.mods.index(s);
    ix['floodgate-spigot.jar'] = { version: `${b.version} build ${b.build}`, title: 'Floodgate', icon: null, clientToo: false };
    this.mods.saveIndex(s, ix);
    return 'floodgate-spigot.jar';
  }
  async disable(id, trash) {
    const s = this.servers.get(id);
    if (s.proc) throw new UserError('Stop the server first.');
    for (const m of this.mods.list(id)) if (s.cfg.crossplay?.files.includes(m.file.replace(/\.disabled$/i, ''))) await this.mods.remove(id, m.file, trash);
    if (atLeast(s.cfg.version, '1.19')) this.servers.writeProps(s, { 'enforce-secure-profile': true });
    this.servers.setExtra(id, { crossplay: null });
  }

  /** Phones update themselves, and an old Geyser then turns them away. So look for a newer one before a start, once a day. */
  async freshen(s) {
    const c = s.cfg.crossplay;
    if (!c || c.paused || Date.now() - (c.checkedAt || 0) < 24 * 3600e3) return;
    try {
      const sup = await support(s.cfg.type, s.cfg.version), id = s.cfg.id;
      const have = Object.values(this.mods.index(s)).find((e) => e.projectId === GEYSER)?.versionId;
      if (sup.ok && have !== sup.geyser.id) {
        this.servers.note(s, 'Updating Geyser, so phones with the newest Minecraft can join');
        const { file } = await this.mods.installVersion(id, GEYSER, sup.geyser);
        c.files = [...new Set([...c.files, file])];
      }
      this.servers.setExtra(id, { crossplay: { ...s.cfg.crossplay, files: c.files, checkedAt: Date.now() } });
    } catch (e) { this.servers.note(s, `Could not check for a newer Geyser: ${e.message}`, 'warn'); }
  }
  /** Geyser reads these at every start and lays them over its own config file. */
  env(s) {
    const c = s.cfg.crossplay;
    if (!c || c.paused) return {};
    s.crossReady = false; s.crossStarted = this.stamp(s);
    return {
      GEYSER_BEDROCK_PORT: String(c.port), GEYSER_BEDROCK_WEBRTC_PORT: '0', GEYSER_BEDROCK_TRANSPORT: 'nethernet', GEYSER_BEDROCK_CLONE_REMOTE_PORT: 'false',
      GEYSER_JAVA_AUTH_TYPE: 'floodgate', GEYSER_GAMEPLAY_SERVER_NAME: s.cfg.name,
      // Copying the Java message over puts quote marks around it on phones, so say the name directly.
      GEYSER_MOTD_PASSTHROUGH_MOTD: 'false', GEYSER_MOTD_PRIMARY_MOTD: s.cfg.name, GEYSER_MOTD_SECONDARY_MOTD: 'Java and Bedrock', GEYSER_BEDROCK_SIGNALING_STUN_DISCOVERY: 'false',
      // Home players come straight in (builtin); everyone else arrives through playit.gg (nxs).
      ...(c.token ? { GEYSER_BEDROCK_SIGNALING_MODE: 'hybrid', GEYSER_BEDROCK_SIGNALING_NXS_ENDPOINT: SIGNALING, GEYSER_BEDROCK_SIGNALING_NXS_TOKEN: c.token } : { GEYSER_BEDROCK_SIGNALING_MODE: 'builtin' }),
    };
  }
}
module.exports = { Crossplay, support, GEYSER, FLOODGATE, VIAVERSION };
