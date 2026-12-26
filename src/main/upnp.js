'use strict';
// Minimal UPnP client: ask the home router to forward the Minecraft port to this PC.
const dgram = require('dgram');
const os = require('os');
const { UserError } = require('./servers');

const lanAddresses = () => Object.entries(os.networkInterfaces()).flatMap(([n, l]) => l.map((a) => ({ ...a, n }))).filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'));
const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|169\.254\.|127\.)/.test(ip);
/** The address other PCs in the house use: the one Windows would reach the internet from.
 *  Connecting a UDP socket only picks a route, it sends nothing. */
function lanIp() {
  return new Promise((res) => {
    const s = dgram.createSocket('udp4');
    const done = (ip) => { try { s.close(); } catch { /* closed */ } res(ip && ip !== '0.0.0.0' ? ip : lanAddresses()[0]?.address || '127.0.0.1'); };
    s.on('error', () => done());
    s.connect(53, '1.1.1.1', () => done(s.address().address));
  });
}

function discover(timeout = 3500) {
  return new Promise((resolve) => {
    const found = new Map(), socks = [];
    const done = () => { for (const s of socks) try { s.close(); } catch { /* closed */ } resolve([...found.values()]); };
    for (const { address } of lanAddresses()) {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true }); socks.push(s);
      s.on('error', () => {});
      s.on('message', (m, from) => {
        const loc = /^location:\s*(\S+)/im.exec(m)?.[1];
        try { if (loc && new URL(loc).hostname === from.address && isPrivate(from.address)) found.set(loc, { location: loc, local: address }); } catch { /* bad reply */ }
      });
      s.bind(0, address, () => {
        for (const st of ['urn:schemas-upnp-org:device:InternetGatewayDevice:1', 'urn:schemas-upnp-org:device:InternetGatewayDevice:2', 'urn:schemas-upnp-org:service:WANIPConnection:1'])
          s.send(`M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`, 1900, '239.255.255.250', () => {});
      });
    }
    setTimeout(done, timeout);
  });
}
function parseServices(xml, base) {
  return [...xml.matchAll(/<service>([\s\S]*?)<\/service>/gi)].map((m) => ({ type: /<serviceType>\s*([^<\s]+)/i.exec(m[1])?.[1], url: /<controlURL>\s*([^<\s]+)/i.exec(m[1])?.[1] }))
    .filter((s) => s.url && /:(WANIPConnection|WANPPPConnection):\d/.test(s.type || '')).map((s) => ({ type: s.type, url: new URL(s.url, base).href }));
}
const xmlEsc = (s) => String(s).replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);
async function soap(gw, action, args = {}) {
  const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${gw.type}">${Object.entries(args).map(([k, v]) => `<${k}>${xmlEsc(v)}</${k}>`).join('')}</u:${action}></s:Body></s:Envelope>`;
  const r = await fetch(gw.url, { method: 'POST', headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${gw.type}#${action}"` }, body, signal: AbortSignal.timeout(8000) });
  const text = await r.text();
  if (!r.ok) { const e = new Error(/<errorDescription>([^<]*)/i.exec(text)?.[1] || `Router error ${r.status}`); e.code = Number(/<errorCode>(\d+)/i.exec(text)?.[1]); throw e; }
  return text;
}
let gateway = null;
async function findGateway() {
  if (gateway) return gateway;
  for (const d of await discover()) {
    try {
      const xml = await (await fetch(d.location, { signal: AbortSignal.timeout(6000) })).text();
      const svc = parseServices(xml, d.location)[0];
      if (svc) return (gateway = { ...svc, local: d.local, name: /<friendlyName>([^<]*)/i.exec(xml)?.[1] || 'Router' });
    } catch { /* try the next device */ }
  }
  return null;
}
async function externalIp(gw) { return /<NewExternalIPAddress>\s*([\d.]+)/i.exec(await soap(gw, 'GetExternalIPAddress'))?.[1] || null; }

const open = new Map();
async function map(port, udpToo) {
  const protos = udpToo ? ['TCP', 'UDP'] : ['TCP'];
  const gw = await findGateway();
  if (!gw) throw new UserError('Your router did not answer. UPnP is probably turned off in its settings. Use playit.gg instead, or forward the port by hand.', 'NO_UPNP');
  const add = async (lease) => { for (const proto of protos) await soap(gw, 'AddPortMapping', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: proto, NewInternalPort: port, NewInternalClient: gw.local, NewEnabled: 1, NewPortMappingDescription: 'BlockDeck Minecraft', NewLeaseDuration: lease }); };
  let lease = 7200;
  try { await add(lease); }
  catch (e) {
    if (e.code === 725) { lease = 0; await add(0); }
    else if (e.code === 718) throw new UserError(`Another device in your home already uses port ${port} on the router. Change the port in Settings.`);
    else throw new UserError(`Your router refused to open the port (${e.message}). Use playit.gg instead.`);
  }
  clearInterval(open.get(port)?.timer);
  // A two-hour lease means the port closes by itself if this PC is switched off.
  open.set(port, { protos, timer: lease ? setInterval(() => add(lease).catch(() => {}), 3600e3) : null });
  return { router: gw.name };
}
async function unmap(port) {
  if (!open.has(port)) return;
  const { protos, timer } = open.get(port);
  clearInterval(timer); open.delete(port);
  if (gateway) for (const proto of protos) await soap(gateway, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: proto }).catch(() => {});
}
module.exports = { map, unmap, findGateway, externalIp, lanIp, isPrivate, parseServices, openPorts: () => [...open.keys()] };
