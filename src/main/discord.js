'use strict';
// Posts to a Discord channel through a webhook the user made there. The link is a secret: it stays in the server's own file.
const { getJson, UA } = require('./net');
const { UserError } = require('./servers');
const LINK = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d{5,25}\/[\w-]{20,120}$/;
const plain = (t) => String(t).replace(/([\\*_~`|>@#[\]()])/g, '\\$1').slice(0, 200);
const check = (url) => { const u = String(url || '').trim(); if (!LINK.test(u)) throw new UserError('That is not a Discord webhook link. In Discord: channel settings, Integrations, Webhooks, New Webhook, Copy Webhook URL.'); return u; };
async function send(url, text, post = fetch) {
  const r = await post(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA }, body: JSON.stringify({ username: 'BlockDeck', content: text.slice(0, 1900), allowed_mentions: { parse: [] } }), signal: AbortSignal.timeout(12000) });
  if (r.status === 404 || r.status === 401) throw new UserError('Discord says that webhook no longer exists. Make a new one and paste its link.');
  if (!r.ok) throw new UserError(`Discord answered with error ${r.status}.`);
}
const TEXT = {
  ready: (s, x) => `🟢 **${plain(s.name)}** is on${x.address ? `. Join: \`${x.address}\`` : ''}`, stopped: (s) => `⚫ **${plain(s.name)}** is off`, crashed: (s) => `🔴 **${plain(s.name)}** crashed`,
  join: (s, x) => `➡️ ${plain(x.who)} joined **${plain(s.name)}** (${x.count} playing)`, leave: (s, x) => `⬅️ ${plain(x.who)} left **${plain(s.name)}** (${x.count} playing)`,
};
/** Say what happened, if this server has a channel and wants to hear about it. Never gets in the server's way. */
async function tell(s, what, extra = {}, post = fetch) { const d = s.cfg.discord; if (!d?.url || (/join|leave/.test(what) && !d.players)) return false; await send(d.url, TEXT[what](s.cfg, extra), post); return true; }
module.exports = { check, send, tell, plain, getJson };
