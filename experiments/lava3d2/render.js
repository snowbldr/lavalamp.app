// The second 3D pilot's metaballs, in the 2D lamp's own colours, in a box or a sphere.
//
// buildField (once a frame, shared by every view): each particle, at its position eased between
// the last two steps, is splatted into a 3D grid finer than the liquid's spacing with a smooth
// (1 - r²/h²)³ kernel. What is splatted is its weight and its heat colour (the 2D lamp's mapping:
// temp / (2 * gravity) along the five stops at their places, overlays.js heatColor), so where hot
// and cold lava meet the colours blend as the 2D renderer blends its discs. A 3³ tent blur makes
// the rgba16float field (density normalised to about 1 inside the lava, then the colour times
// density), and a max of it at a quarter of the resolution lets the march jump empty space.
//
// drawView (per eye): a full screen pass marches the camera ray through the container: from the
// eye itself when it is inside (no near plane, nothing clipped), from where the ray enters when it
// is outside. The lava is the iso surface, refined by bisection, its normal from a wide central
// difference so the voxels do not show; shaded with the heat colour as its base, a gentle
// wrapped diffuse from a light over the viewer's shoulder, a soft specular and a light rim, in
// linear light so a surface facing the light shows the gradient's colour exactly. The walls are
// the background colour: the far wall the ray leaves through (or, from inside, the wall ahead)
// with a slight shift at its edges and corners, toward grey on a dark background and toward black
// on a light one, and the near wall's edges as the faintest line. No fog, no glass, no tint.
// Two eyes later are two drawView calls with two cameras (and viewports) after one buildField.

import { SHAPE_WGSL } from './shapes.js'

const SPLAT_WGSL = /* wgsl */`
struct RP {
  dims: vec4u,       // rx, ry, rz, n
  origin: vec4f,     // field origin (sim units), w voxel size
  k: vec4f,          // h (voxels), norm, alpha (ease from prev to pos), 1 / (2 gravity)
  at: vec4f,         // the gradient's places: cool, warm, hot, unused
  c0: vec4f, c1: vec4f, c2: vec4f, c3: vec4f, c4: vec4f, // the five stops, 0 to 1
}
@group(0) @binding(0) var<uniform> R: RP;
@group(0) @binding(1) var<storage, read> V: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> racc: array<atomic<u32>>;
@group(0) @binding(3) var<uniform> prevAt: vec4u;
const WR = 1024.0;

// overlays.js heatColor: the stop below u and the one above, mixed by where u sits between them.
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
  let p1 = V[i];
  let p0 = V[prevAt.x + i];
  let p = mix(p0, p1, R.k.z);
  // the 2D renderer's step: round(temp * perTemp) over 2048 steps, perTemp = top / (2 neutral)
  let u = round(p.w * R.k.w * 2047.0) / 2047.0;
  let col = heatColor(u);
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
          let w = a * a * a * WR;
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
  // density near 1 inside the lava; the colour kept times density, divided out after sampling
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
  cam: vec4f,     // eye (sim units), w unused
  fwd: vec4f,     // w tan(fov / 2)
  right: vec4f,   // w aspect
  up: vec4f,
  box: vec4f,     // half width, height, half depth, kind (shapes.js)
  field: vec4f,   // origin xyz, voxel size
  dims: vec4f,    // field voxels xyz, iso
  bg: vec4f,      // background colour (0 to 1), w wall shading amount
  look: vec4f,    // specular, rim, diffuse, edge width
  shape2: vec4f,  // radius, 0, 0, physics height
}
${SHAPE_WGSL}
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

// The container's interval along the ray, and the normals where it enters and leaves.
struct Span { t0: f32, t1: f32, n0: vec3f, n1: vec3f, ok: bool }
fn container(o: vec3f, d: vec3f) -> Span {
  var s: Span;
  s.ok = false;
  if (u.box.w < 0.5) {
    let lo = vec3f(-u.box.x, 0.0, -u.box.z);
    let hi = vec3f(u.box.x, u.box.y, u.box.z);
    let inv = 1.0 / select(d, vec3f(1e-9), abs(d) < vec3f(1e-9));
    let ta = (lo - o) * inv;
    let tb = (hi - o) * inv;
    let tmin = min(ta, tb);
    let tmax = max(ta, tb);
    s.t0 = max(max(tmin.x, tmin.y), tmin.z);
    s.t1 = min(min(tmax.x, tmax.y), tmax.z);
    if (s.t1 < max(s.t0, 0.0)) { return s; }
    s.ok = true;
    // the axis that set each end
    if (s.t0 == tmin.x) { s.n0 = vec3f(-sign(d.x), 0.0, 0.0); } else if (s.t0 == tmin.y) { s.n0 = vec3f(0.0, -sign(d.y), 0.0); } else { s.n0 = vec3f(0.0, 0.0, -sign(d.z)); }
    if (s.t1 == tmax.x) { s.n1 = vec3f(sign(d.x), 0.0, 0.0); } else if (s.t1 == tmax.y) { s.n1 = vec3f(0.0, sign(d.y), 0.0); } else { s.n1 = vec3f(0.0, 0.0, sign(d.z)); }
    return s;
  }
  if (u.box.w > 1.5) { return traceShape(o, d); }
  let c = vec3f(0.0, u.box.y * 0.5, 0.0);
  let r = u.box.y * 0.5;
  let oc = o - c;
  let b = dot(oc, d);
  let cc = dot(oc, oc) - r * r;
  let disc = b * b - cc;
  if (disc < 0.0) { return s; }
  let q = sqrt(disc);
  s.t0 = -b - q;
  s.t1 = -b + q;
  if (s.t1 < 0.0) { return s; }
  s.ok = true;
  s.n0 = normalize(o + d * s.t0 - c);
  s.n1 = normalize(o + d * s.t1 - c);
  return s;
}

// The other shapes (cylinder, capsule, lamp, hourglass, dome): sphere traced on shapes.js shSd,
// in from the bounding box's near side for where the ray enters, back from its far side for where
// it last leaves (the hourglass is not convex: between the two the ray may pass outside, where
// the field is empty anyway).
fn shN(p: vec3f) -> vec3f {
  let e = 0.002 * u.box.y;
  let k = vec2f(1.0, -1.0);
  return normalize(k.xyy * shSd(p + k.xyy * e, u.box, u.shape2) + k.yyx * shSd(p + k.yyx * e, u.box, u.shape2) + k.yxy * shSd(p + k.yxy * e, u.box, u.shape2) + k.xxx * shSd(p + k.xxx * e, u.box, u.shape2));
}
fn traceShape(o: vec3f, d: vec3f) -> Span {
  var s: Span;
  s.ok = false;
  let pad = 0.01 * u.box.y;
  let lo = vec3f(-u.box.x, 0.0, -u.box.z) - pad;
  let hi = vec3f(u.box.x, u.box.y, u.box.z) + pad;
  let inv = 1.0 / select(d, vec3f(1e-9), abs(d) < vec3f(1e-9));
  let ta = (lo - o) * inv;
  let tb = (hi - o) * inv;
  let tb0 = max(max(min(ta.x, tb.x), min(ta.y, tb.y)), min(ta.z, tb.z));
  let tb1 = min(min(max(ta.x, tb.x), max(ta.y, tb.y)), max(ta.z, tb.z));
  if (tb1 < max(tb0, 0.0)) { return s; }
  let eps = 0.0015 * max(u.box.y, 2.0 * u.box.x);
  var t = max(tb0, 0.0);
  if (shSd(o + d * t, u.box, u.shape2) < 0.0 && tb0 < 0.0) {
    s.t0 = -1.0; // the eye is inside
  } else {
    var hit = false;
    var best = 1e9;
    for (var k = 0; k < 128; k++) {
      let v = shSd(o + d * t, u.box, u.shape2);
      best = min(best, v);
      if (v < eps) { hit = true; break; }
      t += v * 0.9;
      if (t > tb1) { break; }
    }
    if (!hit) { return s; }
    s.t0 = t;
    s.n0 = shN(o + d * t);
  }
  var tt = tb1;
  for (var k = 0; k < 128; k++) {
    let v = shSd(o + d * tt, u.box, u.shape2);
    if (v < eps) { break; }
    tt -= v * 0.9;
    if (tt < max(s.t0, 0.0)) { break; }
  }
  s.t1 = tt;
  s.n1 = shN(o + d * tt);
  s.ok = true;
  return s;
}

// How near a point on the box's wall is to an edge of that face, 0 far to 1 on it.
fn boxEdge(p: vec3f, n: vec3f, width: f32) -> f32 {
  let hb = vec3f(u.box.x, u.box.y * 0.5, u.box.z);
  let q = abs(p - vec3f(0.0, u.box.y * 0.5, 0.0));
  let gap = hb - q; // per axis, distance to that axis' faces
  let an = abs(n);
  // the two axes in the face's plane
  var e = 1e9;
  var e2 = 1e9;
  if (an.x < 0.5) { e = min(e, gap.x); }
  if (an.y < 0.5) { if (e > 1e8) { e = gap.y; } else { e2 = gap.y; } }
  if (an.z < 0.5) { if (e > 1e8) { e = gap.z; } else { e2 = gap.z; } }
  let a = min(e, e2);
  let b = max(e, e2);
  let edge = exp(-a / width);
  let corner = exp(-a / (2.5 * width)) * exp(-b / (2.5 * width));
  return clamp(edge + 0.6 * corner, 0.0, 1.0);
}

// The wall in the background's own colour, shifted a little (toward grey on a dark background,
// toward black on a light one) by how near an edge it is, or by the sphere's slope to the view.
fn contrast() -> vec3f {
  let lum = dot(u.bg.rgb, vec3f(0.2126, 0.7152, 0.0722));
  return select(vec3f(0.0), vec3f(0.62), lum < 0.5);
}
fn wall(p: vec3f, n: vec3f, d: vec3f, far: bool) -> f32 {
  var amount = 0.0;
  let width = u.look.w * u.box.y;
  if (u.box.w < 0.5) {
    amount = boxEdge(p, n, width);
    if (far) {
      // a faint difference between faces so the corners read as corners
      amount = amount * 0.9 + 0.12 + 0.06 * n.y - 0.04 * abs(n.x);
    } else { amount *= 0.45; }
  } else {
    // curved walls: a soft rim where the wall is seen edge on, and faint rings where a flat floor
    // or cap meets the side (or round a bowl's widest), so the shape reads as the room's edges do
    let g = 1.0 - abs(dot(n, d));
    amount = pow(g, 3.0) * select(0.5, 1.0, far) + select(0.0, 0.1 + 0.05 * -n.y, far);
    let k = shKind(u.box);
    let H = u.box.y;
    let R = u.shape2.x;
    let wr = u.look.w * min(H, 2.0 * u.box.x);
    var ring = 0.0;
    if (k == 1) { ring = 0.6 * exp(-abs(p.y - H * 0.5) / wr); }
    else if (k == 3) { ring = 0.6 * (exp(-abs(p.y - R) / wr) + exp(-abs(p.y - (H - R)) / wr)); }
    else {
      let rho = length(p.xz);
      let cap = 0.004 * H;
      let top = select(1.0, 0.0, k == 6);
      if (p.y < cap) {
        var rim = R;
        if (k == 4 || k == 5) { rim = shRevolve(0.0, u.box, u.shape2).x; }
        ring = exp(-max(rim - rho, 0.0) / wr);
      } else if (p.y > H - cap && k != 6) {
        var rim = R;
        if (k == 4 || k == 5) { rim = shRevolve(H, u.box, u.shape2).x; }
        ring = exp(-max(rim - rho, 0.0) / wr);
      } else {
        ring = exp(-p.y / wr) + top * exp(-(H - p.y) / wr);
      }
    }
    amount += clamp(ring, 0.0, 1.0) * select(0.45, 0.9, far);
  }
  return clamp(amount, 0.0, 1.0) * u.bg.w;
}

struct Hit { ok: bool, t: f32, inside: bool, wall: bool }

// March o + d t (sim units) for t in [t0, t1], from outside the lava to its surface, or, when the
// march starts inside the lava (the eye in a blob), to where the ray leaves it.
fn march(o: vec3f, d: vec3f, t0: f32, t1: f32, eyeInside: bool) -> Hit {
  let s = u.field.w;
  let iso = u.dims.w;
  let og = toGrid(o + d * t0);
  let tEnd = (t1 - t0) / s;
  let fine = 0.5;
  let block = 4.0;
  let cdim = vec3i(textureDimensions(coarseT));
  let inv = 1.0 / select(d, vec3f(1e-6), abs(d) < vec3f(1e-6));
  var h: Hit;
  h.ok = false;
  h.wall = false;
  h.inside = dens(og) >= iso;
  // The ray enters the container where lava lies against the wall: the lava is right there.
  if (h.inside && !eyeInside) { h.ok = true; h.t = t0; h.inside = false; h.wall = true; return h; }
  var t = 0.0;
  var tPrev = 0.0;
  for (var k = 0; k < 900; k++) {
    if (t > tEnd) { break; }
    let g = og + d * t;
    if (!h.inside) {
      let cv = vec3i(floor(g / block));
      if (all(cv >= vec3i(0)) && all(cv < cdim) && textureLoad(coarseT, cv, 0).x < iso) {
        let bmin = vec3f(cv) * block;
        let tx = (select(bmin, bmin + block, d > vec3f(0.0)) - g) * inv;
        tPrev = t;
        t += max(min(tx.x, min(tx.y, tx.z)), 0.0) + 0.02;
        continue;
      }
    }
    if ((dens(g) >= iso) != h.inside) {
      var a = tPrev;
      var b = t;
      for (var j = 0; j < 7; j++) {
        let m = 0.5 * (a + b);
        if ((dens(og + d * m) >= iso) != h.inside) { b = m; } else { a = m; }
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

fn toLinear(c: vec3f) -> vec3f { return pow(max(c, vec3f(0.0)), vec3f(2.2)); }
fn toDisplay(c: vec3f) -> vec3f { return pow(clamp(c, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2)); }

fn shadeLava(p: vec3f, d: vec3f, inside: bool, wallN: vec3f) -> vec3f {
  let g = toGrid(p);
  let e = 1.5;
  let grad = vec3f(
    dens(g + vec3f(e, 0.0, 0.0)) - dens(g - vec3f(e, 0.0, 0.0)),
    dens(g + vec3f(0.0, e, 0.0)) - dens(g - vec3f(0.0, e, 0.0)),
    dens(g + vec3f(0.0, 0.0, e)) - dens(g - vec3f(0.0, 0.0, e)));
  var n = -normalize(grad + vec3f(0.0, 1e-7, 0.0));
  if (inside) { n = -n; }
  // lava pressed on the wall: the wall is its surface there
  if (dot(wallN, wallN) > 0.5) { n = normalize(wallN * 2.0 + n * 0.35); }
  let v = -d;
  // the colour: sampled a little inside the surface, where the weights are whole
  let f = samp4(g - n * 0.75);
  let base = toLinear(clamp(f.yzw / max(f.x, 1e-4), vec3f(0.0), vec3f(1.0)));
  let L = normalize(-u.fwd.xyz * 0.75 + u.up.xyz * 0.55 - u.right.xyz * 0.35);
  let diff = clamp((dot(n, L) + 0.35) / 1.35, 0.0, 1.0);
  let light = mix(1.0 - u.look.z, 1.0, diff) / mix(1.0 - u.look.z, 1.0, 0.93);
  var c = base * light;
  let ao = clamp(1.0 - 0.35 * max(dens(g + n * 2.5) - 0.15, 0.0), 0.7, 1.0);
  c *= ao;
  let hv = normalize(L + v);
  c += vec3f(u.look.x) * pow(max(dot(n, hv), 0.0), 60.0) * ao;
  let rim = pow(1.0 - max(dot(n, v), 0.0), 3.0);
  c += base * u.look.y * rim;
  if (inside) { c *= 0.8; }
  return toDisplay(c);
}

@fragment fn fs(i: VO) -> @location(0) vec4f {
  let o = u.cam.xyz;
  let d = normalize(u.fwd.xyz + i.uv.x * u.fwd.w * u.right.w * u.right.xyz + i.uv.y * u.fwd.w * u.up.xyz);
  let bg = u.bg.rgb;
  var col = bg;
  let s = container(o, d);
  if (!s.ok) { return vec4f(col, 1.0); }
  let eyeInside = s.t0 < 0.0;
  let t0 = max(s.t0, 0.0);
  let far = o + d * s.t1;
  let k = contrast();
  col = mix(bg, k, wall(far, s.n1, d, true));
  if (u.cam.w > 0.5) { return vec4f(col, 1.0); } // the walls alone, under the cubes
  let h = march(o, d, t0, s.t1, eyeInside);
  if (h.ok) { col = shadeLava(o + d * h.t, d, h.inside, select(vec3f(0.0), s.n0, h.wall)); }
  if (!eyeInside) {
    let near = o + d * s.t0;
    col = mix(col, k, wall(near, s.n0, d, false));
  }
  return vec4f(col, 1.0);
}
`

// The cubes: every particle drawn as an axis aligned cube a spacing wide (Robert: "could start at
// like 5x minecraft resolution or something to show the partical lava effect, then we could just
// try to metaball the cubes and see what happenes"), instanced, 36 vertices from the vertex index,
// at the position eased between the last two steps, in its heat colour (the same heatColor as the
// splat), lit as the metaballs are (in linear light, a face square to the light shows the
// gradient's colour exactly) with the cube's edges a little darker so each one reads.
const CUBE_WGSL = /* wgsl */`
struct U { cam: vec4f, fwd: vec4f, right: vec4f, up: vec4f, box: vec4f, field: vec4f, dims: vec4f, bg: vec4f, look: vec4f, shape2: vec4f }
struct RP { dims: vec4u, origin: vec4f, k: vec4f, at: vec4f, c0: vec4f, c1: vec4f, c2: vec4f, c3: vec4f, c4: vec4f }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var<uniform> R: RP;
@group(0) @binding(2) var<storage, read> V: array<vec4f>;
@group(0) @binding(3) var<uniform> prevAt: vec4u;
struct G { origin: vec4f, dims: vec4u }
@group(0) @binding(4) var<uniform> g: G;
@group(0) @binding(5) var<storage, read> occ: array<u32>;
@group(0) @binding(6) var<storage, read> flist: array<u32>;
fn ownerKey(i: u32, w: f32) -> u32 {
  if (g.dims.w >= 2097151u) { return g.dims.w - i; }
  let tq = u32(clamp(w * R.k.w, 0.0, 1.0) * 2047.0);
  return (tq << 21u) | (2097151u - i);
}
fn occAt(c: vec3i) -> u32 {
  if (any(c < vec3i(0)) || any(c >= vec3i(g.dims.xyz))) { return 0u; }
  return occ[u32(c.x) + g.dims.x * (u32(c.y) + g.dims.y * u32(c.z))];
}

fn heatColor(u0: f32) -> vec3f {
  let t = clamp(u0, 0.0, 1.0);
  var a = array<f32, 5>(0.0, R.at.x, R.at.y, R.at.z, 1.0);
  var c = array<vec3f, 5>(R.c0.xyz, R.c1.xyz, R.c2.xyz, R.c3.xyz, R.c4.xyz);
  var k = 0;
  for (var j = 0; j < 3; j++) { if (t > a[j + 1]) { k = j + 1; } }
  let span = a[k + 1] - a[k];
  let f = select(0.0, clamp((t - a[k]) / span, 0.0, 1.0), span > 0.0);
  return mix(c[k], c[k + 1], f);
}

struct VO { @builtin(position) p: vec4f, @location(0) col: vec3f, @location(1) n: vec3f, @location(2) q: vec2f }
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VO { return cube(ii, vi / 6u, vi % 6u, false); }
@vertex fn vsList(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VO { let e = flist[4u + ii]; return cube(e >> 3u, e & 7u, vi, true); }
fn cube(ii: u32, face: u32, vc: u32, listed: bool) -> VO {
  let p = mix(V[prevAt.x + ii], V[ii], R.k.z);
  var corners = array<u32, 6>(0u, 1u, 2u, 0u, 2u, 3u);
  let corner = corners[vc];
  var qs = array<vec2f, 4>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0));
  let q = qs[corner];
  let axis = face / 2u;
  let sgn = f32(face % 2u) * 2.0 - 1.0;
  var n = vec3f(0.0); var a = vec3f(0.0); var b = vec3f(0.0);
  if (axis == 0u) { n = vec3f(sgn, 0.0, 0.0); a = vec3f(0.0, 1.0, 0.0); b = vec3f(0.0, 0.0, 1.0); }
  else if (axis == 1u) { n = vec3f(0.0, sgn, 0.0); a = vec3f(0.0, 0.0, 1.0); b = vec3f(1.0, 0.0, 0.0); }
  else { n = vec3f(0.0, 0.0, sgn); a = vec3f(1.0, 0.0, 0.0); b = vec3f(0.0, 1.0, 0.0); }
  let half = u.field.w * 0.5; // the cube's half size, set by drawView
  // Snap (dims.w): each cube on the grid of its own size, the block look; particles that share a
  // cell draw the same cube, and the first in the buffer's order keeps the depth test, so the
  // choice does not change from frame to frame (no flicker). Off, each cube sits on its particle.
  var centre = p.xyz;
  var o: VO;
  var drop = dot(n, u.cam.xyz - centre) <= 0.0; // a face turned away from the eye
  if (u.dims.w > 0.5) {
    let c = vec3i(floor((p.xyz - g.origin.xyz) / g.origin.w));
    centre = g.origin.xyz + (vec3f(c) + 0.5) * g.origin.w;
    drop = dot(n, u.cam.xyz - centre) <= 0.0;
    // drawn by its block's owner only, and not where another block covers the face
    if (!listed && (occAt(c) != ownerKey(ii, p.w) || occAt(c + vec3i(n)) != 0u)) { drop = true; }
  }
  if (drop) { o.p = vec4f(2.0, 2.0, 2.0, 1.0); return o; } // off screen: clipped
  let w = centre + half * (n + a * q.x + b * q.y);
  let rel = w - u.cam.xyz;
  let z = dot(rel, u.fwd.xyz);
  let near = u.dims.x;
  let far = u.dims.y;
  o.p = vec4f(dot(rel, u.right.xyz) / (u.fwd.w * u.right.w), dot(rel, u.up.xyz) / u.fwd.w, (z - near) * far / (far - near), z);
  // the 2D renderer's step: round(temp * perTemp) over 2048 steps
  o.col = heatColor(round(p.w * R.k.w * 2047.0) / 2047.0);
  o.n = n;
  o.q = q;
  return o;
}
@fragment fn fs(i: VO) -> @location(0) vec4f {
  let base = pow(i.col, vec3f(2.2));
  let n = i.n;
  let L = normalize(-u.fwd.xyz * 0.75 + u.up.xyz * 0.55 - u.right.xyz * 0.35);
  let diff = clamp((dot(n, L) + 0.35) / 1.35, 0.0, 1.0);
  let light = mix(1.0 - u.look.z, 1.0, diff) / mix(1.0 - u.look.z, 1.0, 0.93);
  let e = max(abs(i.q.x), abs(i.q.y));
  let edge = 1.0 - 0.22 * smoothstep(0.82, 1.0, e);
  let c = base * light * edge;
  return vec4f(pow(clamp(c, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2)), 1.0);
}
`

// The blocks' occupancy, Minecraft's trick: each frame every particle marks the block it is in
// (the grid of the cube size), the hottest owning it, ties to the lowest index (atomicMax of ownerKey,
// 0 empty; it was the lowest index, but the sim now reorders the particles every step). The cube
// pass then draws a block once, by its owner, and only the faces with no block beside them and
// facing the eye; the rest of the 36 vertices collapse off screen. At 125,000 particles in the
// room the cube pass drew every face of every particle, duplicates in a block included.
const OCCUPY_WGSL = /* wgsl */`
struct G { origin: vec4f, dims: vec4u }
struct RP { dims: vec4u, origin: vec4f, k: vec4f, at: vec4f, c0: vec4f, c1: vec4f, c2: vec4f, c3: vec4f, c4: vec4f }
@group(0) @binding(0) var<uniform> g: G;
@group(0) @binding(1) var<uniform> R: RP;
@group(0) @binding(2) var<storage, read> V: array<vec4f>;
@group(0) @binding(3) var<uniform> prevAt: vec4u;
@group(0) @binding(4) var<storage, read_write> occ: array<atomic<u32>>;
@group(0) @binding(5) var<storage, read_write> list: array<atomic<u32>>; // draw args (4), then faces
fn ownerKey(i: u32, w: f32) -> u32 {
  if (g.dims.w >= 2097151u) { return g.dims.w - i; }
  let tq = u32(clamp(w * R.k.w, 0.0, 1.0) * 2047.0);
  return (tq << 21u) | (2097151u - i);
}
fn occIdx(c: vec3i) -> u32 { return u32(c.x) + g.dims.x * (u32(c.y) + g.dims.y * u32(c.z)); }
// The faces to draw: each block's owner lists the faces of its block with no block beside them
// (particle index times 8 plus the face), and the draw's instance count is their number. The
// vertex pass had run 36 vertices for every particle, 44 million at 1.2 million particles, nearly
// all thrown away.
@compute @workgroup_size(64) fn faces(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i == 0u) { atomicStore(&list[0], 6u); }
  if (i >= g.dims.w) { return; }
  let q4 = mix(V[prevAt.x + i], V[i], R.k.z);
  let p = q4.xyz;
  let c = vec3i(floor((p - g.origin.xyz) / g.origin.w));
  if (any(c < vec3i(0)) || any(c >= vec3i(g.dims.xyz))) { return; }
  if (atomicLoad(&occ[occIdx(c)]) != ownerKey(i, q4.w)) { return; }
  for (var f = 0u; f < 6u; f++) {
    let axis = f / 2u;
    let sgn = i32(f % 2u) * 2 - 1;
    var nb = c;
    nb[axis] += sgn;
    if (all(nb >= vec3i(0)) && all(nb < vec3i(g.dims.xyz)) && atomicLoad(&occ[occIdx(nb)]) != 0u) { continue; }
    let k = atomicAdd(&list[1], 1u);
    atomicStore(&list[4u + k], i * 8u + f);
  }
}
@compute @workgroup_size(64) fn occupy(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= g.dims.w) { return; }
  let q4 = mix(V[prevAt.x + i], V[i], R.k.z);
  let p = q4.xyz;
  let c = vec3i(floor((p - g.origin.xyz) / g.origin.w));
  if (any(c < vec3i(0)) || any(c >= vec3i(g.dims.xyz))) { return; }
  atomicMax(&occ[u32(c.x) + g.dims.x * (u32(c.y) + g.dims.y * u32(c.z))], ownerKey(i, q4.w));
}
`

const WG = 64
// The sum of (1 - r²/h²)³ over a unit lattice is near its integral, 4π h³ 16/315.
const kernelVolume = h => 4 * Math.PI * h ** 3 * 16 / 315

export const RENDER_PHASES = ['splat', 'field', 'march']

export function createRenderer (device, format) {
  const mod = (code, label) => device.createShaderModule({ code, label })
  const splatModule = mod(SPLAT_WGSL, 'lava3d2 splat')
  const resolveModule = mod(RESOLVE_WGSL, 'lava3d2 resolve')
  const coarseModule = mod(COARSE_WGSL, 'lava3d2 coarse')
  const marchModule = mod(MARCH_WGSL, 'lava3d2 march')
  for (const m of [splatModule, resolveModule, coarseModule, marchModule]) m.getCompilationInfo().then(info => { for (const x of info.messages) if (x.type === 'error') console.error(`render ${m.label} ${x.lineNum}:${x.linePos} ${x.message}`) })
  const splatPipe = device.createComputePipeline({ layout: 'auto', compute: { module: splatModule, entryPoint: 'splat' } })
  const resolvePipe = device.createComputePipeline({ layout: 'auto', compute: { module: resolveModule, entryPoint: 'resolve' } })
  const coarsePipe = device.createComputePipeline({ layout: 'auto', compute: { module: coarseModule, entryPoint: 'coarsen' } })
  const marchPipe = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: marchModule, entryPoint: 'vs' },
    fragment: { module: marchModule, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' }
  })
  const cubeModule = mod(CUBE_WGSL, 'lava3d2 cubes')
  cubeModule.getCompilationInfo().then(info => { for (const x of info.messages) if (x.type === 'error') console.error(`render cubes ${x.lineNum}:${x.linePos} ${x.message}`) })
  const occupyModule = mod(OCCUPY_WGSL, 'lava3d2 occupy')
  occupyModule.getCompilationInfo().then(info => { for (const x of info.messages) if (x.type === 'error') console.error(`render occupy ${x.lineNum}:${x.linePos} ${x.message}`) })
  // explicit layouts: the occupy pass leaves the face list unused, the faces pass uses it
  const occLayout = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
    { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
    { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
    { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
    { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } }] })
  const occPL = device.createPipelineLayout({ bindGroupLayouts: [occLayout] })
  const occupyPipe = device.createComputePipeline({ layout: occPL, compute: { module: occupyModule, entryPoint: 'occupy' } })
  const facesPipe = device.createComputePipeline({ layout: occPL, compute: { module: occupyModule, entryPoint: 'faces' } })
  const cubeLayout = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
    { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
    { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
    { binding: 4, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
    { binding: 5, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    { binding: 6, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } }] })
  const cubePL = device.createPipelineLayout({ bindGroupLayouts: [cubeLayout] })
  const cubeListPipe = device.createRenderPipeline({
    layout: cubePL,
    vertex: { module: cubeModule, entryPoint: 'vsList' },
    fragment: { module: cubeModule, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' }
  })
  const cubePipe = device.createRenderPipeline({
    layout: cubePL,
    vertex: { module: cubeModule, entryPoint: 'vs' },
    fragment: { module: cubeModule, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list', cullMode: 'none' },
    depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' }
  })
  const gridBuf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const cubeBufs = [0, 1].map(() => device.createBuffer({ size: 160, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }))
  let depth = null
  const depthView = (w, h) => {
    if (!depth || depth.width !== w || depth.height !== h) {
      if (depth) depth.destroy()
      depth = device.createTexture({ size: [w, h], format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT })
    }
    return depth.createView()
  }
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge' })
  const rpBuf = device.createBuffer({ size: 144, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const prevBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  // One uniform buffer per eye, so two drawView calls in one encoder do not share a camera.
  const viewBufs = [0, 1].map(() => device.createBuffer({ size: 160, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }))
  let state = null

  // The field over the container's bounding box, voxel = spacing / detail.
  function attach (sim, spacing, detail) {
    if (state) for (const r of state.owned) r.destroy()
    const vox = spacing / detail
    const pad = 2 * spacing
    const origin = [-sim.width / 2 - pad, -pad, -sim.depth / 2 - pad]
    const rx = Math.ceil((sim.width + 2 * pad) / vox)
    const ry = Math.ceil((sim.height + 2 * pad) / vox)
    const rz = Math.ceil((sim.depth + 2 * pad) / vox)
    const V = rx * ry * rz
    const racc = device.createBuffer({ size: 4 * V * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC })
    const fieldTex = device.createTexture({ dimension: '3d', size: [rx, ry, rz], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC })
    const cx = Math.ceil(rx / 4); const cy = Math.ceil(ry / 4); const cz = Math.ceil(rz / 4)
    const coarseTex = device.createTexture({ dimension: '3d', size: [cx, cy, cz], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING })
    const splatBG = device.createBindGroup({ layout: splatPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: rpBuf } }, { binding: 1, resource: { buffer: sim.posBuf } }, { binding: 2, resource: { buffer: racc } }, { binding: 3, resource: { buffer: prevBuf } }] })
    const resolveBG = device.createBindGroup({ layout: resolvePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: rpBuf } }, { binding: 1, resource: { buffer: racc } }, { binding: 2, resource: fieldTex.createView() }] })
    const coarseBG = device.createBindGroup({ layout: coarsePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: fieldTex.createView() }, { binding: 1, resource: coarseTex.createView() }] })
    const marchBGs = viewBufs.map(buffer => device.createBindGroup({ layout: marchPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer } }, { binding: 1, resource: fieldTex.createView() }, { binding: 2, resource: coarseTex.createView() }, { binding: 3, resource: sampler }] }))
    // the block grid: the container's box and a block round it, blocks of the cube size
    const block = spacing
    const gOrigin = [-sim.width / 2 - block, -block, -sim.depth / 2 - block]
    const gDims = [Math.ceil(sim.width / block) + 2, Math.ceil(sim.height / block) + 2, Math.ceil(sim.depth / block) + 2]
    const occ = device.createBuffer({ size: gDims[0] * gDims[1] * gDims[2] * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
    const gb = new ArrayBuffer(32)
    new Float32Array(gb, 0, 4).set([...gOrigin, block])
    new Uint32Array(gb, 16, 4).set([...gDims, sim.n])
    device.queue.writeBuffer(gridBuf, 0, gb)
    // the face list: 4 words of draw arguments, then up to 6 faces a particle
    const list = device.createBuffer({ size: (4 + 6 * sim.n) * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC })
    const occupyBG = device.createBindGroup({ layout: occLayout, entries: [{ binding: 0, resource: { buffer: gridBuf } }, { binding: 1, resource: { buffer: rpBuf } }, { binding: 2, resource: { buffer: sim.posBuf } }, { binding: 3, resource: { buffer: prevBuf } }, { binding: 4, resource: { buffer: occ } }, { binding: 5, resource: { buffer: list } }] })
    const cubeBGs = cubeBufs.map(buffer => device.createBindGroup({ layout: cubeLayout, entries: [{ binding: 0, resource: { buffer } }, { binding: 1, resource: { buffer: rpBuf } }, { binding: 2, resource: { buffer: sim.posBuf } }, { binding: 3, resource: { buffer: prevBuf } }, { binding: 4, resource: { buffer: gridBuf } }, { binding: 5, resource: { buffer: occ } }, { binding: 6, resource: { buffer: list } }] }))
    state = { sim, spacing, vox, origin, rx, ry, rz, cx, cy, cz, racc, fieldTex, splatBG, resolveBG, coarseBG, marchBGs, cubeBGs, occ, occupyBG, list, owned: [racc, fieldTex, coarseTex, occ, list] }
    device.queue.writeBuffer(prevBuf, 0, new Uint32Array([sim.prevOffset / 16, 0, 0, 0]))
  }

  // o: blob (kernel radius over the spacing), alpha (0 to 1 between the last two steps),
  // gravity (the neutral heat), theme { heatCold.. heatPeak as {r, g, b}, heatCoolAt.. }
  // The look shared by the splat and the cubes: kernel, ease, neutral heat, gradient.
  function setLook (o) {
    const s = state
    s.listed = false
    const h = Math.max(1.2, o.blob * s.spacing / s.vox)
    // density 1 at rest: particles per voxel times the kernel's volume
    const norm = (s.vox / s.spacing) ** 3 * kernelVolume(h)
    const rp = new ArrayBuffer(144)
    new Uint32Array(rp, 0, 4).set([s.rx, s.ry, s.rz, s.sim.n])
    const f = new Float32Array(rp, 16)
    const th = o.theme
    const c = k => [th[k].r / 255, th[k].g / 255, th[k].b / 255, 0]
    f.set([...s.origin, s.vox, h, norm, o.alpha, 1 / (2 * o.gravity), th.heatCoolAt ?? 0.25, th.heatWarmAt ?? 0.5, th.heatHotAt ?? 0.75, 0,
      ...c('heatCold'), ...c('heatCool'), ...c('heatWarm'), ...c('heatHot'), ...c('heatPeak')])
    device.queue.writeBuffer(rpBuf, 0, rp)
  }
  function buildCubes (encoder, o, passes = () => ({})) {
    const s = state
    setLook(o)
    encoder.clearBuffer(s.occ)
    const pass = encoder.beginComputePass(passes('splat'))
    pass.setPipeline(occupyPipe); pass.setBindGroup(0, s.occupyBG)
    pass.dispatchWorkgroups(Math.ceil(s.sim.n / WG))
    pass.end()
    encoder.clearBuffer(s.list, 0, 16)
    const fp = encoder.beginComputePass()
    fp.setPipeline(facesPipe); fp.setBindGroup(0, s.occupyBG)
    fp.dispatchWorkgroups(Math.ceil(s.sim.n / WG))
    fp.end()
    s.listed = true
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

  // camera { pos, fwd, right, up, tanHalf, aspect }; o: mode ('metaballs' or 'cubes'), iso, bg
  // {r, g, b}, wall, spec, rim, diffuse, edge, cube (its size over the spacing); size [w, h] of
  // the target; viewport [x, y, w, h] in pixels or null for the whole target; eye 0 or 1. With
  // cubes, call setLook first (buildField does it for the metaballs).
  function drawView (encoder, view, camera, o, { size, viewport = null, eye = 0, load = 'clear', passes = () => ({}) } = {}) {
    const s = state
    const sim = s.sim
    const c = camera
    const uf = new Float32Array(40)
    const cubes = o.mode === 'cubes'
    uf.set([...c.pos, cubes ? 1 : 0, ...c.fwd, c.tanHalf, ...c.right, c.aspect, ...c.up, 0,
      sim.width / 2, sim.height, sim.depth / 2, sim.kind,
      ...s.origin, s.vox,
      s.rx, s.ry, s.rz, o.iso,
      o.bg.r / 255, o.bg.g / 255, o.bg.b / 255, o.wall,
      o.spec, o.rim, o.diffuse, o.edge,
      sim.radius, 0, 0, sim.refHeight])
    device.queue.writeBuffer(viewBufs[eye], 0, uf)
    const bg = [o.bg.r / 255, o.bg.g / 255, o.bg.b / 255, 1]
    const rpass = encoder.beginRenderPass({
      colorAttachments: [{ view, loadOp: load, storeOp: 'store', clearValue: bg }],
      depthStencilAttachment: { view: depthView(size[0], size[1]), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
      ...passes('march')
    })
    if (viewport) rpass.setViewport(...viewport, 0, 1)
    rpass.setPipeline(marchPipe); rpass.setBindGroup(0, s.marchBGs[eye])
    rpass.draw(3)
    if (cubes) {
      const cf = new Float32Array(40)
      cf.set(uf)
      cf[23] = o.snap ? s.spacing : s.spacing * (o.cube ?? 1) // field.w: the cube size (on the grid, the block)
      cf[24] = 0.2; cf[25] = 1e6 // dims.x, dims.y: near and far
      cf[27] = o.snap ? 1 : 0 // dims.w: on the grid
      device.queue.writeBuffer(cubeBufs[eye], 0, cf)
      if (o.snap && s.listed && o.list !== false) { rpass.setPipeline(cubeListPipe); rpass.setBindGroup(0, s.cubeBGs[eye]); rpass.drawIndirect(s.list, 0) } else { rpass.setPipeline(cubePipe); rpass.setBindGroup(0, s.cubeBGs[eye]); rpass.draw(36, sim.n) }
    }
    rpass.end()
  }

  // The field as drawn, its density channel, for counting pieces of lava (main.js pieces).
  async function readField () {
    const s = state
    const bytesPerRow = Math.ceil(s.rx * 8 / 256) * 256
    const buf = device.createBuffer({ size: bytesPerRow * s.ry * s.rz, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const enc = device.createCommandEncoder()
    enc.copyTextureToBuffer({ texture: s.fieldTex }, { buffer: buf, bytesPerRow, rowsPerImage: s.ry }, [s.rx, s.ry, s.rz])
    device.queue.submit([enc.finish()])
    await buf.mapAsync(GPUMapMode.READ)
    const raw = new Uint16Array(buf.getMappedRange().slice(0))
    buf.unmap(); buf.destroy()
    const out = new Float32Array(s.rx * s.ry * s.rz)
    const stride = bytesPerRow / 2
    for (let z = 0; z < s.rz; z++) for (let y = 0; y < s.ry; y++) {
      const row = (z * s.ry + y) * stride
      const o = (z * s.ry + y) * s.rx
      for (let x = 0; x < s.rx; x++) out[o + x] = half(raw[row + x * 4])
    }
    return { density: out, rx: s.rx, ry: s.ry, rz: s.rz, vox: s.vox }
  }

  return { attach, setLook, buildCubes, buildField, drawView, readField, get field () { return state && { rx: state.rx, ry: state.ry, rz: state.rz, vox: state.vox } } }
}

function half (h) {
  const s = h & 0x8000 ? -1 : 1
  const e = (h >> 10) & 0x1f
  const m = h & 0x3ff
  if (e === 0) return s * m * 2 ** -24
  if (e === 31) return m ? NaN : s * Infinity
  return s * (1 + m / 1024) * 2 ** (e - 15)
}
