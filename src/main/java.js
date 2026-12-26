'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const paths = require('./paths');
const { getJson, download } = require('./net');

const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
const tar = (args, opts = {}) => new Promise((res, rej) => execFile(TAR, args, { windowsHide: true, maxBuffer: 1 << 24, ...opts }, (e, so, se) => (e ? rej(new Error((se || e.message).trim().split('\n').slice(-3).join(' '))) : res(so))));

const pending = new Map();
/** Path of a private Java for this major version, downloading it the first time. */
function ensureJava(major, onProgress) {
  if (!pending.has(major)) pending.set(major, get(major, onProgress).finally(() => pending.delete(major)));
  return pending.get(major);
}
async function get(major, onProgress) {
  const home = path.join(paths.java, `java-${major}`);
  const exe = path.join(home, 'bin', 'java.exe');
  if (fs.existsSync(exe)) return exe;
  const list = await getJson(`https://api.adoptium.net/v3/assets/latest/${major}/hotspot?architecture=x64&image_type=jre&os=windows&vendor=eclipse`);
  const pkg = list[0]?.binary?.package;
  if (!pkg) throw new Error(`No Java ${major} download is available for Windows.`);
  const zip = path.join(paths.tmp, `java-${major}.zip`);
  const out = path.join(paths.tmp, `java-${major}-${Date.now()}`);
  try {
    await download(pkg.link, zip, { hash: { algo: 'sha256', value: pkg.checksum }, onProgress: (d, t) => onProgress?.(`Downloading Java ${major}`, t ? d / t : null) });
    onProgress?.(`Unpacking Java ${major}`, null);
    fs.mkdirSync(out, { recursive: true });
    await tar(['-xf', zip, '-C', out]);
    const inner = fs.readdirSync(out).map((d) => path.join(out, d)).find((d) => fs.existsSync(path.join(d, 'bin', 'java.exe')));
    if (!inner) throw new Error('The Java download was not in the expected shape.');
    fs.rmSync(home, { recursive: true, force: true });
    fs.renameSync(inner, home);
  } finally {
    fs.rmSync(zip, { force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
  return exe;
}
module.exports = { ensureJava, tar };
