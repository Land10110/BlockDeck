'use strict';
// The world behind the glass: a small voxel landscape, grown from the server's name, that is
// asleep at night while the server is off and wakes up when it starts. Drawn by one shader.
// It costs nothing while the window is in the background, and only a little at rest.
const World = (() => {
  const N = 128;
  const VS = '#version 300 es\nin vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';
  const FS = `#version 300 es
precision highp float;
uniform vec2 uRes; uniform float uTime, uDay, uMood, uBeam, uFar; uniform vec3 uBeamCol, uCam, uGrass, uDirt, uRock, uLeaf; uniform vec2 uLook; uniform vec4 uSpot; uniform int uLamps;
uniform sampler2D uMap; out vec4 o;
const float W = 9.;
float hash(vec3 p){ p=fract(p*vec3(.1031,.1030,.0973)); p+=dot(p,p.yzx+33.33); return fract((p.x+p.y)*p.z); }
vec4 cell(vec2 c){ return texelFetch(uMap, ivec2(mod(c,128.)), 0); }
float high(vec2 c){ return floor(cell(c).r*255.+.5); }
vec3 sunDir(){ float a=uDay*1.25; return normalize(vec3(.20,sin(a),-cos(a))); }
vec3 sky(vec3 d, bool discs){
  float y=max(d.y,0.); vec3 s=sunDir();
  float dawn=smoothstep(-.28,.02,uDay)*(1.-.62*smoothstep(.05,.13,uDay)), day=smoothstep(.05,.13,uDay);
  vec3 top=mix(vec3(.016,.022,.052),vec3(.07,.10,.23),dawn); top=mix(top,vec3(.025,.15,.30),day);
  vec3 low=mix(vec3(.055,.075,.15),vec3(.72,.32,.18),dawn); low=mix(low,vec3(.13,.43,.55),day);
  float glow=pow(max(dot(normalize(vec3(d.x,0.,d.z)),normalize(vec3(s.x,0.,s.z))),0.),3.);
  vec3 c=mix(low,top,pow(smoothstep(0.,.62,y),.55)); c+=mix(vec3(.55,.24,.10)*dawn,vec3(.98,.34,.05),day)*mix(glow,glow*glow*glow,day)*exp(-y*5.);
  c=mix(c,vec3(.34,.05,.05)*(1.1-y),uMood*.8);
  if(discs){
    vec3 b=uDay>-.12?s:normalize(vec3(-.30,.34,-1.)); vec3 u=normalize(cross(b,vec3(0.,1.,0.))),v=cross(u,b); float f=dot(d,b);
    if(f>0.){ vec2 q=abs(vec2(dot(d,u),dot(d,v))/f); float m=max(q.x,q.y); float sz=uDay>-.12?.058:.034;
      vec3 sc=uDay>-.12?mix(vec3(1.,.66,.36),vec3(1.,.93,.74),day):vec3(.74,.80,.92); c+=sc*exp(-m*13.)*.32*(uDay>-.12?1.:.5); if(m<sz) c=mix(c,sc,.96); }
    float night=1.-smoothstep(-.2,.03,uDay); if(night>0.&&d.y>.02){ vec2 g=vec2(atan(d.x,-d.z)*46.,d.y*52.); vec2 id=floor(g); float r=hash(vec3(id,3.)); vec2 k=abs(fract(g)-.5); if(r>.955&&max(k.x,k.y)<.085+.05*fract(r*77.)) c+=night*vec3(.75,.82,1.)*(.35+.65*fract(r*913.))*(.75+.25*sin(floor(uTime*3.)*1.7+r*400.)); }
  }
  return c;
}
void main(){
  vec2 uv=(gl_FragCoord.xy-vec2(uRes.x*.5,uRes.y*.50))/uRes.y; 
  float yaw=uLook.x, pit=uLook.y; vec3 d=normalize(vec3(uv.x,uv.y,-1.05));
  d=vec3(d.x,d.y*cos(pit)-d.z*sin(pit),d.y*sin(pit)+d.z*cos(pit)); d=normalize(vec3(d.x*cos(yaw)-d.z*sin(yaw),d.y,d.x*sin(yaw)+d.z*cos(yaw)));
  if(abs(d.x)<1e-4)d.x=1e-4; if(abs(d.z)<1e-4)d.z=1e-4;
  vec3 ro=uCam, s=sunDir(); vec3 lightDir=uDay>-.05?normalize(vec3(s.x,max(s.y,.13),s.z)):normalize(vec3(-.30,.5,-.8));
  float dawn=smoothstep(-.28,.02,uDay)*(1.-.62*smoothstep(.05,.13,uDay)), day=smoothstep(.05,.13,uDay);
  vec2 c=floor(ro.xz), st=sign(d.xz), inv=1./abs(d.xz), t2=(st*(c-ro.xz)+max(st,0.))*inv; float t=0.; int ax=0; bool hit=false; vec3 n=vec3(0.); vec4 m=vec4(0.);
  int steps=int(uFar);
  for(int i=0;i<steps;i++){
    m=cell(c); float H=floor(m.r*255.+.5), tn=min(t2.x,t2.y), y0=ro.y+d.y*t, y1=ro.y+d.y*tn;
    if(y0<H&&i>0){ hit=true; n=ax==0?vec3(-st.x,0.,0.):vec3(0.,0.,-st.y); break; }
    if(y1<H){ t=(H-ro.y)/d.y; hit=true; n=vec3(0.,1.,0.); break; }
    if(d.y>0.&&y0>46.) break;
    t=tn; if(t2.x<t2.y){ t2.x+=inv.x; c.x+=st.x; ax=0; } else { t2.y+=inv.y; c.y+=st.y; ax=1; }
  }
  vec3 col=sky(d,true); float tw=d.y<0.?(W-.15-ro.y)/d.y:1e9; bool water=tw>0.&&(!hit||tw<t)&&tw<uFar*.9; if(water){ t=tw; hit=true; n=vec3(0.,1.,0.); }
  if(hit){
    vec3 p=ro+d*t; vec3 a; float kind=floor(m.g*255.+.5), H=floor(m.r*255.+.5), y=floor(p.y-n.y*.01);
    vec3 id=vec3(c,y); vec2 f=n.y>.5?fract(p.xz):(n.x!=0.?vec2(fract(p.z),fract(p.y)):vec2(fract(p.x),fract(p.y)));
    float tex=mix(hash(vec3(floor(f*8.),dot(id,vec3(1.,17.,59.)))),.5,smoothstep(18.,52.,t)), blk=hash(id+7.);
    if(water){ vec2 wc=floor(p.xz); float sh=hash(vec3(wc,floor(uTime*1.5+hash(vec3(wc,1.))*4.))); vec3 r=reflect(d,vec3(0.,1.,0.)); float fr=.22+.70*pow(1.-max(-d.y,0.),4.); a=mix(mix(vec3(.02,.05,.10),vec3(.05,.24,.29),day),sky(r,false),fr)*(.90+.18*sh); col=a; }
    else {
      bool top=n.y>.5; float rim=step(H-1.,y)*step(.62+.2*floor(tex*2.)*.5,f.y);
      if(kind<.5) a=top?uGrass:mix(uDirt,uGrass,rim); else if(kind<1.5) a=uRock; else if(kind<2.5) a=vec3(.80,.72,.52); else if(kind<3.5) a=uLeaf; else a=top?vec3(.86,.90,.94):mix(uRock,vec3(.86,.90,.94),rim);
      a*=.80+.26*tex+.14*blk;
      float ao=1.; if(top){ vec2 q=fract(p.xz); float e=.34; ao-=.42*(1.-smoothstep(0.,e,q.x))*step(H+.5,high(c+vec2(-1.,0.)))+.42*(1.-smoothstep(0.,e,1.-q.x))*step(H+.5,high(c+vec2(1.,0.)))+.42*(1.-smoothstep(0.,e,q.y))*step(H+.5,high(c+vec2(0.,-1.)))+.42*(1.-smoothstep(0.,e,1.-q.y))*step(H+.5,high(c+vec2(0.,1.))); ao=max(ao,.35); } else ao-=.30*(1.-smoothstep(0.,2.4,p.y-max(high(c+n.xz),W)));
      float li=max(dot(n,lightDir),0.), sh=1.;
      if(li>0.&&t<uFar*.62){ vec3 q=p+n*.02; vec2 sc=floor(q.xz), ss=sign(lightDir.xz), si=1./abs(lightDir.xz), s2=(ss*(sc-q.xz)+max(ss,0.))*si; float u=0.; for(int i=0;i<26;i++){ if(s2.x<s2.y){ u=s2.x; s2.x+=si.x; sc.x+=ss.x; } else { u=s2.y; s2.y+=si.y; sc.y+=ss.y; } if(q.y+lightDir.y*u<high(sc)){ sh=.0; break; } } }
      vec3 amb=mix(vec3(.085,.105,.19),vec3(.30,.24,.30),dawn); amb=mix(amb,vec3(.15,.27,.36),day); vec3 sunc=mix(vec3(.16,.20,.32),vec3(1.35,.72,.40),dawn); sunc=mix(sunc,vec3(1.42,.94,.52),day);
      amb=mix(amb,vec3(.26,.07,.07),uMood*.7); sunc=mix(sunc,vec3(.75,.16,.10),uMood*.8);
      col=a*(amb*ao*(top?1.:.82)+sunc*li*sh);
      float bd=length(p.xz-uSpot.xy); col+=a*uBeamCol*uBeam*1.7/(1.+bd*bd*.16);
      for(int i=0;i<uLamps;i++){ float an=float(i)*2.4+1.; vec2 lp=uSpot.xy+vec2(cos(an),sin(an))*(4.5+float(i)*.9); vec2 lc=floor(lp); float ld=length(p-vec3(lc.x+.5,high(lc)+1.,lc.y+.5)); col+=a*vec3(1.,.62,.26)*2.2/(1.+ld*ld*.9); }
    }
    float fog=1.-exp(-pow(t/uFar*1.45,2.8)); col=mix(col,sky(normalize(vec3(d.x,max(d.y,.015),d.z)),false),clamp(fog,0.,1.));
  }
  if(d.y>.01){ float tc=(58.-ro.y)/d.y; if(!hit&&tc<520.){ vec2 cp=(ro.xz+d.xz*tc)+vec2(uTime*.9,0.); vec2 cc=floor(cp/11.); float v=cell(cc*3.+vec2(11.,57.)).b; if(v>.70){ vec3 cl=mix(vec3(.10,.13,.22),vec3(.95,.55,.40),dawn); cl=mix(cl,vec3(.80,.90,.90),day); cl=mix(cl,vec3(.42,.10,.09),uMood); col=mix(col,cl,.34*exp(-tc*.0052)); } } }
  if(uBeam>.002){ vec2 r=uSpot.xy-ro.xz; float tb=dot(r,d.xz)/dot(d.xz,d.xz); if(tb>0.&&(!hit||tb<t+.6)){ float bd=abs(r.x*d.z-r.y*d.x)/length(d.xz), by=ro.y+d.y*tb; if(by>uSpot.z-.5){ float fade=exp(-max(by-uSpot.z,0.)*.012); col+=uBeamCol*uBeam*fade*(exp(-bd*bd*2.6)*.95+exp(-bd*.85)*.24); col+=uBeam*fade*smoothstep(.34,.20,bd)*.55; } } }
  col=col/(1.+max(max(col.r,col.g),col.b)*.28); col=pow(col,vec3(.88)); col+=(hash(vec3(gl_FragCoord.xy,1.))-.5)/160.; o=vec4(col,1.);
}`;
  // name -> [grass, dirt, rock, leaf, snowline, trees, sandy]
  const BIOMES = [
    [[.33, .50, .20], [.40, .28, .18], [.42, .43, .45], [.17, .34, .14], 25, .014], [[.80, .66, .42], [.72, .54, .32], [.66, .43, .27], [.30, .42, .18], 99, .003],
    [[.78, .84, .88], [.44, .40, .40], [.46, .50, .56], [.20, .36, .32], 17, .013], [[.72, .40, .24], [.62, .30, .18], [.50, .24, .16], [.44, .50, .20], 99, .005],
    [[.42, .60, .28], [.44, .31, .21], [.45, .44, .48], [.86, .50, .62], 27, .020], [[.14, .46, .44], [.32, .16, .22], [.28, .20, .30], [.12, .62, .56], 99, .015],
  ];
  const seedOf = (t) => { let x = 2166136261; for (const c of t) x = Math.imul(x ^ c.codePointAt(0), 16777619) >>> 0; return x; };
  function grow(text) {
    let x = seedOf(text) || 1; const rnd = () => ((x = Math.imul(x ^ (x >>> 15), 2246822519) + 0x6d2b79f5 >>> 0) >>> 8) / 16777216;
    const biome = BIOMES[Math.floor(rnd() * BIOMES.length)], g = {}, noise = (px, pz, f) => { const k = N / f, ix = Math.floor(px / f), iz = Math.floor(pz / f), fx = px / f - ix, fz = pz / f - iz, s = (t) => t * t * (3 - 2 * t), at = (a, b) => (g[`${f}|${((a % k) + k) % k}|${((b % k) + k) % k}`] ??= rnd()); const a = at(ix, iz), b = at(ix + 1, iz), c = at(ix, iz + 1), d = at(ix + 1, iz + 1); return (a + (b - a) * s(fx)) * (1 - s(fz)) + (c + (d - c) * s(fx)) * s(fz); };
    const hs = new Uint8Array(N * N), out = new Uint8Array(N * N * 4), i = (a, b) => (((b % N) + N) % N) * N + (((a % N) + N) % N);
    for (let z = 0; z < N; z++) for (let q = 0; q < N; q++) { const ridge = 1 - Math.abs(noise(q, z, 32) * 2 - 1); hs[i(q, z)] = Math.round(5 + noise(q, z, 64) * 7 + ridge * ridge * 13 + noise(q, z, 16) * 5 + noise(q, z, 8) * 2.2); }
    for (let k = 0; k < N * N; k++) { const h = hs[k]; out[k * 4] = h; out[k * 4 + 1] = h <= 9 ? 2 : h >= biome[4] ? 4 : h > 22 ? 1 : 0; out[k * 4 + 2] = Math.floor(rnd() * 255); out[k * 4 + 3] = 255; }
    for (let k = 0; k < N * N * biome[5]; k++) { const a = Math.floor(rnd() * N), b = Math.floor(rnd() * N), h = hs[i(a, b)]; if (h <= 10 || h > 21) continue; const s = 2 + Math.floor(rnd() * 3); for (const [dx, dz, up] of [[0, 0, s + 1], [1, 0, s], [-1, 0, s], [0, 1, s], [0, -1, s], [1, 1, s - 2], [-1, 1, s - 2], [1, -1, s - 2], [-1, -1, s - 2]]) if (up > 0) { const j = i(a + dx, b + dz) * 4; out[j] = Math.max(out[j], h + up); out[j + 1] = 3; } }
    return { biome, out, hs, i };
  }
  const MOOD = { offline: [-.42, 0, 0], installing: [-.20, 0, .25], starting: [.04, 0, .55], running: [.13, 0, 1], stopping: [.0, 0, .3], crashed: [-.06, 1, 0], broken: [-.10, .8, 0], home: [-.03, 0, .4], new: [-.05, 0, .32] };
  const TEAL = [.32, .88, .70], COPPER = [1, .52, .26];
  let busy = true, gl, prog, U = {}, cv, land, seed = null, raf = 0, last = 0, still = 0, light = false, focus = true;
  const now = { day: -.42, mood: 0, beam: 0, col: [...COPPER], x: 0, z: 0, yaw: 0, pit: 0, push: 0 }, want = { day: -.42, mood: 0, beam: 0, col: [...COPPER], yaw: 0, pit: 0, lamps: 0 };

  function init(canvas) {
    cv = canvas; gl = cv.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'low-power' });
    if (!gl) return false;
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
    prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog); gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.bindAttribLocation(prog, 0, 'p'); gl.vertexAttribPointer(gl.getAttribLocation(prog, 'p'), 2, gl.FLOAT, false, 0, 0);
    for (const n of ['uRes', 'uTime', 'uDay', 'uMood', 'uBeam', 'uFar', 'uBeamCol', 'uCam', 'uGrass', 'uDirt', 'uRock', 'uLeaf', 'uLook', 'uSpot', 'uLamps']) U[n] = gl.getUniformLocation(prog, n);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    new ResizeObserver(size).observe(cv); size();
    addEventListener('blur', () => { focus = false; }); addEventListener('focus', () => { focus = true; wake(); }); document.addEventListener('visibilitychange', wake);
    addEventListener('pointermove', (e) => { if (light) return; want.yaw = (e.clientX / innerWidth - .5) * .10; want.pit = (e.clientY / innerHeight - .5) * -.03; wake(); }, { passive: true });
    return true;
  }
  function size() { const k = Math.min(1, 940 / cv.clientWidth); cv.width = Math.max(2, Math.round(cv.clientWidth * k)); cv.height = Math.max(2, Math.round(cv.clientHeight * k)); wake(); }
  function use(text) {
    if (text === seed || !gl) return; seed = text; land = grow(text);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, land.out);
    // Stand on a slope that looks over lower land, with the beacon on dry ground ahead.
    let best = -1e9; for (let z = 4; z < N; z += 6) for (let x = 4; x < N; x += 6) { let far = 0, near = 0, wet = 0; for (let a = -9; a <= 9; a += 3) for (let b = 4; b < 60; b += 4) { const h = land.hs[land.i(x + a * (b / 14), z - b)]; if (b < 20) near += h; else far += h; wet += h < 9; } const sc = far * .5 - near * .9 - Math.abs(wet - 16) * 5; if (sc > best) { best = sc; now.x = x; now.z = z; } }
    let sx = 0, sz = 0, sb = -1e9; for (let b = 30; b < 46; b++) for (let a = -9; a <= 3; a++) { const h = land.hs[land.i(now.x + a + 5, now.z - b)]; if (h > 9 && h - b * .12 > sb) { sb = h - b * .12; sx = now.x + a + 5; sz = now.z - b; } }
    land.spot = [sx + .5, sz + .5, land.out[land.i(sx, sz) * 4]]; let roof = 0; for (let a = -4; a <= 4; a++) for (let b = -2; b < 9; b++) roof = Math.max(roof, land.out[land.i(now.x + a, now.z - b) * 4]); land.eye = Math.max(roof + 8, 31);
    now.push = 1; wake();
  }
  function set(state, players = 0) { const m = MOOD[state] || MOOD.home; want.day = m[0]; want.mood = m[1]; want.beam = m[2]; want.col = state === 'running' ? TEAL : COPPER; want.lamps = Math.min(8, players); wake(); }
  function wake() { still = 0; if (!raf && gl && prog) raf = requestAnimationFrame(frame); }
  const ease = (k, dt) => 1 - Math.exp(-k * dt);
  function frame(t) {
    raf = 0; if (document.hidden || !land) return;
    const dt = Math.min(.05, (t - last) / 1000 || .016), calm = light || matchMedia('(prefers-reduced-motion: reduce)').matches; let move = 0;
    if (t - last < (busy ? 14 : 31)) { raf = requestAnimationFrame(frame); return; } // 60 a second for a sunrise, 30 for following the mouse
    last = t; const go = (k, r) => { const d = want[k] - now[k]; now[k] += calm ? d : d * ease(r, dt); move += Math.abs(d); };
    go('day', .85); go('mood', 1.6); go('beam', 1.4); go('yaw', 3.2); go('pit', 3.2); for (let i = 0; i < 3; i++) { const d = want.col[i] - now.col[i]; now.col[i] += calm ? d : d * ease(1.4, dt); }
    now.push += calm ? -now.push : -now.push * ease(1.5, dt); move += now.push * .3; busy = now.push > .01 || Math.abs(want.day - now.day) > .004 || Math.abs(want.beam - now.beam) > .01;
    const b = land.biome; gl.viewport(0, 0, cv.width, cv.height); gl.uniform2f(U.uRes, cv.width, cv.height); gl.uniform1f(U.uTime, calm ? 0 : t / 1000 % 4096); gl.uniform1f(U.uDay, now.day); gl.uniform1f(U.uMood, now.mood); gl.uniform1f(U.uBeam, now.beam); gl.uniform1f(U.uFar, light ? 100 : 165);
    gl.uniform3fv(U.uBeamCol, now.col); gl.uniform3f(U.uCam, now.x + .5, land.eye + now.push * 9, now.z + .5 + now.push * 16); gl.uniform3fv(U.uGrass, b[0]); gl.uniform3fv(U.uDirt, b[1]); gl.uniform3fv(U.uRock, b[2]); gl.uniform3fv(U.uLeaf, b[3]); gl.uniform2f(U.uLook, now.yaw, -.21 + now.pit - now.push * .1); gl.uniform4f(U.uSpot, land.spot[0], land.spot[1], land.spot[2], 0); gl.uniform1i(U.uLamps, want.lamps);
    gl.drawArrays(gl.TRIANGLES, 0, 3); still = move < .004 ? still + 1 : 0;
    if (still < 40) raf = requestAnimationFrame(frame);
    else if (!calm && focus) { raf = -1; setTimeout(() => { raf = requestAnimationFrame(frame); }, 80); } // at rest, about 12 a second
  }
  /** Milliseconds one frame takes the graphics chip. */
  function cost(n = 12) { const px = new Uint8Array(4); const t = performance.now(); for (let i = 0; i < n; i++) { gl.uniform1f(U.uTime, i); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); } return (performance.now() - t) / n; }
  return { init, use, set, wake, cost, lite(on) { light = on; wake(); }, biome: (t) => grow(t).biome, seedOf, get resting() { return still > 40; } };
})();
