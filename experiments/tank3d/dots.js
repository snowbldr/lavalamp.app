// Particles view (main.js View: Lava, Dots, Both). Robert: "you know what we need is a particle view like
// I had in the 2d lamp. like each particle is drawn as a dot. then I can see if the particle physics are
// working correctly." Every live particle of the sim drawn as a round dot, an instanced quad read
// straight from the sim's own buffers (no readback), with the lava's camera and a depth buffer of its
// own so a near dot hides a far one. Drawn after the march into the same view: in Dots the march
// draws only the background, the glass and the cells (render.js noLava) and the field is not built;
// in Both over the lava, dimmed by a veil of the background.
//
// Colour (look.colour): 0 Temperature, the theme's gradient as the lava's (a dark dot lifted to a floor
// of brightness and given a lighter rim, so Thermal's cold lava, black on black, still shows); 1 Kind
// (the sim's classes, below); 2 Speed (the particle's move over its last step, of Speed full
// spacings); 3 Origin (its height at Mark, of the lava's own height then, in 8 bands: the layers, so
// an overturn or a lid lifted as a slab shows).
// Slice (look.slice): only the particles within that share of the depth around a plane (Slice at, a
// share of the depth from the front; the tank's planes face the glass, the cylinder's go through the
// axis facing the camera). A merged or free slot (MASS <= 0) is never drawn.
// Origin's heights live in a buffer of their own, written once at Mark (two dispatches), and carried
// through the sim's reorder (sim.js carry, two dispatches every 30 steps while Origin is shown).
const DOTS_WGSL = /* wgsl */`
struct D {
  cam: vec4f,    // camera position, w: the near plane
  fwd: vec4f,    // w: tan of half the vertical field of view
  right: vec4f,  // w: aspect
  up: vec4f,     // w: the off axis view's shift
  scr: vec4f,    // width, height in pixels, the dot's diameter in pixels at mid, mid (the distance it is that size at)
  look: vec4f,   // interpolation alpha, temperature to the gradient, colour mode, FLIP N RELAX (1)
  plane: vec4f,  // the slice's normal xyz, w: its offset
  slc: vec4f,    // x: half the slice's thickness (0 all), y: Speed full in sim units, z: the background's luma
  at: vec4f,     // the gradient's stops
  c0: vec4f, c1: vec4f, c2: vec4f, c3: vec4f, c4: vec4f,
  off: vec4u,    // PREV (vec4s), HOME (floats), MASS (floats), the bulk flag (GF floats)
}
@group(0) @binding(0) var<uniform> u: D;
@group(0) @binding(1) var<storage, read> V: array<vec4f>;
@group(0) @binding(2) var<storage, read> F: array<f32>;
@group(0) @binding(3) var<storage, read> GF: array<f32>;
@group(0) @binding(4) var<storage, read> ORIG: array<f32>;
@group(0) @binding(5) var<storage, read> LIT: array<f32>; // a cell or pot's light: 1 a lit floor cell, 2 a chilled ceiling cell

fn heatColor(u0: f32) -> vec3f {
  let x = clamp(u0, 0.0, 1.0);
  var a = array<f32, 5>(0.0, u.at.x, u.at.y, u.at.z, 1.0);
  var c = array<vec3f, 5>(u.c0.xyz, u.c1.xyz, u.c2.xyz, u.c3.xyz, u.c4.xyz);
  var k = 0;
  for (var j = 0; j < 3; j++) { if (x > a[j + 1]) { k = j + 1; } }
  let span = a[k + 1] - a[k];
  let f = select(0.0, clamp((x - a[k]) / span, 0.0, 1.0), span > 0.0);
  return mix(c[k], c[k + 1], f);
}
// Speed: slate blue still, cyan, yellow, red, white at Speed full
fn speedRamp(x0: f32) -> vec3f {
  let x = clamp(x0, 0.0, 1.0) * 4.0;
  let c = array<vec3f, 5>(vec3f(0.18, 0.22, 0.5), vec3f(0.0, 0.85, 1.0), vec3f(1.0, 0.95, 0.1), vec3f(1.0, 0.2, 0.05), vec3f(1.0));
  let k = min(u32(x), 3u);
  return mix(c[k], c[k + 1u], x - f32(k));
}
// Origin's bands, bottom to top; in a cell at Mark grey, under the ceiling's cells white
fn originColor(h: f32) -> vec3f {
  if (h < -0.5) { return vec3f(0.45); }
  if (h > 1.5) { return vec3f(1.0); }
  let c = array<vec3f, 8>(vec3f(0.25, 0.2, 0.95), vec3f(0.1, 0.6, 1.0), vec3f(0.0, 0.95, 0.8), vec3f(0.3, 0.95, 0.2),
    vec3f(0.95, 0.95, 0.1), vec3f(1.0, 0.55, 0.05), vec3f(0.95, 0.1, 0.1), vec3f(0.95, 0.2, 0.85));
  return c[min(u32(clamp(h, 0.0, 1.0) * 8.0), 7u)];
}

struct VO { @builtin(position) p: vec4f, @location(0) col: vec3f, @location(1) q: vec2f }
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) i: u32) -> VO {
  var o: VO;
  o.p = vec4f(0.0, 0.0, -2.0, 1.0); // not drawn: clipped
  let mass = F[u.off.z + i];
  if (mass <= 0.0) { return o; }
  let now = V[i];
  let was = V[u.off.x + i];
  let p = mix(was.xyz, now.xyz, u.look.x);
  if (u.slc.x > 0.0 && abs(dot(u.plane.xyz, p) - u.plane.w) > u.slc.x) { return o; }
  let rel = p - u.cam.xyz;
  let z = dot(rel, u.fwd.xyz);
  if (z <= u.cam.w) { return o; }
  let sx = dot(rel, u.right.xyz) / z / (u.fwd.w * u.right.w);
  let sy = (dot(rel, u.up.xyz) / z - u.up.w) / u.fwd.w;
  let corner = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0));
  let q = corner[vi];
  let r = max(0.75, 0.5 * u.scr.z * u.scr.w / z); // the radius in pixels, as the distance shrinks it
  let ndc = vec2f(sx, sy) + q * r * 2.0 / u.scr.xy;
  o.p = vec4f(ndc * z, u.cam.w, z); // reversed depth: near / z, nearer larger
  o.q = q;
  let mode = u.look.z;
  var col: vec3f;
  if (mode < 0.5) {
    col = heatColor(mix(was.w, now.w, u.look.x) * u.look.y);
  } else if (mode < 1.5) {
    let home = F[u.off.y + i];
    let bulk = u.look.w > 0.5 && GF[u.off.w + i] > 0.5;
    if (mass > 1.0) { col = vec3f(0.25, 1.0, 0.4); } // merged (Merge)
    else if (home >= 0.0) {
      let l = LIT[u32(home)];
      col = select(select(vec3f(0.5), vec3f(1.0, 0.95, 0.2), l > 0.5 && l < 1.5), vec3f(0.2, 0.9, 1.0), l > 1.5);
    } else { col = select(vec3f(1.0, 0.38, 0.12), vec3f(0.2, 0.45, 1.0), bulk); }
  } else if (mode < 2.5) {
    col = speedRamp(length(now.xyz - was.xyz) / u.slc.y);
  } else {
    col = originColor(ORIG[i]);
  }
  o.col = col;
  return o;
}
@fragment fn fs(i: VO) -> @location(0) vec4f {
  let r = length(i.q);
  if (r > 1.0) { discard; }
  var col = i.col;
  // a floor of visibility: a dark dot lifted toward grey, and a rim of the contrast colour
  let l = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  let dark = u.slc.z < 0.5;
  if (dark) { col += vec3f(max(0.0, 0.1 - l)) * vec3f(0.9, 0.95, 1.2); }
  let rim = smoothstep(0.62, 0.9, r) * 0.55 * (1.0 - smoothstep(0.05, 0.3, l)); // the darker the dot, the stronger its rim
  col = mix(col, select(vec3f(0.0), vec3f(0.8), dark), rim);
  return vec4f(col, 1.0);
}
// Both: the lava under a veil of the background
@vertex fn vsVeil(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0.0, 1.0);
}
@fragment fn fsVeil() -> @location(0) vec4f { return vec4f(u.c0.w, u.c1.w, u.c2.w, u.c3.w); }
`
// Mark: the lava's height span (free lava, HOME < 0), then each particle's height in it; and the
// sim's reorder carried (sim.js carry)
const ORIGIN_WGSL = /* wgsl */`
struct M { n: u32, cap: u32, cells: u32, homeOff: u32, massOff: u32, pad0: u32, pad1: u32, pad2: u32 }
@group(0) @binding(0) var<uniform> m: M;
@group(0) @binding(1) var<storage, read> V: array<vec4f>;
@group(0) @binding(2) var<storage, read> F: array<f32>;
@group(0) @binding(3) var<storage, read_write> ORIG: array<f32>;
@group(0) @binding(4) var<storage, read_write> SPAN: array<atomic<u32>>;
fn key(f: f32) -> u32 { let b = bitcast<u32>(f); return select(b | 0x80000000u, ~b, (b & 0x80000000u) != 0u); }
fn unkey(k: u32) -> f32 { return bitcast<f32>(select(~k, k & 0x7fffffffu, (k & 0x80000000u) != 0u)); }
fn free(i: u32) -> bool { return F[m.massOff + i] > 0.0 && F[m.homeOff + i] < 0.0; }
@compute @workgroup_size(64) fn span(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= m.n || !free(i)) { return; }
  let k = key(V[i].y);
  atomicMin(&SPAN[0], k); atomicMax(&SPAN[1], k);
}
@compute @workgroup_size(64) fn mark(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= m.n) { return; }
  let lo = unkey(atomicLoad(&SPAN[0])); let hi = unkey(atomicLoad(&SPAN[1]));
  let y = V[i].y;
  if (free(i)) { ORIG[i] = clamp((y - lo) / max(hi - lo, 1e-3), 0.0, 0.9999); }
  else { ORIG[i] = select(-1.0, 2.0, y > hi); }
}
`
const CARRY_WGSL = /* wgsl */`
struct M { n: u32, cap: u32, cells: u32, homeOff: u32, massOff: u32, pad0: u32, pad1: u32, pad2: u32 }
@group(0) @binding(0) var<uniform> m: M;
@group(0) @binding(1) var<storage, read> U: array<u32>;
@group(0) @binding(2) var<storage, read_write> ORIG: array<f32>;
@group(0) @binding(3) var<storage, read_write> TMP: array<f32>;
// as sim.js gather1 and put1: slot k takes the particle SORTED(k), the first LIVE() slots
@compute @workgroup_size(64) fn gather(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= m.n) { return; }
  let live = U[2u * m.cap + m.cells];
  TMP[k] = select(ORIG[k], ORIG[U[m.cap + k]], k < live);
}
@compute @workgroup_size(64) fn put(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= m.n) { return; }
  ORIG[k] = TMP[k];
}
`

export const COLOURS = { temperature: 0, kind: 1, speed: 2, origin: 3 }

export function createDots (device, format) {
  const mod = (code, label) => { const m = device.createShaderModule({ code, label }); m.getCompilationInfo().then(info => { for (const x of info.messages) if (x.type === 'error') console.error(`dots ${label} ${x.lineNum}:${x.linePos} ${x.message}`) }); return m }
  const dm = mod(DOTS_WGSL, 'dots')
  const depthStencil = (write, compare) => ({ format: 'depth32float', depthWriteEnabled: write, depthCompare: compare })
  const pipe = device.createRenderPipeline({ layout: 'auto', vertex: { module: dm, entryPoint: 'vs' }, fragment: { module: dm, entryPoint: 'fs', targets: [{ format }] }, primitive: { topology: 'triangle-list' }, depthStencil: depthStencil(true, 'greater') })
  const veil = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: dm, entryPoint: 'vsVeil' },
    fragment: { module: dm, entryPoint: 'fsVeil', targets: [{ format, blend: { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'zero', dstFactor: 'one' } } }] },
    primitive: { topology: 'triangle-list' },
    depthStencil: depthStencil(false, 'always')
  })
  const om = mod(ORIGIN_WGSL, 'dots origin')
  const spanPipe = device.createComputePipeline({ layout: 'auto', compute: { module: om, entryPoint: 'span' } })
  const markPipe = device.createComputePipeline({ layout: 'auto', compute: { module: om, entryPoint: 'mark' } })
  const cm = mod(CARRY_WGSL, 'dots carry')
  const gatherPipe = device.createComputePipeline({ layout: 'auto', compute: { module: cm, entryPoint: 'gather' } })
  const putPipe = device.createComputePipeline({ layout: 'auto', compute: { module: cm, entryPoint: 'put' } })
  const ubuf = device.createBuffer({ size: 15 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const mbuf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const spanBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
  const dummy = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE })
  let depth = null
  let at = null // per sim: { sim, orig, tmp, lit, bg, ... }
  let markDue = false
  let carrying = false // Origin in use: the sim's reorder carries its heights

  function forSim (sim, wantOrigin) {
    if (!at || at.sim !== sim) {
      if (at) for (const b of at.owned) b.destroy()
      const pots = Math.max(1, sim.layout.pots.length, (sim.layout.nFloor || 0) + (sim.layout.nCeil || 0)) // the honeycomb's cells are not in pots
      const lit = device.createBuffer({ size: 4 * pots, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
      at = { sim, lit, pots, orig: null, owned: [lit], bg: null, litKey: '' }
      device.queue.writeBuffer(mbuf, 0, new Uint32Array([sim.n, sim.capacity, sim.cells, 5 * sim.capacity, 6 * sim.capacity, 0, 0, 0]))
      if (wantOrigin) markDue = true
    }
    if (wantOrigin && !at.orig) {
      const st = size => device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
      at.orig = st(4 * sim.capacity); at.tmp = st(4 * sim.capacity)
      at.owned.push(at.orig, at.tmp)
      at.markBG = [spanPipe, markPipe].map(p => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: mbuf } }, { binding: 1, resource: { buffer: sim.posBuf } }, { binding: 2, resource: { buffer: sim.densBuf } }, { binding: 3, resource: { buffer: at.orig } }, { binding: 4, resource: { buffer: spanBuf } }].filter(e => p === markPipe || e.binding !== 3) }))
      at.carryBG = [gatherPipe, putPipe].map(p => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: mbuf } }, { binding: 1, resource: { buffer: sim.buffers.U } }, { binding: 2, resource: { buffer: at.orig } }, { binding: 3, resource: { buffer: at.tmp } }].filter(e => p === gatherPipe || e.binding !== 1) }))
      const mine = at
      if (sim.carry) sim.carry.push((ph, groups) => { if (!carrying || at !== mine) return; ph.run(gatherPipe, mine.carryBG[0], 'origin', groups); ph.run(putPipe, mine.carryBG[1], 'origin', groups) })
      at.bg = null
      markDue = true
    }
    if (!at.bg) {
      at.bg = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ubuf } }, { binding: 1, resource: { buffer: sim.posBuf } }, { binding: 2, resource: { buffer: sim.densBuf } }, { binding: 3, resource: { buffer: sim.buffers.GF } }, { binding: 4, resource: { buffer: at.orig || dummy } }, { binding: 5, resource: { buffer: at.lit } }] })
      at.veilBG = device.createBindGroup({ layout: veil.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ubuf } }] })
    }
    return at
  }

  // look: { size, colour (COLOURS), slice, sliceAt, speed (Speed full, spacings a step), spacing, alpha,
  // gravity, theme, veil (0 none, else the veil's opacity), flip, mid }; c: the camera; size: { w, h }
  function draw (encoder, view, sim, c, look, geo, size, prof = null) {
    const origin = look.colour === COLOURS.origin
    carrying = origin
    const s = forSim(sim, origin)
    if (origin && markDue) {
      markDue = false
      device.queue.writeBuffer(spanBuf, 0, new Uint32Array([0xffffffff, 0, 0, 0]))
      const p = encoder.beginComputePass()
      const g = Math.ceil(sim.n / 64)
      p.setPipeline(spanPipe); p.setBindGroup(0, s.markBG[0]); p.dispatchWorkgroups(g)
      p.setPipeline(markPipe); p.setBindGroup(0, s.markBG[1]); p.dispatchWorkgroups(g)
      p.end()
    }
    if (look.colour === COLOURS.kind) {
      const flags = new Float32Array(s.pots)
      const nCeil = sim.layout.nCeil || 0
      for (const el of [...sim.elements, ...(sim.chillers || [])]) if (el.heat > 0 && el.glow > 0 && el.pot >= 0 && el.pot < s.pots) flags[el.pot] = el.pot < nCeil ? 2 : 1
      const key = flags.join()
      if (key !== s.litKey) { s.litKey = key; device.queue.writeBuffer(s.lit, 0, flags) }
    }
    if (!depth || depth.w !== size.w || depth.h !== size.h) {
      if (depth) depth.tex.destroy()
      const tex = device.createTexture({ size: [size.w, size.h], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT })
      depth = { tex, w: size.w, h: size.h, view: tex.createView() }
    }
    // the slice's plane: the tank's faces the glass (z), the cylinder's goes through the axis facing the camera
    let n = [0, 0, 1]
    let off = geo.box.lo[2] + look.sliceAt * (geo.box.hi[2] - geo.box.lo[2])
    if (geo.kind === 'cylinder') {
      const l = Math.hypot(c.fwd[0], c.fwd[2]) || 1
      n = [c.fwd[0] / l, 0, c.fwd[2] / l]
      off = (look.sliceAt - 0.5) * geo.depthSpan
    }
    const th = look.theme
    const col = k => [th[k].r / 255, th[k].g / 255, th[k].b / 255]
    const bg = th.bgColor
    const bgL = (0.2126 * bg.r + 0.7152 * bg.g + 0.0722 * bg.b) / 255
    const veilC = [bg.r / 255, bg.g / 255, bg.b / 255, look.veil || 0]
    const u = new Float32Array(15 * 4)
    u.set([...c.pos, 1e-3 * look.mid, ...c.fwd, c.tanHalf, ...c.right, c.aspect, ...c.up, c.shift || 0,
      size.w, size.h, look.size, look.mid,
      look.alpha, 1 / (2 * look.gravity), look.colour, look.flip ? 1 : 0,
      ...n, off,
      look.slice * geo.depthSpan / 2, Math.max(1e-4, look.speed * look.spacing), bgL, 0,
      th.heatCoolAt ?? 0.25, th.heatWarmAt ?? 0.5, th.heatHotAt ?? 0.75, 0,
      ...col('heatCold'), veilC[0], ...col('heatCool'), veilC[1], ...col('heatWarm'), veilC[2], ...col('heatHot'), veilC[3], ...col('heatPeak'), 0])
    new Uint32Array(u.buffer, 14 * 16, 4).set([sim.prevOffset / 16, 5 * sim.capacity, 6 * sim.capacity, 14 * sim.nodes])
    device.queue.writeBuffer(ubuf, 0, u)
    const stamp = prof ? prof.stamp('draw/dots', true) : {}
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }], depthStencilAttachment: { view: depth.view, depthClearValue: 0, depthLoadOp: 'clear', depthStoreOp: 'discard' }, ...stamp })
    if (look.veil > 0) { pass.setPipeline(veil); pass.setBindGroup(0, s.veilBG); pass.draw(3) }
    pass.setPipeline(pipe); pass.setBindGroup(0, s.bg)
    pass.draw(6, sim.n)
    pass.end()
  }
  return { draw, mark () { markDue = true } }
}
