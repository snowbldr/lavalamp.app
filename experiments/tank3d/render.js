// The tank's metaballs: pilot two's (experiments/lava3d2/render.js), the splat of each particle's
// weight and heat colour (temp / (2 gravity) along the theme's five stops, the 2D lamp's mapping) into
// a 3D field, a tent blur, a coarse max for skipping empty space, and a full screen march, here
// through the tank (its six planes) or the cylinder. From the front the walls are never drawn: what
// is behind the lava is the theme's background colour, and lava against the front glass is shaded
// flat on the glass, as wax pressed on a real tank's side looks. The glass particles are never in
// the particle buffer, so they are never drawn as lava.
//
// Lighting, pilot two's: in linear light, a light over the viewer's shoulder, a wrapped diffuse
// normalised so a surface facing the light shows the gradient's colour exactly, a soft specular, a
// faint rim, a little ambient occlusion from the field. Depth shade (0.12) eases lava toward the
// background with its depth into the container, so the back reads as back; 0 is off.
//
// Peek marches the whole field (the pots too) and draws the container's edges faintly.

const SPLAT_WGSL = /* wgsl */`
struct RP { dims: vec4u, origin: vec4f, k: vec4f, at: vec4f, c0: vec4f, c1: vec4f, c2: vec4f, c3: vec4f, c4: vec4f }
@group(0) @binding(0) var<uniform> R: RP;
@group(0) @binding(1) var<storage, read> V: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> racc: array<atomic<u32>>;
@group(0) @binding(3) var<uniform> prevAt: vec4u;
@group(0) @binding(4) var<storage, read> F: array<f32>;
const WR = 1024.0;
// Droplets. Robert: "when I slice the lava, and rarely on it's own, it creates tiny droplets that don't
// render, then after they settle into big enough globs they suddenly appear again". A lone particle's
// field peaks at 0.16, a pair's at 0.29, three at 0.41, so with the iso at 0.5 nothing under four or
// five particles was drawn. A particle with few neighbours now weighs more: by bead (R.at.w + 1,
// set so a lone particle's field crosses the iso at the Droplets knob's radius, a bead that many
// spacings across) at no neighbours, fading as (1 - d / DROP)^2 to nothing at a density d of DROP.
// At the default of one spacing a pair peaks at 0.68, three at 0.74 to 0.77, four 0.70 to 0.77, nine 0.79, so
// a bigger piece is never drawn smaller; at 2 spacings a lone bead is rounder up close (at 1 it is a
// voxel or two, a sliver or a diamond in Peek) but fours then outgrow nines. The sim's density (sum of
// (1 - r / radius)^2, radius 2.45 spacings) was measured on a sliced lamp: 0.8 for a pair, 1.2 for
// three, 1.4 for four, 2.3 for nine, and at least 2.45 for every particle in a piece of 200 or more
// (one in a thousand under 3.2), so blobs are not touched. The max of one particle's kernel was
// tried first (field = max(sum, single * c)): it showed lone particles but not pairs to fours, and
// put a bead on every particle of a blob's surface (voxels added outside blobs: 85% of their surface
// voxels' count).
const DROP = 2.5;
fn heatColor(u0: f32) -> vec3f {
  let u = clamp(u0, 0.0, 1.0);
  var a = array<f32, 5>(0.0, R.at.x, R.at.y, R.at.z, 1.0);
  var c = array<vec3f, 5>(R.c0.xyz, R.c1.xyz, R.c2.xyz, R.c3.xyz, R.c4.xyz);
  var k = 0;
  for (var j = 0; j < 3; j++) { if (u > a[j + 1]) { k = j + 1; } }
  let span = a[k + 1] - a[k];
  let f = select(0.0, clamp((u - a[k]) / span, 0.0, 1.0), span > 0.0);
  return mix(c[k], c[k + 1], f);
}
@compute @workgroup_size(64) fn splat(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= R.dims.w) { return; }
  let p = mix(V[prevAt.x + i], V[i], R.k.z);
  let u = round(p.w * R.k.w * 2047.0) / 2047.0;
  let col = heatColor(u);
  let dl = max(1.0 - F[prevAt.y + i] / DROP, 0.0);
  let bead = 1.0 + R.at.w * dl * dl;
  let pr = (p.xyz - R.origin.xyz) / R.origin.w;
  let h = R.k.x;
  let dimsI = vec3i(R.dims.xyz);
  let lo = max(vec3i(ceil(pr - 0.5 - h)), vec3i(0));
  let hi = min(vec3i(floor(pr - 0.5 + h)), dimsI - vec3i(1));
  let Vn = R.dims.x * R.dims.y * R.dims.z;
  let ih2 = 1.0 / (h * h);
  for (var z = lo.z; z <= hi.z; z++) {
    for (var y = lo.y; y <= hi.y; y++) {
      for (var x = lo.x; x <= hi.x; x++) {
        let d = vec3f(f32(x), f32(y), f32(z)) + 0.5 - pr;
        let q = dot(d, d) * ih2;
        if (q < 1.0) {
          let a = 1.0 - q;
          let w = a * a * a * WR * bead;
          let kk = u32(x) + R.dims.x * (u32(y) + R.dims.y * u32(z));
          atomicAdd(&racc[kk], u32(w));
          atomicAdd(&racc[Vn + kk], u32(w * col.r));
          atomicAdd(&racc[2u * Vn + kk], u32(w * col.g));
          atomicAdd(&racc[3u * Vn + kk], u32(w * col.b));
        }
      }
    }
  }
}
`
const RESOLVE_WGSL = /* wgsl */`
struct RP { dims: vec4u, origin: vec4f, k: vec4f, at: vec4f, c0: vec4f, c1: vec4f, c2: vec4f, c3: vec4f, c4: vec4f }
@group(0) @binding(0) var<uniform> R: RP;
@group(0) @binding(1) var<storage, read> racc: array<u32>;
@group(0) @binding(2) var field: texture_storage_3d<rgba16float, write>;
const WR = 1024.0;
@compute @workgroup_size(4, 4, 4) fn resolve(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= R.dims.xyz)) { return; }
  let Vn = R.dims.x * R.dims.y * R.dims.z;
  var s = vec4f(0.0);
  for (var dz = -1; dz <= 1; dz++) {
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        let q = vec3i(id) + vec3i(dx, dy, dz);
        if (any(q < vec3i(0)) || any(q >= vec3i(R.dims.xyz))) { continue; }
        let w = f32((2 - abs(dx)) * (2 - abs(dy)) * (2 - abs(dz)));
        let kk = u32(q.x) + R.dims.x * (u32(q.y) + R.dims.y * u32(q.z));
        s += w * vec4f(f32(racc[kk]), f32(racc[Vn + kk]), f32(racc[2u * Vn + kk]), f32(racc[3u * Vn + kk]));
      }
    }
  }
  textureStore(field, id, s / (64.0 * WR * R.k.y));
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
  cam: vec4f, fwd: vec4f, right: vec4f, up: vec4f,
  field: vec4f,   // origin xyz, voxel
  dims: vec4f,    // voxels xyz, iso
  bg: vec4f,      // background, w: the peek walls' amount
  look: vec4f,    // specular, rim, diffuse, edge width
  mode: vec4f,    // kind (0 tank, 1 cylinder), peek, depth shade, cylinder radius
  cyl: vec4f,     // cylinder height, depth span, smooth, 0
  fbox0: vec4f, fbox1: vec4f, // the field's box, for Peek
  pl: array<vec4f, 6>,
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
fn toGrid(w: vec3f) -> vec3f { return (w - u.field.xyz) / u.field.w; }
fn samp4(g: vec3f) -> vec4f { return textureSampleLevel(fieldT, samp, g / u.dims.xyz, 0.0); }
fn dens(g: vec3f) -> f32 { return samp4(g).x; }

struct Span { t0: f32, t1: f32, n0: vec3f, n1: vec3f, k0: i32, k1: i32, ok: bool }
// The tank: the six planes, a convex solid.
fn tankSpan(o: vec3f, d: vec3f) -> Span {
  var s: Span;
  s.ok = false; s.t0 = -1e9; s.t1 = 1e9; s.k0 = -1; s.k1 = -1;
  for (var k = 0; k < 6; k++) {
    let n = u.pl[k].xyz;
    if (dot(n, n) < 0.5) { continue; }
    let den = dot(n, d);
    let num = u.pl[k].w - dot(n, o);
    if (abs(den) < 1e-9) { if (num < 0.0) { return s; } continue; }
    let t = num / den;
    if (den < 0.0) { if (t > s.t0) { s.t0 = t; s.n0 = n; s.k0 = k; } }
    else { if (t < s.t1) { s.t1 = t; s.n1 = n; s.k1 = k; } }
  }
  s.ok = s.t1 > max(s.t0, 0.0);
  return s;
}
// The cylinder: the side about the y axis, between its floor and its top.
fn cylSpan(o: vec3f, d: vec3f) -> Span {
  var s: Span;
  s.ok = false; s.k0 = -1; s.k1 = -1;
  let R = u.mode.w;
  let H = u.cyl.x;
  let a = dot(d.xz, d.xz);
  let b = dot(o.xz, d.xz);
  let c = dot(o.xz, o.xz) - R * R;
  var t0 = -1e9;
  var t1 = 1e9;
  s.n0 = vec3f(0.0); s.n1 = vec3f(0.0);
  if (a > 1e-12) {
    let disc = b * b - a * c;
    if (disc < 0.0) { return s; }
    let q = sqrt(disc);
    t0 = (-b - q) / a; t1 = (-b + q) / a;
    s.n0 = vec3f((o.xz + d.xz * t0).x, 0.0, (o.xz + d.xz * t0).y) / R; s.k0 = 6;
    s.n1 = vec3f((o.xz + d.xz * t1).x, 0.0, (o.xz + d.xz * t1).y) / R; s.k1 = 6;
  } else if (c > 0.0) { return s; }
  if (abs(d.y) > 1e-9) {
    let ta = (0.0 - o.y) / d.y;
    let tb = (H - o.y) / d.y;
    let lo = min(ta, tb);
    let hi = max(ta, tb);
    if (lo > t0) { t0 = lo; s.n0 = vec3f(0.0, -sign(d.y), 0.0); s.k0 = 7; }
    if (hi < t1) { t1 = hi; s.n1 = vec3f(0.0, sign(d.y), 0.0); s.k1 = 7; }
  } else if (o.y < 0.0 || o.y > H) { return s; }
  s.t0 = t0; s.t1 = t1;
  s.ok = t1 > max(t0, 0.0);
  return s;
}
fn container(o: vec3f, d: vec3f) -> Span { if (u.mode.x > 0.5) { return cylSpan(o, d); } return tankSpan(o, d); }
fn boxSpan(o: vec3f, d: vec3f) -> vec2f {
  let inv = 1.0 / select(d, vec3f(1e-9), abs(d) < vec3f(1e-9));
  let ta = (u.fbox0.xyz - o) * inv;
  let tb = (u.fbox1.xyz - o) * inv;
  let mn = min(ta, tb);
  let mx = max(ta, tb);
  return vec2f(max(max(mn.x, mn.y), mn.z), min(min(mx.x, mx.y), mx.z));
}
// Peek's faint edges: how near a point on the container's wall is to another wall.
fn edgeAt(p: vec3f, k: i32) -> f32 {
  let width = u.look.w * u.cyl.x;
  var a = 1e9;
  if (u.mode.x > 0.5) {
    a = min(abs(p.y), abs(u.cyl.x - p.y));
    if (k == 7) { a = u.mode.w - length(p.xz); }
  } else {
    for (var j = 0; j < 6; j++) {
      if (j == k) { continue; }
      let n = u.pl[j].xyz;
      if (dot(n, n) < 0.5) { continue; }
      a = min(a, abs(u.pl[j].w - dot(n, p)));
    }
  }
  return exp(-a / width);
}
fn contrast() -> vec3f {
  let lum = dot(u.bg.rgb, vec3f(0.2126, 0.7152, 0.0722));
  return select(vec3f(0.0), vec3f(0.62), lum < 0.5);
}

struct Hit { ok: bool, t: f32, inside: bool, wall: bool }
fn march(o: vec3f, d: vec3f, t0: f32, t1: f32) -> Hit {
  let s = u.field.w;
  let iso = u.dims.w;
  let og = toGrid(o + d * t0);
  let tEnd = (t1 - t0) / s;
  let block = 4.0;
  let cdim = vec3i(textureDimensions(coarseT));
  let inv = 1.0 / select(d, vec3f(1e-6), abs(d) < vec3f(1e-6));
  var h: Hit;
  h.ok = false; h.wall = false; h.inside = false;
  if (dens(og) >= iso) { h.ok = true; h.t = t0; h.wall = true; return h; }
  var t = 0.0;
  var tPrev = 0.0;
  for (var k = 0; k < 900; k++) {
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
      for (var j = 0; j < 7; j++) {
        let m = 0.5 * (a + b);
        if (dens(og + d * m) >= iso) { b = m; } else { a = m; }
      }
      h.ok = true;
      h.t = t0 + b * s;
      return h;
    }
    tPrev = t;
    t += 0.5;
  }
  return h;
}
fn toLinear(c: vec3f) -> vec3f { return pow(max(c, vec3f(0.0)), vec3f(2.2)); }
fn toDisplay(c: vec3f) -> vec3f { return pow(clamp(c, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2)); }
// The normal. Robert: "is there anythign we can do to get rid of the texture on the surface making it
// look sorta blocky?" Fine stripes in the highlights, and they were the voxels: the field is
// trilinear, so its slope bends at every voxel face, and central differences (1.5 voxels apart) kept
// the bends; the specular power of 60 drew each one as a line. Measured on a highlight: the stripes'
// period was 19, 13 and 11 px at Detail coarse, medium and fine (the voxel's 1.5 : 1 : 0.75) and 13 px
// at Blob size 1.4, 1.7 and 2.2 alike, so not the particles. Differences 3 voxels apart as well
// ("wide") kept them (autocorrelation 0.25 against 0.35); the gradient of the cubic B-spline through
// the same voxels is smooth across the faces and took them out (0.07, high pass 2.4 to 0.6). Smooth
// off is the central differences, as before; the march, and so the silhouettes, are the same.
fn central(g: vec3f) -> vec3f {
  let e = 1.5;
  return vec3f(
    dens(g + vec3f(e, 0.0, 0.0)) - dens(g - vec3f(e, 0.0, 0.0)),
    dens(g + vec3f(0.0, e, 0.0)) - dens(g - vec3f(0.0, e, 0.0)),
    dens(g + vec3f(0.0, 0.0, e)) - dens(g - vec3f(0.0, 0.0, e)));
}
// The cubic B-spline over the voxels along one axis as two trilinear taps (Sigg and Hadwiger, GPU
// Gems 2, 20): the taps' weights in xy, their places in zw. bsD is its derivative's, the same way.
fn bsW(x: f32) -> vec4f {
  let c = x - 0.5;
  let i = floor(c);
  let f = c - i;
  let f2 = f * f;
  let f3 = f2 * f;
  let w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  let w1 = (3.0 * f3 - 6.0 * f2 + 4.0) / 6.0;
  let w2 = (-3.0 * f3 + 3.0 * f2 + 3.0 * f + 1.0) / 6.0;
  let w3 = f3 / 6.0;
  return vec4f(w0 + w1, w2 + w3, i - 0.5 + w1 / (w0 + w1), i + 1.5 + w3 / (w2 + w3));
}
fn bsD(x: f32) -> vec4f {
  let c = x - 0.5;
  let i = floor(c);
  let f = c - i;
  let d0 = -0.5 * (1.0 - f) * (1.0 - f);
  let d1 = 1.5 * f * f - 2.0 * f;
  let d2 = -1.5 * f * f + f + 0.5;
  let d3 = 0.5 * f * f;
  return vec4f(d0 + d1, d2 + d3, i - 0.5 + d1 / (d0 + d1), i + 1.5 + d3 / (d2 + d3));
}
fn cubicGrad(g: vec3f) -> vec3f {
  let wx = bsW(g.x); let wy = bsW(g.y); let wz = bsW(g.z);
  let dx = bsD(g.x); let dy = bsD(g.y); let dz = bsD(g.z);
  var r = vec3f(0.0);
  for (var c = 0; c < 2; c++) {
    for (var b = 0; b < 2; b++) {
      for (var a = 0; a < 2; a++) {
        r.x += dx[a] * wy[b] * wz[c] * dens(vec3f(dx[2 + a], wy[2 + b], wz[2 + c]));
        r.y += wx[a] * dy[b] * wz[c] * dens(vec3f(wx[2 + a], dy[2 + b], wz[2 + c]));
        r.z += wx[a] * wy[b] * dz[c] * dens(vec3f(wx[2 + a], wy[2 + b], dz[2 + c]));
      }
    }
  }
  return r;
}
fn shadeLava(p: vec3f, d: vec3f, wallN: vec3f, gloss: f32) -> vec3f {
  let g = toGrid(p);
  var grad: vec3f;
  if (u.cyl.z > 0.5) { grad = cubicGrad(g); } else { grad = central(g); }
  var n = -normalize(grad + vec3f(0.0, 1e-7, 0.0));
  let onGlass = dot(wallN, wallN) > 0.5;
  if (onGlass) { n = normalize(wallN * 2.0 + n * 0.35); }
  let v = -d;
  let f = samp4(g - n * 0.75);
  let base = toLinear(clamp(f.yzw / max(f.x, 1e-4), vec3f(0.0), vec3f(1.0)));
  let L = normalize(-u.fwd.xyz * 0.75 + u.up.xyz * 0.55 - u.right.xyz * 0.35);
  let diff = clamp((dot(n, L) + 0.35) / 1.35, 0.0, 1.0);
  let light = mix(1.0 - u.look.z, 1.0, diff) / mix(1.0 - u.look.z, 1.0, 0.93);
  var c = base * light;
  let ao = clamp(1.0 - 0.35 * max(dens(g + n * 2.5) - 0.15, 0.0), 0.7, 1.0);
  c *= ao;
  let hv = normalize(L + v);
  // on the glass, and where the lava leaves it, no highlight or rim: the flattened normal wavers with
  // the field, and the contact line is seen edge on; both came out as bright streaks along the pool
  // and up the columns
  if (!onGlass) {
    c += vec3f(u.look.x) * pow(max(dot(n, hv), 0.0), 60.0) * ao * gloss;
    let rim = pow(1.0 - max(dot(n, v), 0.0), 3.0);
    c += base * u.look.y * rim * gloss;
  }
  return toDisplay(c);
}
@fragment fn fs(i: VO) -> @location(0) vec4f {
  let o = u.cam.xyz;
  let d = normalize(u.fwd.xyz + i.uv.x * u.fwd.w * u.right.w * u.right.xyz + i.uv.y * u.fwd.w * u.up.xyz);
  let bg = u.bg.rgb;
  var col = bg;
  let s = container(o, d);
  let peek = u.mode.y > 0.5;
  var t0 = 0.0;
  var t1 = 0.0;
  if (peek) {
    let b = boxSpan(o, d);
    if (b.y <= max(b.x, 0.0)) { return vec4f(col, 1.0); }
    t0 = max(b.x, 0.0); t1 = b.y;
    if (s.ok) { col = mix(bg, contrast(), clamp(0.1 + 0.8 * edgeAt(o + d * s.t1, s.k1), 0.0, 1.0) * u.bg.w); }
  } else {
    if (!s.ok) { return vec4f(col, 1.0); }
    t0 = max(s.t0, 0.0); t1 = s.t1;
  }
  let h = march(o, d, t0, t1);
  if (h.ok) {
    let front = !peek && s.t0 > 0.0;
    let gloss = select(1.0, clamp((h.t - s.t0) / (4.0 * u.field.w) - 0.25, 0.0, 1.0), front);
    col = shadeLava(o + d * h.t, d, select(vec3f(0.0), s.n0, h.wall && front), gloss);
    // depth shade: toward the background with depth into the container
    let into = clamp((h.t - max(s.t0, 0.0)) / u.cyl.y, 0.0, 1.0);
    col = mix(col, bg, u.mode.z * into);
  }
  if (peek && s.ok && s.t0 > 0.0) { col = mix(col, contrast(), 0.6 * edgeAt(o + d * s.t0, s.k0) * u.bg.w); }
  return vec4f(col, 1.0);
}
`

const WG = 64
const kernelVolume = h => 4 * Math.PI * h ** 3 * 16 / 315
export const RENDER_PHASES = ['splat', 'field', 'march']

export function createRenderer (device, format) {
  const mod = (code, label) => { const m = device.createShaderModule({ code, label }); m.getCompilationInfo().then(info => { for (const x of info.messages) if (x.type === 'error') console.error(`render ${label} ${x.lineNum}:${x.linePos} ${x.message}`) }); return m }
  const splatPipe = device.createComputePipeline({ layout: 'auto', compute: { module: mod(SPLAT_WGSL, 'splat'), entryPoint: 'splat' } })
  const resolvePipe = device.createComputePipeline({ layout: 'auto', compute: { module: mod(RESOLVE_WGSL, 'resolve'), entryPoint: 'resolve' } })
  const coarsePipe = device.createComputePipeline({ layout: 'auto', compute: { module: mod(COARSE_WGSL, 'coarse'), entryPoint: 'coarsen' } })
  const marchModule = mod(MARCH_WGSL, 'march')
  const marchPipe = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: marchModule, entryPoint: 'vs' },
    fragment: { module: marchModule, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list' }
  })
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge' })
  const rpBuf = device.createBuffer({ size: 144, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const prevBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const viewBuf = device.createBuffer({ size: 18 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  let state = null

  // The field over box { lo, hi } (sim units), voxel = spacing / detail.
  function attach (sim, spacing, detail, box) {
    if (state) for (const r of state.owned) r.destroy()
    const vox = spacing / detail
    const pad = 2 * spacing
    const origin = box.lo.map(v => v - pad)
    const dims = [0, 1, 2].map(i => Math.ceil((box.hi[i] - box.lo[i] + 2 * pad) / vox))
    const [rx, ry, rz] = dims
    const V = rx * ry * rz
    const racc = device.createBuffer({ size: 16 * V, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
    const fieldTex = device.createTexture({ dimension: '3d', size: [rx, ry, rz], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING })
    const cx = Math.ceil(rx / 4); const cy = Math.ceil(ry / 4); const cz = Math.ceil(rz / 4)
    const coarseTex = device.createTexture({ dimension: '3d', size: [cx, cy, cz], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING })
    const splatBG = device.createBindGroup({ layout: splatPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: rpBuf } }, { binding: 1, resource: { buffer: sim.posBuf } }, { binding: 2, resource: { buffer: racc } }, { binding: 3, resource: { buffer: prevBuf } }, { binding: 4, resource: { buffer: sim.densBuf } }] })
    const resolveBG = device.createBindGroup({ layout: resolvePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: rpBuf } }, { binding: 1, resource: { buffer: racc } }, { binding: 2, resource: fieldTex.createView() }] })
    const coarseBG = device.createBindGroup({ layout: coarsePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: fieldTex.createView() }, { binding: 1, resource: coarseTex.createView() }] })
    const marchBG = device.createBindGroup({ layout: marchPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: viewBuf } }, { binding: 1, resource: fieldTex.createView() }, { binding: 2, resource: coarseTex.createView() }, { binding: 3, resource: sampler }] })
    state = { sim, spacing, vox, origin, rx, ry, rz, cx, cy, cz, box, racc, splatBG, resolveBG, coarseBG, marchBG, owned: [racc, fieldTex, coarseTex] }
    device.queue.writeBuffer(prevBuf, 0, new Uint32Array([sim.prevOffset / 16, sim.densOffset / 4, 0, 0]))
  }
  // o: blob, alpha, gravity, theme, iso, beads (a lone particle's bead across, in spacings; 0 none)
  function setLook (o) {
    const s = state
    const h = Math.max(1.2, o.blob * s.spacing / s.vox)
    const norm = (s.vox / s.spacing) ** 3 * kernelVolume(h)
    // a lone particle's field at the bead's radius, after the tent blur: the weight that lifts it to the iso
    const lone = x => { let t = 0; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) { const q = ((x + a) ** 2 + b * b + c * c) / (h * h); if (q < 1) t += (2 - Math.abs(a)) * (2 - Math.abs(b)) * (2 - Math.abs(c)) * (1 - q) ** 3 } return t / 64 / norm }
    const bead = o.beads > 0 ? Math.max(1, o.iso / lone(0.5 * o.beads * s.spacing / s.vox)) : 1
    const rp = new ArrayBuffer(144)
    new Uint32Array(rp, 0, 4).set([s.rx, s.ry, s.rz, s.sim.n])
    const f = new Float32Array(rp, 16)
    const th = o.theme
    const c = k => [th[k].r / 255, th[k].g / 255, th[k].b / 255, 0]
    f.set([...s.origin, s.vox, h, norm, o.alpha, 1 / (2 * o.gravity), th.heatCoolAt ?? 0.25, th.heatWarmAt ?? 0.5, th.heatHotAt ?? 0.75, bead - 1,
      ...c('heatCold'), ...c('heatCool'), ...c('heatWarm'), ...c('heatHot'), ...c('heatPeak')])
    device.queue.writeBuffer(rpBuf, 0, rp)
  }
  function buildField (encoder, o, passes = () => ({})) {
    const s = state
    setLook(o)
    encoder.clearBuffer(s.racc)
    let pass = encoder.beginComputePass(passes('splat'))
    pass.setPipeline(splatPipe); pass.setBindGroup(0, s.splatBG)
    pass.dispatchWorkgroups(Math.ceil(s.sim.n / WG))
    pass.end()
    pass = encoder.beginComputePass(passes('field'))
    pass.setPipeline(resolvePipe); pass.setBindGroup(0, s.resolveBG)
    pass.dispatchWorkgroups(Math.ceil(s.rx / 4), Math.ceil(s.ry / 4), Math.ceil(s.rz / 4))
    pass.setPipeline(coarsePipe); pass.setBindGroup(0, s.coarseBG)
    pass.dispatchWorkgroups(Math.ceil(s.cx / 4), Math.ceil(s.cy / 4), Math.ceil(s.cz / 4))
    pass.end()
  }
  // c: { pos, fwd, right, up, tanHalf, aspect }; o: iso, bg {r, g, b}, wall, spec, rim, diffuse,
  // edge, peek, depthShade; geo: geometry.js
  function drawView (encoder, view, c, o, geo, passes = () => ({})) {
    const s = state
    const uf = new Float32Array(18 * 4)
    uf.set([...c.pos, 0, ...c.fwd, c.tanHalf, ...c.right, c.aspect, ...c.up, 0,
      ...s.origin, s.vox, s.rx, s.ry, s.rz, o.iso,
      o.bg.r / 255, o.bg.g / 255, o.bg.b / 255, o.wall,
      o.spec, o.rim, o.diffuse, o.edge,
      geo.kindId, o.peek ? 1 : 0, o.depthShade, geo.radius || 0,
      geo.kind === 'cylinder' ? geo.height : geo.ceilMax - geo.floorMin, geo.depthSpan, o.smooth || 0, 0,
      ...s.origin, 0, ...s.origin.map((v, i) => v + [s.rx, s.ry, s.rz][i] * s.vox), 0])
    geo.planes.forEach((q, k) => uf.set([...q.n, q.d], 48 + 4 * k))
    device.queue.writeBuffer(viewBuf, 0, uf)
    const bg = [o.bg.r / 255, o.bg.g / 255, o.bg.b / 255, 1]
    const rpass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: bg }], ...passes('march') })
    rpass.setPipeline(marchPipe); rpass.setBindGroup(0, s.marchBG)
    rpass.draw(3)
    rpass.end()
  }
  return { attach, buildField, drawView, get field () { return state && { rx: state.rx, ry: state.ry, rz: state.rz, vox: state.vox } } }
}
