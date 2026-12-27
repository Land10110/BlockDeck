'use strict';
// Is there a newer BlockDeck? GitHub publishes each installer with its checksum, which is checked before anything runs.
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const { getJson, download } = require('./net');
const { compare } = require('./versions');
const FEED = 'https://api.github.com/repos/Land10110/BlockDeck/releases/latest';
async function look(current, get = getJson) {
  const r = await get(FEED), version = String(r.tag_name || '').replace(/^v/, ''); if (!/^\d+(\.\d+)+$/.test(version) || compare(version, current) <= 0) return null;
  const a = (r.assets || []).find((x) => /^BlockDeck-Setup-[\d.]+\.exe$/.test(x.name)), sha256 = /^sha256:([0-9a-f]{64})$/.exec(a?.digest || '')?.[1];
  const url = a?.browser_download_url || ''; if (!sha256 || !url.startsWith('https://github.com/Land10110/BlockDeck/releases/download/')) return null;
  return { version, url, sha256, notes: String(r.body || '').split('**Install:**')[0].trim().slice(0, 3000) };
}
async function fetchInstaller(u, onProgress) { const f = path.join(paths.tmp, `BlockDeck-Setup-${u.version}.exe`); fs.rmSync(f, { force: true }); await download(u.url, f, { hash: { algo: 'sha256', value: u.sha256 }, onProgress: (d, t) => onProgress?.(t ? d / t : null) }); return f; }
module.exports = { look, fetchInstaller };
