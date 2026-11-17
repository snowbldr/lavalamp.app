// The 3D lava pilot's metaballs. Each frame the particles are splatted into a 3D grid finer than
// the simulation's (integer atomics, a smooth (1 - r²/h²)³ kernel, its radius set from the wax's
// rest spacing so the field sits near 1 inside the wax), blurred once with a 3³ tent into an
// rgba16float 3D texture (density, density times heat), and a coarse max of it is kept at a
// quarter of the resolution for skipping empty space. A full screen fragment shader then
// ray-marches the inside of the glass: coarse blocks under the iso level are jumped, the rest
// stepped at half a voxel and the crossing refined by bisection. The surface is shaded as warm
// wax lit from a bulb under the lamp: heat coloured, wrapped diffuse with a soft shadow toward
// the bulb, light through thin wax (the density along the view ray behind the surface), Li style
// ambient occlusion from the field just outside the surface, Fresnel reflection of a dim room.
// The liquid scatters the bulb's light, the glass is a Fresnel sheen on a tapered cylinder, and a
// metal base and cap make it read as a lamp.

const SPLAT_WGSL = /* wgsl */`
struct RP { rx: u32, ry: u32, rz: u32, n: u32, scale: f32, h: f32, norm: f32, pad: f32 }
@group(0) @binding(0) var<uniform> R: RP;
@group(0) @binding(1) var<storage, read> pos: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> racc: array<atomic<u32>>;
const WR = 1024.0;
@compute @workgroup_size(64) fn splat(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= R.n) { return; }
  let p = pos[i];
  let pr = p.xyz * R.scale;
  let dimsI = vec3i(i32(R.rx), i32(R.ry), i32(R.rz));
  let lo = max(vec3i(ceil(pr - 0.5 - R.h)), vec3i(0));
  let hi = min(vec3i(floor(pr - 0.5 + R.h)), dimsI - vec3i(1));
  let V = R.rx * R.ry * R.rz;
  let ih2 = 1.0 / (R.h * R.h);
  for (var z = lo.z; z <= hi.z; z++) {
    for (var y = lo.y; y <= hi.y; y++) {
      for (var x = lo.x; x <= hi.x; x++) {
        let d = vec3f(f32(x), f32(y), f32(z)) + 0.5 - pr;
        let q = dot(d, d) * ih2;
        if (q < 1.0) {
          let a = 1.0 - q;
          let w = a * a * a;
          let k = u32(x) + R.rx * (u32(y) + R.ry * u32(z));
          atomicAdd(&racc[k], u32(w * WR));
          atomicAdd(&racc[V + k], u32(w * p.w * WR));
        }
      }
    }
  }
}
`

const RESOLVE_WGSL = /* wgsl */`
struct RP { rx: u32, ry: u32, rz: u32, n: u32, scale: f32, h: f32, norm: f32, pad: f32 }
@group(0) @binding(0) var<uniform> R: RP;
@group(0) @binding(1) var<storage, read> racc: array<u32>;
@group(0) @binding(2) var field: texture_storage_3d<rgba16float, write>;
const WR = 1024.0;
@compute @workgroup_size(4, 4, 4) fn resolve(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= R.rx || id.y >= R.ry || id.z >= R.rz) { return; }
  let V = R.rx * R.ry * R.rz;
  var s = vec2f(0.0);
  for (var dz = -1; dz <= 1; dz++) {
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        let q = vec3i(id) + vec3i(dx, dy, dz);
        if (any(q < vec3i(0)) || q.x >= i32(R.rx) || q.y >= i32(R.ry) || q.z >= i32(R.rz)) { continue; }
        let w = f32((2 - abs(dx)) * (2 - abs(dy)) * (2 - abs(dz)));
        let k = u32(q.x) + R.rx * (u32(q.y) + R.ry * u32(q.z));
        s += w * vec2f(f32(racc[k]), f32(racc[V + k]));
      }
    }
  }
  s = s / (64.0 * WR * R.norm);
  textureStore(field, id, vec4f(s, 0.0, 1.0));
}
`

const COARSE_WGSL = /* wgsl */`
@group(0) @binding(0) var fieldT: texture_3d<f32>;
@group(0) @binding(1) var coarse: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4) fn coarsen(@builtin(global_invocation_id) id: vec3u) {
  let cd = textureDimensions(coarse);
  if (any(id >= cd)) { return; }
  let fd = vec3i(textureDimensions(fieldT));
  let base = vec3i(id) * 4;
  var m = 0.0;
  for (var z = -1; z <= 4; z++) {
    for (var y = -1; y <= 4; y++) {
      for (var x = -1; x <= 4; x++) {
        let q = clamp(base + vec3i(x, y, z), vec3i(0), fd - vec3i(1));
        m = max(m, textureLoad(fieldT, q, 0).x);
      }
    }
  }
  textureStore(coarse, id, vec4f(m, 0.0, 0.0, 1.0));
}
`

const MARCH_WGSL = /* wgsl */`
struct U {
  cam: vec4f,    // xyz camera position (world), w time
  fwd: vec4f,    // w tan(fov/2)
  right: vec4f,  // w aspect
  up: vec4f,
  grid: vec4f,   // nx, ny, nz, world size of a cell
  lamp: vec4f,   // glass radius at the floor and top (world), iso, render scale
  look: vec4f,   // glow, translucency, ao, exposure
  liquid: vec4f, // rgb tint, density
}
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var fieldT: texture_3d<f32>;
@group(0) @binding(2) var coarseT: texture_3d<f32>;
@group(0) @binding(3) var samp: sampler;

struct VO { @builtin(position) p: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> VO {
  let x = f32((i << 1u) & 2u) * 2.0 - 1.0;
  let y = f32(i & 2u) * 2.0 - 1.0;
  var o: VO;
  o.p = vec4f(x, y, 0.0, 1.0);
  o.uv = vec2f(x, y);
  return o;
}

const H = 1.0; // the glass runs y = -H to H
const BULB = vec3f(0.0, -1.12, 0.0);

fn dims() -> vec3f { return u.grid.xyz; }
fn toGrid(w: vec3f) -> vec3f { return w / u.grid.w + 0.5 * dims(); }
fn dens(g: vec3f) -> f32 { return textureSampleLevel(fieldT, samp, g / dims(), 0.0).x; }
fn field(g: vec3f) -> vec2f { return textureSampleLevel(fieldT, samp, g / dims(), 0.0).xy; }

// A frustum (convex) from y0 radius ra to y1 radius rb about the y axis: the ray's inside interval.
fn frustum(o: vec3f, d: vec3f, y0: f32, y1: f32, ra: f32, rb: f32) -> vec2f {
  let b = (rb - ra) / (y1 - y0);
  let a = ra - b * y0;
  var tmin = -1e9;
  var tmax = 1e9;
  if (abs(d.y) > 1e-7) {
    let ta = (y0 - o.y) / d.y;
    let tb = (y1 - o.y) / d.y;
    tmin = min(ta, tb);
    tmax = max(ta, tb);
  } else if (o.y < y0 || o.y > y1) { return vec2f(1.0, -1.0); }
  let k = a + b * o.y;
  let A = d.x * d.x + d.z * d.z - b * b * d.y * d.y;
  let B = 2.0 * (o.x * d.x + o.z * d.z - b * d.y * k);
  let C = o.x * o.x + o.z * o.z - k * k;
  let disc = B * B - 4.0 * A * C;
  if (abs(A) < 1e-9) { return vec2f(1.0, -1.0); }
  if (disc < 0.0) {
    if (A > 0.0) { return vec2f(1.0, -1.0); }
    return vec2f(tmin, tmax);
  }
  let sq = sqrt(disc);
  let r1 = min((-B - sq) / (2.0 * A), (-B + sq) / (2.0 * A));
  let r2 = max((-B - sq) / (2.0 * A), (-B + sq) / (2.0 * A));
  if (A > 0.0) { return vec2f(max(tmin, r1), min(tmax, r2)); }
  let i1 = vec2f(tmin, min(tmax, r1));
  if (i1.x <= i1.y) { return i1; }
  return vec2f(max(tmin, r2), tmax);
}
fn frustumNormal(p: vec3f, y0: f32, y1: f32, ra: f32, rb: f32) -> vec3f {
  if (abs(p.y - y0) < 1e-3) { return vec3f(0.0, -1.0, 0.0); }
  if (abs(p.y - y1) < 1e-3) { return vec3f(0.0, 1.0, 0.0); }
  let b = (rb - ra) / (y1 - y0);
  let r = ra + b * (p.y - y0);
  return normalize(vec3f(p.x, -b * r, p.z));
}

fn bulbLight(p: vec3f) -> f32 {
  let d = p - BULB;
  return 2.4 / (1.0 + 2.2 * dot(d, d));
}

fn env(d: vec3f) -> vec3f {
  var c = vec3f(0.018, 0.016, 0.022);
  // a soft window up and to the left, a warm floor lit by the lamp
  c += vec3f(0.55, 0.6, 0.7) * smoothstep(0.75, 0.95, dot(d, normalize(vec3f(-0.6, 0.55, 0.55))));
  c += vec3f(0.25, 0.08, 0.03) * smoothstep(0.0, -0.6, d.y);
  return c;
}

fn heatColor(t: f32) -> vec3f {
  let cold = vec3f(0.42, 0.02, 0.06);
  let warm = vec3f(0.95, 0.18, 0.03);
  let hot = vec3f(1.0, 0.62, 0.16);
  return select(mix(warm, hot, (t - 0.5) * 2.0), mix(cold, warm, t * 2.0), t < 0.5);
}

fn background(uv: vec2f, d: vec3f) -> vec3f {
  let v = 1.0 - 0.6 * dot(uv * vec2f(u.right.w, 1.0) * 0.6, uv * vec2f(u.right.w, 1.0) * 0.6);
  var c = vec3f(0.035, 0.022, 0.03) * v;
  // the lamp's warm halo on the room
  let mid = vec3f(0.0, -0.2, 0.0);
  let tc = max(dot(mid - u.cam.xyz, d), 0.0);
  let closest = u.cam.xyz + d * tc - mid;
  c += vec3f(0.5, 0.16, 0.05) * 0.10 * exp(-dot(closest, closest) * 1.4);
  return c;
}

fn metal(p: vec3f, n: vec3f, v: vec3f) -> vec3f {
  let r = reflect(-v, n);
  let f = 0.55 + 0.45 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
  var c = env(r) * f * vec3f(0.75, 0.72, 0.7);
  // the bulb's spill on the base's top, the glow down onto the cap
  c += vec3f(1.0, 0.45, 0.15) * 0.25 * smoothstep(-1.12, -1.0, p.y) * max(n.y, 0.0);
  c += vec3f(1.0, 0.4, 0.12) * 0.06 * smoothstep(0.3, -0.6, n.y) * smoothstep(1.0, 1.08, p.y);
  return c + vec3f(0.012);
}

struct Hit { ok: bool, t: f32 }

// March the wax along o + d t (world) for t in [t0, t1].
fn march(o: vec3f, d: vec3f, t0: f32, t1: f32) -> Hit {
  let s = u.grid.w;
  let rs = u.lamp.w;
  let iso = u.lamp.z;
  let og = toGrid(o + d * t0);
  let tEnd = (t1 - t0) / s; // in cells
  let fine = 0.5 / rs;
  let block = 4.0 / rs;
  let cdim = vec3i(textureDimensions(coarseT));
  let inv = 1.0 / select(d, vec3f(1e-6), abs(d) < vec3f(1e-6));
  var t = 0.0;
  var tPrev = 0.0;
  var h: Hit;
  h.ok = false;
  for (var k = 0; k < 600; k++) {
    if (t > tEnd) { break; }
    let g = og + d * t;
    let cv = vec3i(floor(g / block));
    if (all(cv >= vec3i(0)) && all(cv < cdim) && textureLoad(coarseT, cv, 0).x < iso) {
      let bmin = vec3f(cv) * block;
      let tx = (select(bmin, bmin + block, d > vec3f(0.0)) - g) * inv;
      tPrev = t;
      t += max(min(tx.x, min(tx.y, tx.z)), 0.0) + 0.02;
      continue;
    }
    if (dens(g) >= iso) {
      var a = tPrev;
      var b = t;
      for (var j = 0; j < 6; j++) {
        let m = 0.5 * (a + b);
        if (dens(og + d * m) >= iso) { b = m; } else { a = m; }
      }
      h.ok = true;
      h.t = t0 + b * s;
      return h;
    }
    tPrev = t;
    t += fine;
  }
  return h;
}

fn shadeWax(p: vec3f, d: vec3f) -> vec3f {
  let g = toGrid(p);
  let e = 1.0 / u.lamp.w;
  let grad = vec3f(
    dens(g + vec3f(e, 0.0, 0.0)) - dens(g - vec3f(e, 0.0, 0.0)),
    dens(g + vec3f(0.0, e, 0.0)) - dens(g - vec3f(0.0, e, 0.0)),
    dens(g + vec3f(0.0, 0.0, e)) - dens(g - vec3f(0.0, 0.0, e)));
  let n = -normalize(grad + vec3f(0.0, 1e-6, 0.0));
  let v = -d;
  let f = field(g);
  let heat = clamp(f.y / max(f.x, 1e-4), 0.0, 1.0);
  let base = heatColor(heat);
  let L = normalize(BULB - p);
  let li = bulbLight(p);
  // soft shadow toward the bulb through the wax
  var occ = 0.0;
  for (var k = 1; k <= 6; k++) { occ += dens(g + L * (f32(k) * 1.6)); }
  let shadow = exp(-0.35 * occ);
  // light through thin wax: how much wax lies behind the surface along the view
  var thick = 0.0;
  for (var k = 1; k <= 6; k++) { thick += dens(g + d * (f32(k) * 1.2)); }
  let through = exp(-0.22 * thick);
  // ambient occlusion from wax just outside the surface
  let ao = clamp(1.0 - 0.45 * (dens(g + n * 1.5) + dens(g + n * 3.0) + 0.5 * dens(g + n * 6.0)), 0.25, 1.0);
  let wrap = max((dot(n, L) + 0.4) / 1.4, 0.0);
  var c = base * (wrap * li * mix(0.35, 1.0, shadow) * 0.8 + 0.05) * ao;
  c += base * u.look.y * through * li * 0.9;
  c += base * u.look.x * heat * heat * 0.9;
  let F = 0.035 + 0.965 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
  c = mix(c, env(reflect(d, n)) * ao, F);
  c += vec3f(1.0, 0.7, 0.45) * pow(max(dot(n, normalize(L + v)), 0.0), 50.0) * li * 0.25 * shadow;
  return c;
}

@fragment fn fs(i: VO) -> @location(0) vec4f {
  let o = u.cam.xyz;
  let d = normalize(u.fwd.xyz + i.uv.x * u.fwd.w * u.right.w * u.right.xyz + i.uv.y * u.fwd.w * u.up.xyz);
  let ra = u.lamp.x;
  let rb = u.lamp.y;
  var col = background(i.uv, d);
  // the opaque parts: base and cap
  var tOpaque = 1e9;
  let base = frustum(o, d, -1.42, -H, ra * 1.55, ra * 1.06);
  if (base.x <= base.y && base.y > 0.0) {
    let t = max(base.x, 0.0);
    let p = o + d * t;
    col = metal(p, frustumNormal(p, -1.42, -H, ra * 1.55, ra * 1.06), -d);
    tOpaque = t;
  }
  let cap = frustum(o, d, H, 1.28, rb * 1.06, rb * 0.62);
  if (cap.x <= cap.y && cap.y > 0.0 && max(cap.x, 0.0) < tOpaque) {
    let t = max(cap.x, 0.0);
    let p = o + d * t;
    col = metal(p, frustumNormal(p, H, 1.28, rb * 1.06, rb * 0.62), -d);
    tOpaque = t;
  }
  let glass = frustum(o, d, -H, H, ra, rb);
  if (glass.x <= glass.y && glass.y > 0.0 && max(glass.x, 0.0) < tOpaque) {
    let t0 = max(glass.x, 0.0);
    let t1 = min(glass.y, tOpaque);
    let h = march(o, d, t0, t1);
    let tEnd = select(t1, h.t, h.ok);
    var behind = col;
    if (h.ok) { behind = shadeWax(o + d * h.t, d); }
    // the liquid: tint what is behind it and scatter the bulb's light
    let seg = tEnd - t0;
    var scatter = 0.0;
    for (var k = 0; k < 6; k++) { scatter += bulbLight(o + d * (t0 + (f32(k) + 0.5) / 6.0 * seg)); }
    scatter *= seg / 6.0;
    let absorb = exp(-seg * u.liquid.w * (vec3f(1.0) - u.liquid.rgb));
    col = behind * select(absorb, mix(vec3f(1.0), absorb, 0.5), h.ok) + u.liquid.rgb * scatter * u.liquid.w * 0.35;
    // the glass: a Fresnel sheen at its near side
    let pg = o + d * t0;
    let ng = frustumNormal(pg, -H, H, ra, rb);
    let F = 0.04 + 0.96 * pow(1.0 - abs(dot(ng, -d)), 5.0);
    col = mix(col, env(reflect(d, ng)), F) + vec3f(0.6, 0.65, 0.7) * 0.05 * pow(1.0 - abs(dot(ng, -d)), 3.0);
  }
  col = vec3f(1.0) - exp(-col * u.look.w);
  return vec4f(pow(col, vec3f(1.0 / 2.2)), 1.0);
}
`

const WG = 64

// The kernel's volume: the sum of (1 - r²/h²)³ over a unit lattice is close to the integral
// 4π h³ · 16/315 for h past a voxel or so.
const kernelVolume = h => 4 * Math.PI * h ** 3 * 16 / 315

export function createRenderer (device, format) {
  const splatModule = device.createShaderModule({ code: SPLAT_WGSL, label: 'lava3d splat' })
  const resolveModule = device.createShaderModule({ code: RESOLVE_WGSL, label: 'lava3d resolve' })
  const coarseModule = device.createShaderModule({ code: COARSE_WGSL, label: 'lava3d coarse' })
  const marchModule = device.createShaderModule({ code: MARCH_WGSL, label: 'lava3d march' })
  const splatPipe = device.createComputePipeline({ layout: 'auto', compute: { module: splatModule, entryPoint: 'splat' } })
  const resolvePipe = device.createComputePipeline({ layout: 'auto', compute: { module: resolveModule, entryPoint: 'resolve' } })
  const coarsePipe = device.createComputePipeline({ layout: 'auto', compute: { module: coarseModule, entryPoint: 'coarsen' } })
  const marchPipe = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: marchModule, entryPoint: 'vs' },
    fragment: { module: marchModule, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list' }
  })
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge' })
  const rpBuf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const uBuf = device.createBuffer({ size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  let state = null

  // Build the field for a simulation: render scale rs voxels per cell.
  function attach (sim, rs) {
    if (state) for (const r of state.owned) r.destroy()
    const rx = sim.nx * rs
    const ry = sim.ny * rs
    const rz = sim.nz * rs
    const V = rx * ry * rz
    const racc = device.createBuffer({ size: 2 * V * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
    const fieldTex = device.createTexture({ dimension: '3d', size: [rx, ry, rz], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING })
    const cx = Math.ceil(rx / 4)
    const cy = Math.ceil(ry / 4)
    const cz = Math.ceil(rz / 4)
    const coarseTex = device.createTexture({ dimension: '3d', size: [cx, cy, cz], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING })
    const splatBG = device.createBindGroup({ layout: splatPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: rpBuf } }, { binding: 1, resource: { buffer: sim.posBuf } }, { binding: 2, resource: { buffer: racc } }] })
    const resolveBG = device.createBindGroup({ layout: resolvePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: rpBuf } }, { binding: 1, resource: { buffer: racc } }, { binding: 2, resource: fieldTex.createView() }] })
    const coarseBG = device.createBindGroup({ layout: coarsePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: fieldTex.createView() }, { binding: 1, resource: coarseTex.createView() }] })
    const marchBG = device.createBindGroup({ layout: marchPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uBuf } }, { binding: 1, resource: fieldTex.createView() }, { binding: 2, resource: coarseTex.createView() }, { binding: 3, resource: sampler }] })
    state = { sim, rs, rx, ry, rz, cx, cy, cz, racc, splatBG, resolveBG, coarseBG, marchBG, owned: [racc, fieldTex, coarseTex] }
  }

  // o: blob (kernel radius over the rest spacing), iso, camera {pos, fwd, right, up, tanHalf, aspect},
  // glow, translucency, exposure, liquid [r, g, b, density], world (world size of a cell)
  function draw (encoder, view, o, passes) {
    const s = state
    const spacing = s.rs / Math.cbrt(s.sim.rest) // voxels between particles at rest
    const h = Math.min(4.5, Math.max(1.2, o.blob * spacing))
    const norm = s.sim.rest / s.rs ** 3 * kernelVolume(h)
    const rp = new ArrayBuffer(32)
    new Uint32Array(rp, 0, 4).set([s.rx, s.ry, s.rz, s.sim.n])
    new Float32Array(rp, 16, 4).set([s.rs, h, norm, 0])
    device.queue.writeBuffer(rpBuf, 0, rp)
    const c = o.camera
    const sim = s.sim
    const uf = new Float32Array(32)
    uf.set([...c.pos, o.time, ...c.fwd, c.tanHalf, ...c.right, c.aspect, ...c.up, 0,
      sim.nx, sim.ny, sim.nz, o.world,
      sim.shape.r0 * o.world, sim.shape.r1 * o.world, o.iso, s.rs,
      o.glow, o.translucency, 0, o.exposure,
      ...o.liquid])
    device.queue.writeBuffer(uBuf, 0, uf)

    encoder.clearBuffer(s.racc)
    let pass = encoder.beginComputePass(passes('splat'))
    pass.setPipeline(splatPipe); pass.setBindGroup(0, s.splatBG)
    pass.dispatchWorkgroups(Math.ceil(sim.n / WG))
    pass.end()
    pass = encoder.beginComputePass(passes('field'))
    pass.setPipeline(resolvePipe); pass.setBindGroup(0, s.resolveBG)
    pass.dispatchWorkgroups(Math.ceil(s.rx / 4), Math.ceil(s.ry / 4), Math.ceil(s.rz / 4))
    pass.setPipeline(coarsePipe); pass.setBindGroup(0, s.coarseBG)
    pass.dispatchWorkgroups(Math.ceil(s.cx / 4), Math.ceil(s.cy / 4), Math.ceil(s.cz / 4))
    pass.end()
    const rpass = encoder.beginRenderPass({
      colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 1] }],
      ...passes('march')
    })
    rpass.setPipeline(marchPipe); rpass.setBindGroup(0, s.marchBG)
    rpass.draw(3)
    rpass.end()
    return { h }
  }

  return { attach, draw }
}
