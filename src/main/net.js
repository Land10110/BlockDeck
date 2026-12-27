'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const UA = `BlockDeck/${require('../../package.json').version} (desktop server manager)`;

function friendly(err, url) {
  const host = (() => { try { return new URL(url).host; } catch { return url; } })();
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return new Error(`${host} took too long to answer. Check your internet and try again.`);
  if (err.code === 'ENOSPC') return new Error('Your disk is full. Free up some space and try again.');
  if (err.message === 'fetch failed') return new Error(`Could not reach ${host}. Check your internet and try again.`);
  return err;
}

async function getJson(url, { method = 'GET', body, headers = {}, timeout = 25000 } = {}) {
  try {
    const res = await fetch(url, {
      method,
      headers: { 'User-Agent': UA, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
    const text = await res.text();
    if (!res.ok) {
      const e = new Error(`${new URL(url).host} answered with error ${res.status}.`);
      e.status = res.status; e.body = text;
      throw e;
    }
    return JSON.parse(text);
  } catch (e) { throw friendly(e, url); }
}

const cache = new Map();
async function cachedJson(url, ttlMs = 10 * 60e3) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await getJson(url);
  cache.set(url, { at: Date.now(), value });
  return value;
}

/** Stream a file to disk, checking its hash before it gets its final name. */
async function download(url, dest, { hash, onProgress, stallMs = 45000, max = Infinity } = {}) {
  if (!url.startsWith('https://')) throw new Error('Refusing a download that is not https.');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = `${dest}.${crypto.randomBytes(4).toString('hex')}.part`;
  const ctl = new AbortController();
  let timer = setTimeout(() => ctl.abort(), stallMs);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: ctl.signal });
    if (!res.ok) throw new Error(`Download failed: ${new URL(url).host} answered with error ${res.status}.`);
    const total = Number(res.headers.get('content-length')) || 0;
    const digest = hash ? crypto.createHash(hash.algo) : null;
    let done = 0;
    await pipeline(Readable.fromWeb(res.body), async function* (source) {
      for await (const chunk of source) {
        clearTimeout(timer); timer = setTimeout(() => ctl.abort(), stallMs);
        digest?.update(chunk);
        done += chunk.length; if (done > max) throw new Error('That file is too large.');
        onProgress?.(done, total);
        yield chunk;
      }
    }, fs.createWriteStream(part));
    if (total && !res.headers.get('content-encoding') && done !== total) throw new Error('The download was cut off. Try again.');
    if (digest) {
      const got = digest.digest('hex');
      if (got.toLowerCase() !== hash.value.toLowerCase()) throw new Error('The downloaded file did not match its checksum, so it was thrown away. Try again.');
    }
    fs.renameSync(part, dest);
  } catch (e) {
    fs.rmSync(part, { force: true });
    throw friendly(e, url);
  } finally { clearTimeout(timer); }
}
module.exports = { getJson, cachedJson, download, UA };
