// The containers, one recipe for all of them. Robert, of the room seen from outside: "I do really
// like the way room looks in orbit mode though . This is how the box and sphere should look I
// think. We could probably do some more shapes." So every shape is the room's recipe: a shallow
// pool on its floor, separate heaters under it, clear liquid above, walls drawn as faint edges on
// the background colour; and every shape reads the same knobs: Size (the container's widest span
// across, in metres), Pool (metres of lava over that span: the lava's volume is Pool times the
// widest cross section, so a bowl fills deeper than a flat floor with the same lava), Heaters,
// Heater size and Spacing.
//
// Kinds, as the shaders read them (shape a.w): 0 box (the room and the box), 1 sphere, 2 cylinder,
// 3 capsule, 4 lamp, 5 hourglass, 6 dome. A torus was left out: its floor is a ring with a hole
// and its ceiling curves down over the heaters, so a rising blob meets the ceiling at once and
// slides round the tube instead of rising and falling.
//
// Each shape is a solid on the y axis, y from 0 (its lowest point) to height. a = (half width,
// height, half depth, kind), b = (radius, 0, 0, the physics height: see main.js refHeight).

// The lamp: the classic bottle, narrow at the base (0.55 of the widest), widest a third up,
// tapering to 0.4 at the top: two near straight cones joined by a rounded shoulder (both slopes
// zero at the widest), flat base and cap. The hourglass: ends at the full radius, the waist at
// 0.4 of it, a cosine between (walls upright at the ends, so the pool lies as in a cylinder).
export const LAMP = { base: 0.55, peakAt: 1 / 3, top: 0.4, round: 0.15 }
export const WAIST = 0.4

export const SHAPES = [
  // id, name, kind, height over width, heater ground (fraction of the radius heaters may sit in)
  { id: 'room', name: 'Room', kind: 0, tall: 0.5, round: false },
  { id: 'box', name: 'Box', kind: 0, tall: 1, round: false },
  { id: 'sphere', name: 'Sphere', kind: 1, tall: 1, round: true, ground: 0.6 },
  { id: 'cylinder', name: 'Cylinder', kind: 2, tall: 1, round: true, ground: 1 },
  { id: 'lamp', name: 'Lamp', kind: 4, tall: 2.2, round: true, ground: LAMP.base },
  { id: 'capsule', name: 'Capsule', kind: 3, tall: 1.75, round: true, ground: 0.6 },
  { id: 'hourglass', name: 'Hourglass', kind: 5, tall: 1.6, round: true, ground: 1 },
  { id: 'dome', name: 'Dome', kind: 6, tall: 0.5, round: true, ground: 1 }
]
export const shapeById = id => SHAPES.find(s => s.id === id) || SHAPES[0]

// The container for a shape at width w (sim units).
export function containerOf (id, w) {
  const s = shapeById(id)
  return { kind: s.kind, width: w, height: w * s.tall, depth: w, radius: w / 2 }
}
// The widest cross section's area, for the pool's volume.
export function crossSection (id, w) {
  return shapeById(id).round ? Math.PI * w * w / 4 : w * w
}

export function profile (kind, u0) {
  const u = Math.max(0, Math.min(1, u0))
  if (kind === 4) {
    const e = LAMP.round
    const den = Math.sqrt(1 + e * e) - e
    if (u < LAMP.peakAt) { const v = u / LAMP.peakAt; return 1 - (1 - LAMP.base) * (Math.sqrt((1 - v) ** 2 + e * e) - e) / den }
    const s = (u - LAMP.peakAt) / (1 - LAMP.peakAt)
    return 1 - (1 - LAMP.top) * (Math.sqrt(s * s + e * e) - e) / den
  }
  return WAIST + (1 - WAIST) * 0.5 * (1 - Math.cos(Math.PI * (2 * u - 1)))
}

// Signed distance (negative inside), the same as the WGSL shSd below.
export function sd (c, x, y, z) {
  const H = c.height
  const R = c.radius
  const rho = Math.hypot(x, z)
  const slab = Math.max(-y, y - H)
  switch (c.kind) {
    case 0: {
      const q = [Math.abs(x) - c.width / 2, Math.abs(y - H / 2) - H / 2, Math.abs(z) - c.depth / 2]
      return Math.hypot(...q.map(v => Math.max(v, 0))) + Math.min(Math.max(...q), 0)
    }
    case 1: return Math.hypot(x, y - H / 2, z) - H / 2
    case 2: return Math.max(rho - R, slab)
    case 3: { const cy = Math.max(R, Math.min(H - R, y)); return Math.hypot(x, y - cy, z) - R }
    case 4: case 5: {
      const u = y / H
      const h = 0.002
      const rr = R * profile(c.kind, u)
      const dr = R * (profile(c.kind, u + h) - profile(c.kind, u - h)) / (2 * h * H)
      return Math.max((rho - rr) / Math.sqrt(1 + dr * dr), slab)
    }
    default: return Math.max(Math.hypot(x, y, z) - R, -y)
  }
}
export function floorY (c, x, z) {
  const rho2 = x * x + z * z
  if (c.kind === 1) { const r = c.height / 2; return r - Math.sqrt(Math.max(0, r * r - rho2)) }
  if (c.kind === 3) { const r = c.radius; return r - Math.sqrt(Math.max(0, r * r - rho2)) }
  return 0
}

// The WGSL shared by the sim and the renderer: a = (hx, H, hz, kind), b = (R, 0, 0, refH).
export const SHAPE_WGSL = /* wgsl */`
fn shKind(a: vec4f) -> i32 { return i32(a.w + 0.5); }
fn shProfile(kind: i32, u0: f32) -> f32 {
  let u = clamp(u0, 0.0, 1.0);
  if (kind == 4) {
    let e = ${LAMP.round};
    let den = sqrt(1.0 + e * e) - e;
    if (u < ${LAMP.peakAt}) { let v = u / ${LAMP.peakAt}; return 1.0 - ${1 - LAMP.base} * (sqrt((1.0 - v) * (1.0 - v) + e * e) - e) / den; }
    let s = (u - ${LAMP.peakAt}) / ${1 - LAMP.peakAt};
    return 1.0 - ${1 - LAMP.top} * (sqrt(s * s + e * e) - e) / den;
  }
  return ${WAIST} + ${1 - WAIST} * 0.5 * (1.0 - cos(3.14159265 * (2.0 * u - 1.0)));
}
// the profile's radius at height y and its slope dr/dy
fn shRevolve(y: f32, a: vec4f, b: vec4f) -> vec2f {
  let k = shKind(a);
  let u = y / a.y;
  let h = 0.002;
  let rr = b.x * shProfile(k, u);
  let dr = b.x * (shProfile(k, u + h) - shProfile(k, u - h)) / (2.0 * h * a.y);
  return vec2f(rr, dr);
}
fn shSd(p: vec3f, a: vec4f, b: vec4f) -> f32 {
  let k = shKind(a);
  let H = a.y;
  let R = b.x;
  let rho = length(p.xz);
  let slab = max(-p.y, p.y - H);
  if (k == 0) {
    let q = abs(p - vec3f(0.0, H * 0.5, 0.0)) - vec3f(a.x, H * 0.5, a.z);
    return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
  }
  if (k == 1) { return length(p - vec3f(0.0, H * 0.5, 0.0)) - H * 0.5; }
  if (k == 2) { return max(rho - R, slab); }
  if (k == 3) { let c = vec3f(0.0, clamp(p.y, R, H - R), 0.0); return length(p - c) - R; }
  if (k == 4 || k == 5) { let rv = shRevolve(p.y, a, b); return max((rho - rv.x) / sqrt(1.0 + rv.y * rv.y), slab); }
  return max(length(p) - R, -p.y);
}
// Into the container, the nearest way (as the box clamps); kinds 2 to 6.
fn shContain(pIn: vec3f, a: vec4f, b: vec4f) -> vec3f {
  var p = pIn;
  let k = shKind(a);
  let H = a.y;
  let R = b.x;
  if (k == 3) {
    let c = vec3f(0.0, clamp(p.y, R, H - R), 0.0);
    let d = p - c;
    let l = length(d);
    if (l > R) { p = c + d * (R / l); }
    return p;
  }
  if (k == 6) {
    p.y = max(p.y, 0.0);
    let l = length(p);
    if (l > R) { p *= R / l; }
    return p;
  }
  var y = clamp(p.y, 0.0, H);
  let rho0 = length(p.xz);
  var rho = rho0;
  if (k == 2) { rho = min(rho, R); }
  else {
    // the profile: out along its normal in (rho, y), twice, then held under it
    for (var it = 0; it < 2; it++) {
      let rv = shRevolve(y, a, b);
      if (rho <= rv.x) { break; }
      let s = sqrt(1.0 + rv.y * rv.y);
      let d = (rho - rv.x) / s;
      rho -= d / s;
      y = clamp(y + d * rv.y / s, 0.0, H);
    }
    rho = min(rho, shRevolve(y, a, b).x);
  }
  if (rho0 > 1e-6) { p = vec3f(p.x * rho / rho0, y, p.z * rho / rho0); } else { p.y = y; }
  return p;
}
// The side wall nearest p: outward normal (xyz) and the gap to it (w); kinds 1 to 6.
fn shWall(p: vec3f, a: vec4f, b: vec4f) -> vec4f {
  let k = shKind(a);
  let H = a.y;
  let R = b.x;
  let rho = max(length(p.xz), 1e-4);
  let radial = vec3f(p.x / rho, 0.0, p.z / rho);
  if (k == 1) { let d = p - vec3f(0.0, H * 0.5, 0.0); let l = max(length(d), 1e-4); return vec4f(d / l, H * 0.5 - l); }
  if (k == 2) { return vec4f(radial, R - rho); }
  if (k == 3) { let d = p - vec3f(0.0, clamp(p.y, R, H - R), 0.0); let l = max(length(d), 1e-4); return vec4f(d / l, R - l); }
  if (k == 4 || k == 5) {
    let rv = shRevolve(p.y, a, b);
    let s = sqrt(1.0 + rv.y * rv.y);
    return vec4f(vec3f(radial.x, -rv.y, radial.z) / s, (rv.x - rho) / s);
  }
  let l = max(length(p), 1e-4);
  return vec4f(p / l, R - l);
}
// Height of the floor under (x, z): flat, or the bowl of the sphere and the capsule.
fn shFloorY(x: f32, z: f32, a: vec4f, b: vec4f) -> f32 {
  let k = shKind(a);
  let rho2 = x * x + z * z;
  if (k == 1) { let r = a.y * 0.5; return r - sqrt(max(0.0, r * r - rho2)); }
  if (k == 3) { let r = b.x; return r - sqrt(max(0.0, r * r - rho2)); }
  return 0.0;
}
`
