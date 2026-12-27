'use strict';
const versions = require('./versions');

/** Move a server to another version: back up, install, then bring its add-ons along. */
module.exports = ({ servers, mods, backups, crossplay, textures }) => async function changeVersion(id, change) {
  const s = servers.get(id), was = !!s.proc, cross = s.cfg.crossplay;
  const plan = await mods.plan(id, change.type, change.version, cross?.files);
  await servers.stop(id);
  await backups.create(id, 'before-version-change').catch((e) => { if (!/nothing to back up/.test(e.message)) throw e; });
  await servers.install(id, change);
  const off = [];
  for (const m of plan.ready) { await mods.installVersion(id, m.version.project_id, m.version, m.file); if (!m.enabled) mods.toggle(id, mods.fileOf(m.version), false); }
  for (const m of [...plan.missing, ...plan.unknown]) if (m.enabled) { mods.toggle(id, m.file, false); off.push(m.name); }
  if (cross) await crossplay.enable(id).catch((e) => { off.push('Crossplay'); if (versions.TYPES[change.type].addons) for (const m of mods.list(id)) if (cross.files.includes(m.file)) mods.toggle(id, m.file, false); servers.setExtra(id, { crossplay: { ...cross, paused: true } }); servers.note(s, `Crossplay is off for now: ${e.message}`, 'warn'); });
  if (!versions.TYPES[change.type].bedrock) await textures?.follow(id).catch(() => {});
  if (off.length) servers.note(s, `Turned off because they are not ready for ${change.version}: ${off.join(', ')}. You can turn them on again on the ${versions.TYPES[change.type].addons === 'plugins' ? 'Plugins' : 'Mods'} tab.`, 'warn');
  return { updated: plan.ready.map((m) => m.name), off, was };
};
