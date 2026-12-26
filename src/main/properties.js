'use strict';
// server.properties reader/writer that keeps comments, order and unknown keys.
const unesc = (s) => s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\([:=#! \\])/g, '$1').replace(/\\n/g, '\n');
// \uXXXX is understood by every Minecraft version, whatever encoding it reads the file with.
const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/[^\x20-\x7e]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

/** `raw` is for Bedrock, which reads the file as plain UTF-8 and knows no escapes. */
function parse(text, raw) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || /^\s*[#!]/.test(line)) continue;
    const i = line.indexOf('=');
    if (i < 0) continue;
    out[line.slice(0, i).trim()] = raw ? line.slice(i + 1).trim() : unesc(line.slice(i + 1).trim());
  }
  return out;
}
function update(text, changes, raw) {
  const out = raw ? (v) => String(v).replace(/\s*[\r\n;]+\s*/g, ' ') : esc;
  const left = new Map(Object.entries(changes).map(([k, v]) => [k, v]));
  const lines = text ? text.replace(/\r?\n$/, '').split(/\r?\n/) : ['#Minecraft server properties'];
  const next = lines.map((line) => {
    if (/^\s*[#!]/.test(line)) return line;
    const i = line.indexOf('=');
    if (i < 0) return line;
    const key = line.slice(0, i).trim();
    if (!left.has(key)) return line;
    const v = left.get(key); left.delete(key);
    return `${key}=${out(v)}`;
  });
  for (const [k, v] of left) next.push(`${k}=${out(v)}`);
  return next.join('\n') + '\n';
}
module.exports = { parse, update };
