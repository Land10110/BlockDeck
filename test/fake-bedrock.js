// Stand-in for bedrock_server.exe: same log lines, commands and backup protocol as 1.26.71.1.
const fs = require('fs'), net = require('net'), dgram = require('dgram');
const p = Object.fromEntries(fs.readFileSync('server.properties', 'utf8').split(/\r?\n/).filter((l) => /^[\w-]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const log = (m, k = 'INFO') => console.log(`[2026-12-26 18:30:53:738 ${k}] ${m}`);
log('Starting Server'); log(`threads ${p['max-threads']} name ${p['server-name']}`);
fs.mkdirSync('worlds/world/db', { recursive: true }); if (!fs.existsSync('worlds/world/level.dat')) fs.writeFileSync('worlds/world/level.dat', 'level-one');
fs.writeFileSync('worlds/world/db/000003.log', 'GOODtail-written-later'); fs.writeFileSync('worlds/world/db/old, name.ldb', 'x');
net.createServer().listen(+p['server-port']); dgram.createSocket('udp4').bind(+p['server-port']);
let held = 0;
setTimeout(() => log('Server started.'), 300);
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  if (l === 'stop') { log('Server stop requested.'); console.log('Quit correctly'); process.exit(0); }
  else if (l === 'save hold') { held = 1; log('Saving...'); }
  else if (l === 'save query') { if (held++ < 2) log('A previous save has not been completed.', 'ERROR'); else { log('Data saved. Files are now ready to be copied.'); console.log(`world/db/000003.log:4, world/level.dat:${fs.statSync('worlds/world/level.dat').size}`); } }
  else if (l === 'save resume') log('Changes to the world are resumed.');
  else if (l === 'serveridentity save') { fs.mkdirSync('keys', { recursive: true }); fs.writeFileSync('keys/server_identity_key.pem', 'k'); log('saved'); }
  else if (l.startsWith('test-line ')) console.log(l.slice(10));
  else log(`ran: ${l}`);
});
