'use strict';
// The buttons that stand in for typed commands. Wording differs between editions and versions.
const { atLeast, TYPES } = require('./versions');
const { UserError } = require('./servers');
// Game rules were renamed in 1.21.11. Bedrock never followed.
const RULES = { keepInventory: ['keepInventory', 'keep_inventory', true], time: ['doDaylightCycle', 'advance_time', false], weather: ['doWeatherCycle', 'advance_weather', false], griefing: ['mobGriefing', 'mob_griefing', false], hurt: ['pvp', 'pvp', false] };
const clean = (t, n = 200) => String(t).replace(/[\r\n]+/g, ' ').trim().slice(0, n);
const ITEM = /^[a-z0-9_]+(:[a-z0-9_/]+)?$/;

/** @returns {string[]} the commands for one button press */
function commands(cfg, action, a = {}) {
  const bed = !!TYPES[cfg.type].bedrock, who = (n) => { const t = clean(n, 40).replace(/["\\]/g, ''); if (!t || (!bed && !/^[A-Za-z0-9_.*]{1,30}$/.test(t))) throw new UserError('Pick a player first.'); return bed ? `"${t}"` : t; }, one = (v, list) => { if (!list.includes(v)) throw new UserError('That is not one of the choices.'); return v; };
  const amount = Math.min(64, Math.max(1, Math.round(Number(a.amount)) || 1));
  switch (action) {
    case 'time': return [`time set ${one(a.to, ['day', 'noon', 'night', 'midnight'])}`];
    case 'weather': return [`weather ${one(a.to, ['clear', 'rain', 'thunder'])}`];
    case 'difficulty': return [`difficulty ${one(a.to, ['peaceful', 'easy', 'normal', 'hard'])}`];
    case 'rule': { const r = RULES[a.rule]; if (!r) throw new UserError('That is not one of the choices.'); return [`gamerule ${!bed && atLeast(cfg.version, '1.21.11') ? r[1] : bed ? r[0].toLowerCase() : r[0]} ${r[2] === !!a.on}`]; }
    case 'say': { const t = clean(a.text); if (!t) throw new UserError('Type a message first.'); return a.big ? [`title @a title ${bed ? t : JSON.stringify({ text: t })}`] : [`say ${t}`]; }
    case 'gamemode': return [bed ? `gamemode ${one(a.to, ['survival', 'creative', 'adventure'])} ${who(a.name)}` : `gamemode ${one(a.to, ['survival', 'creative', 'adventure', 'spectator'])} ${who(a.name)}`];
    case 'teleport': return [`tp ${who(a.name)} ${who(a.target)}`];
    case 'heal': return bed ? [`effect ${who(a.name)} instant_health 1 10`, `effect ${who(a.name)} saturation 1 10`] : [`effect give ${who(a.name)} minecraft:instant_health 1 10`, `effect give ${who(a.name)} minecraft:saturation 1 10`];
    case 'give': { const i = clean(a.item, 60).toLowerCase().replace(/ /g, '_'); if (!ITEM.test(i)) throw new UserError('Type an item name, like diamond or cooked_beef.'); return [`give ${who(a.name)} ${i} ${amount}`]; }
    default: throw new UserError('Unknown action.');
  }
}
/** How to ask this server how hard it is working, or null when it cannot say. */
function lagProbe(cfg) {
  if (TYPES[cfg.type].bedrock) return null;
  if (atLeast(cfg.version, '1.20.3')) return { cmd: 'tick query', mine: /The game is (running|sprinting|frozen|stepping)|Target tick rate|Average time per tick|Percentiles:/, last: /Percentiles:/, read: (l) => { const m = /Average time per tick: ([\d.]+) ?ms/.exec(l.join('\n')); return m && { ms: +m[1], tps: Math.min(20, 1000 / Math.max(+m[1], .01)) }; } };
  if (TYPES[cfg.type].addons === 'plugins') return { cmd: 'tps', mine: /TPS from last/, last: /TPS from last/, read: (l) => { const m = /15m: \*?([\d.]+)/.exec(l.join('\n')); return m && { ms: null, tps: Math.min(20, +m[1]) }; } };
  return null;
}
module.exports = { commands, lagProbe, RULES };
