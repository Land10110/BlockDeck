'use strict';
// Everything BlockDeck owns lives in one folder in the user's home, where it is easy to
// find and is not synced by OneDrive (syncing a running world corrupts it).
const path = require('path');
const os = require('os');
const fs = require('fs');

const base = process.env.BLOCKDECK_DATA || path.join(os.homedir(), 'BlockDeck');
const p = {
  base,
  servers: path.join(base, 'servers'),
  java: path.join(base, 'java'),
  backups: path.join(base, 'backups'),
  tunnel: path.join(base, 'tunnel'),
  tmp: path.join(base, 'tmp'),
  app: path.join(base, 'app'),
};
function ensure() { for (const d of Object.values(p)) fs.mkdirSync(d, { recursive: true }); }

/** Resolve a user-supplied relative path and refuse anything outside `root`. */
function inside(root, rel) {
  const r = path.resolve(root);
  const full = path.resolve(r, String(rel || '.'));
  if (full !== r && !full.startsWith(r + path.sep)) throw new Error('That path is outside the server folder.');
  return full;
}
module.exports = { ...p, ensure, inside };
