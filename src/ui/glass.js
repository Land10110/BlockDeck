'use strict';
// Liquid glass and motion. A lens bends what is behind it near its rim, the way a drop of water
// does: each one gets a displacement map worked out from its own rounded shape.
const Glass = (() => {
  const NS = 'http://www.w3.org/2000/svg', maps = new Map(), live = new Map();
  let lite = false, defs, n = 0;
  const el = (t, a) => { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, a[k]); return e; };

  /** Red and green say how far left/right and up/down each pixel looks. Grey means straight through. */
  function map(w, h, r, rim) {
    const key = `${w}|${h}|${r}|${rim}`; if (maps.has(key)) return maps.get(key);
    const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'), im = g.createImageData(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const px = x + .5 - w / 2, py = y + .5 - h / 2, qx = Math.abs(px) - (w / 2 - r), qy = Math.abs(py) - (h / 2 - r), ox = Math.max(qx, 0), oy = Math.max(qy, 0), len = Math.hypot(ox, oy);
      const inside = r - (len + Math.min(Math.max(qx, qy), 0)); let nx = 0, ny = 0;
      if (len > 0) { nx = ox / len * Math.sign(px); ny = oy / len * Math.sign(py); } else if (qx > qy) nx = Math.sign(px); else ny = Math.sign(py);
      const k = Math.min(1, Math.max(0, 1 - inside / rim)), bend = 1 - Math.sqrt(1 - k * k), i = (y * w + x) * 4;
      im.data[i] = 128 - nx * bend * 127; im.data[i + 1] = 128 - ny * bend * 127; im.data[i + 2] = 128; im.data[i + 3] = 255;
    }
    g.putImageData(im, 0, 0); const url = c.toDataURL(); if (maps.size > 60) maps.delete(maps.keys().next().value); maps.set(key, url); return url;
  }
  function filter(id, w, h, url, depth, split) {
    const f = el('filter', { id, x: 0, y: 0, width: w, height: h, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' });
    f.append(el('feImage', { href: url, x: 0, y: 0, width: w, height: h, result: 'm', preserveAspectRatio: 'none' }));
    if (!split) { f.append(el('feDisplacementMap', { in: 'SourceGraphic', in2: 'm', scale: depth, xChannelSelector: 'R', yChannelSelector: 'G' })); return f; }
    // Each colour bends a little differently, which is what gives real glass its coloured edge.
    [['1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0', 1 + split], ['0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0', 1], ['0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0', 1 - split]].forEach(([m, k], i) => f.append(el('feDisplacementMap', { in: 'SourceGraphic', in2: 'm', scale: depth * k, xChannelSelector: 'R', yChannelSelector: 'G', result: `d${i}` }), el('feColorMatrix', { in: `d${i}`, type: 'matrix', values: m, result: `c${i}` })));
    f.append(el('feBlend', { in: 'c0', in2: 'c1', mode: 'screen', result: 's' }), el('feBlend', { in: 's', in2: 'c2', mode: 'screen' })); return f;
  }
  function shape(e, o) {
    const w = Math.round(e.offsetWidth), h = Math.round(e.offsetHeight); if (!w || !h || (o.w === w && o.h === h)) return; o.w = w; o.h = h;
    const r = Math.min(o.radius ?? parseFloat(getComputedStyle(e).borderTopLeftRadius) ?? 0, w / 2, h / 2), f = filter(o.id, w, h, map(w, h, r, Math.min(o.rim, r)), o.depth, o.split);
    document.getElementById(o.id)?.remove(); defs.append(f); if (!lite) e.style.backdropFilter = `url(#${o.id}) ${o.also}`;
  }
  const watch = new ResizeObserver((l) => { for (const { target } of l) { const o = live.get(target); if (!o) continue; if (!target.isConnected) { drop(target); continue; } shape(target, o); } });
  function drop(e) { const o = live.get(e); if (!o) return; document.getElementById(o.id)?.remove(); live.delete(e); watch.unobserve(e); }
  /** Turn an element into a lens. */
  function lens(e, { rim = 16, depth = 46, split = 0, also = 'saturate(1.35)', radius } = {}) {
    if (!defs) { const s = el('svg', { width: 0, height: 0, 'aria-hidden': 'true', style: 'position:absolute' }); defs = el('defs', {}); s.append(defs); document.body.append(s); }
    for (const k of live.keys()) if (!k.isConnected && k !== e && live.get(k).seen) drop(k);
    const o = { id: `lens${++n}`, rim, depth, split, also, radius }; live.set(e, o); watch.observe(e); requestAnimationFrame(() => { o.seen = true; }); return e;
  }
  function setLite(on) { lite = on; document.documentElement.toggleAttribute('data-lite', on); for (const [e, o] of live) { e.style.backdropFilter = ''; o.w = 0; if (!on) shape(e, o); } }

  // The light on a panel follows the pointer.
  let lit = null; addEventListener('pointermove', (ev) => { if (lite) return; const g = ev.target.closest?.('.glass,.btn,.card,.srv'); if (g !== lit) { lit?.style.removeProperty('--lx'); lit = g; } if (g) { const b = g.getBoundingClientRect(); g.style.setProperty('--lx', `${ev.clientX - b.left}px`); g.style.setProperty('--ly', `${ev.clientY - b.top}px`); } }, { passive: true });
  return { lens, setLite, get lite() { return lite; } };
})();

const Motion = (() => {
  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  /** A damped spring written as a CSS easing curve, so the browser can run it off the main thread. */
  function spring(bounce) { const z = 1 - bounce, w = 9, pts = []; for (let i = 0; i <= 44; i++) { const t = i / 44, d = w * Math.sqrt(1 - z * z); pts.push(i === 44 ? 1 : +(1 - Math.exp(-z * w * t) * (Math.cos(d * t) + (z * w / d) * Math.sin(d * t))).toFixed(4)); } return `linear(${pts.join(',')})`; }
  const SPRING = spring(.32), SOFT = spring(.12);
  document.documentElement.style.setProperty('--spring', SPRING); document.documentElement.style.setProperty('--soft-spring', SOFT);
  const run = (e, frames, ms, easing = SOFT, delay = 0) => (calm() ? null : e.animate(frames, { duration: ms, easing, delay, fill: 'backwards' }));
  /** Panels float up one after another. Glass moves and its contents fade: fading the glass itself would switch its blur off. */
  function rise(list, step = 45) { if (calm()) return; [...list].forEach((e, i) => { const d = Math.min(i, 8) * step; run(e, [{ transform: 'translateY(18px) scale(.985)' }, { transform: 'none' }], 620, SOFT, d); if (e.classList.contains('glass')) for (const k of e.children) run(k, [{ opacity: 0 }, { opacity: 1 }], 380, 'ease-out', d + 40); else run(e, [{ opacity: 0 }, { opacity: 1 }], 380, 'ease-out', d); }); }
  /** Change a list and let the rows slide to where they now belong. Rows are matched by data-k. */
  function fill(box, kids) {
    const old = new Map([...box.children].filter((c) => c.dataset.k).map((c) => [c.dataset.k, c.getBoundingClientRect()])), first = !old.size; box.replaceChildren(...kids.flat(Infinity).filter(Boolean)); if (calm() || document.hidden) return;
    let fresh = 0; for (const c of box.children) { const a = old.get(c.dataset.k), b = c.getBoundingClientRect(); if (a) { const dy = a.top - b.top; if (Math.abs(dy) > 1) run(c, [{ transform: `translateY(${dy}px)` }, { transform: 'none' }], 520); } else if (c.dataset.k && b.top < innerHeight) run(c, [{ opacity: 0, transform: first ? 'translateY(10px)' : 'scale(.96)' }, { opacity: 1, transform: 'none' }], 420, SOFT, first ? Math.min(fresh++, 9) * 28 : 0); }
  }
  /** Slide a marker from where it was to where it is now. */
  function glide(e, from, ms = 560) { const to = e.getBoundingClientRect(); if (!from || !from.width || calm()) return; const dx = from.left - to.left, dy = from.top - to.top, sx = from.width / to.width, sy = from.height / to.height; e.getAnimations().forEach((a) => a.cancel()); run(e, [{ transformOrigin: '0 0', transform: `translate(${dx}px,${dy}px) scale(${sx},${sy})` }, { transformOrigin: '0 0', transform: 'none' }], ms, SPRING); }
  return { calm, run, rise, fill, glide, SPRING, SOFT };
})();
