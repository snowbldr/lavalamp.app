// The tank's pots and bottles: the 2D lamp's own forms (src/sim/simulation.js bottlesFor, laid out by
// createSimulation and read back through bottles() and floorBottles()), each made solid in 3D.
//
// Robert: "we build the pots and bottles as usually, but we extrude their 2d forms to make actual 3d
// bottles and pots. They're over lapped already, but that's because we were thiking about them with
// depth. This is exactly why, because now the pots and bottle actually cannot overlap if they are at
// the same depth." Then: "we should also make the depth of the pots and bottles and positioning normal
// random. they should be independent of any other factors so they get lots of weird combos. like a
// really small but pretty deep one, and a really big but very thin one. They need to also have a
// slight preferences for the middle so not too much action happens at the edges, but also lava should
// generally fill the whole screen."
//
// So the 2D lamp only gives the forms (a mouth, a neck with its fillets, a bulb of one of the five
// shapes: round, star, cloud, ooze, splat, its outline as 120 points): each is taken about its own
// mouth, and then four numbers are drawn for it on their own, from normal distributions, seeded:
//   size       a scale on the 2D form, about 1 (the forms already vary as the 2D lamp draws them)
//   thickness  its extent in depth (z), about half the tank's depth (extrude only)
//   x, z       where its mouth sits, centred on the middle, a third of the half span as the spread
// none tied to another, and redrawn whenever the pot would overlap one already placed in its row. A
// pot that cannot be placed in 400 draws is left out.
//
// Extrude (the default): the 2D form times a slab of its thickness in z. Round: the form's right half
// revolved about the vertical through its mouth, a round bottle whose depth is its width, so the
// thickness draw does not apply.
//
// In the pot's own frame the 2D lamp's coordinates are kept, the mouth at the origin: x2 across
// (for Round the distance from the axis), y2 down from the floor's line (the floor's pots) or up from
// the ceiling's as negative (the ceiling's), exactly as the 2D lamp has them with y down, so the 2D
// rules (sim.js, ported from gpuSimulation.js containIn) apply unchanged.

import { createSimulation } from '../../src/sim/simulation.js'
import { seedRandom } from '../../src/sim/random.js'

export const OUTLINE = 120
export const POT_FLOATS = 16 + OUTLINE * 3
export const MAX_POTS = 48
const FLOOR_BULB = 0.7 // simulation.js: the floor's bulbs are 0.7 of the ceiling's for a cup of the same width
const ELEMENT_RADIUS = [0.08, 0.2] // simulation.js
const SPOT_SPREAD = 0.2
const ELEMENT_CORE = 0.1
const CUP_SMALLEST = 0.14 // simulation.js CUP_WIDTH_RANGE[0]

// The draws, all normal, clamped (see layoutPots).
export const POT_DRAWS = {
  size: [1, 0.45, 0.35, 2.2], // mean, deviation, least, most: a scale on the 2D form
  thick: [0.5, 0.3, 0.08, 1], // of the tank's depth (of the cylinder's radius), least also 3 spacings
  place: 1 / 3 // the deviation of x and z, of the half span
}

// mulberry32, the 2D lamp's generator (random.js), an instance of its own
export function rng (seed) {
  let s = seed >>> 0
  const r = () => {
    s = (s + 0x6D2B79F5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  r.normal = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r())
  r.range = (a, b) => a + (b - a) * r()
  return r
}

// The 2D lamp's forms for a lamp w2 by h2 (sim units), about their mouths.
function formsOf (w2, h2, seed) {
  seedRandom(seed)
  const lamp = createSimulation({ width: w2, height: h2, params: { worldOnly: true, particleCount: 0, interactionRadius: 25, cupDepth: 1, heatSpots: 15, gravity: 600, maxTemp: 6000, stiffness: 7, stiffnessNear: 1101, restDensity: 400, particleSize: 4 } })
  lamp.step(1 / 60)
  const local = (b, row) => {
    const radii = new Float32Array(OUTLINE)
    const outline = new Float32Array(OUTLINE * 2)
    for (let k = 0; k < OUTLINE; k++) {
      const th = k / OUTLINE * Math.PI * 2
      const rr = b.radiusAt(th)
      radii[k] = rr
      outline[2 * k] = Math.cos(th) * rr
      outline[2 * k + 1] = b.cy - b.lineY + Math.sin(th) * rr
    }
    return { row, kind: b.kind, dir: b.dir, w: b.w, rm: b.rm, rs: b.rs, yf: b.yf - b.lineY, neckEnd: b.neckEnd - b.lineY, cy: b.cy - b.lineY, R: b.R, reach: b.reach, radii, outline }
  }
  return { ceiling: lamp.bottles().map(b => local(b, 0)), floor: lamp.floorBottles().map(b => local(b, 1)), shorter: Math.min(w2, h2) }
}

function scaled (f, s) {
  return { ...f, w: f.w * s, rm: f.rm * s, rs: f.rs * s, yf: f.yf * s, neckEnd: f.neckEnd * s, cy: f.cy * s, R: f.R * s, reach: f.reach * s, radii: f.radii.map(v => v * s), outline: f.outline.map(v => v * s), scale: s }
}

// simulation.js neckHalf, with the line at 0
export function neckHalf (b, py) {
  const t = Math.abs(py)
  const mouth = t < b.rm ? b.rm - Math.sqrt(Math.max(0, b.rm * b.rm - (b.rm - t) * (b.rm - t))) : 0
  const u = (py - b.yf) * b.dir
  const shoulder = u > 0 ? b.rs - Math.sqrt(Math.max(0, b.rs * b.rs - Math.min(u, b.rs) * Math.min(u, b.rs))) : 0
  return b.w + mouth + shoulder
}
function radiusAt (b, th) {
  let a = th / (Math.PI * 2); a -= Math.floor(a)
  const f = a * OUTLINE
  const k = Math.floor(f)
  return b.radii[k] + (b.radii[(k + 1) % OUTLINE] - b.radii[k]) * (f - k)
}
// simulation.js insideBottle, in the pot's frame
export function inside2 (b, x2, y2) {
  if ((y2 - b.neckEnd) * b.dir <= 0 && y2 * b.dir >= 0 && Math.abs(x2) <= neckHalf(b, y2)) return true
  const dy = y2 - b.cy
  const d2 = x2 * x2 + dy * dy
  if (d2 > b.reach * b.reach) return false
  const rr = radiusAt(b, Math.atan2(dy, x2))
  return d2 <= rr * rr
}
// A world point in the pot's frame; geo.floorAt and ceilAt are the lines at depth z.
export function potLocal (b, p, geo, round) {
  const y2 = b.row ? geo.floorAt(p[2]) - p[1] : geo.ceilAt(p[2]) - p[1]
  const x2 = round ? Math.hypot(p[0] - b.x, p[2] - b.z) : p[0] - b.x
  return [x2, y2]
}
export function inPot (b, p, geo, round) {
  if (!round && Math.abs(p[2] - b.z) > b.halfT) return false
  const [x2, y2] = potLocal(b, p, geo, round)
  return inside2(b, x2, y2)
}
// how far the form reaches past its line (down for the floor's, up for the ceiling's)
const depthOf = b => b.dir > 0 ? Math.max(b.cy + b.reach, b.neckEnd) : Math.max(-(b.cy - b.reach), -b.neckEnd)

// Lay the pots out. geo: { kind 'tank' or 'cylinder', w2, h2 (the 2D lamp the forms come from),
// halfX (mouths within |x| of it), depth (the tank's z span 0 to depth), radius (the cylinder's,
// centred on x = z = 0), spacing, floorAt, ceilAt }.
export function layoutPots (geo, { seed = 1, round = false } = {}) {
  const forms = formsOf(geo.w2, geo.h2, seed)
  const r = rng(seed ^ 0x5bd1e995)
  const clampN = ([mean, dev, lo, hi]) => Math.max(lo, Math.min(hi, mean + dev * r.normal()))
  const cyl = geo.kind === 'cylinder'
  const tSpan = cyl ? geo.radius : geo.depth // what the thickness is drawn against
  const placed = []
  let dropped = 0
  let redraws = 0
  for (const rowForms of [forms.ceiling, forms.floor]) {
    const row = []
    for (const form of rowForms) {
      let ok = null
      for (let tries = 0; tries < 400 && !ok; tries++) {
        const b = scaled(form, clampN(POT_DRAWS.size))
        const mouth = b.w + b.rm
        // thickness: of the tank's depth, at least three spacings, never wider than the mouth's
        // slot can be in the container
        const tLo = Math.max(3 * geo.spacing, POT_DRAWS.thick[2] * tSpan)
        let T = Math.max(tLo, Math.min(tSpan * POT_DRAWS.thick[3], tSpan * (POT_DRAWS.thick[0] + POT_DRAWS.thick[1] * r.normal())))
        if (!cyl) T = Math.min(T, geo.depth)
        if (round) T = 2 * b.reach
        b.halfT = T / 2
        // place: x about the middle, z about the middle of the depth
        if (cyl) {
          const lim = geo.radius - mouth - geo.spacing
          if (lim <= 0) continue
          b.x = Math.max(-lim, Math.min(lim, POT_DRAWS.place * geo.radius * r.normal()))
          b.z = Math.max(-lim, Math.min(lim, POT_DRAWS.place * geo.radius * r.normal()))
          // the mouth's slot (extrude: mouth wide, T deep) inside the disc
          const cornerX = Math.abs(b.x) + mouth
          const cornerZ = round ? 0 : Math.abs(b.z) + b.halfT
          if (round ? Math.hypot(b.x, b.z) + mouth > geo.radius : Math.hypot(cornerX, cornerZ) > geo.radius) { redraws++; continue }
        } else {
          const lim = geo.halfX - mouth
          if (lim <= 0) continue
          b.x = Math.max(-lim, Math.min(lim, POT_DRAWS.place * geo.halfX * r.normal()))
          const zHalf = round ? Math.min(mouth, geo.depth / 2) : b.halfT
          b.z = Math.max(zHalf, Math.min(geo.depth - zHalf, geo.depth / 2 + POT_DRAWS.place * (geo.depth / 2) * r.normal()))
        }
        // no overlap with the pots already in this row: boxes (extrude), discs (round), a spacing apart
        const gap = geo.spacing
        const hit = row.some(o => round
          ? Math.hypot(o.x - b.x, o.z - b.z) < o.reach + b.reach + gap
          : Math.abs(o.x - b.x) < o.reach + b.reach + gap && Math.abs(o.z - b.z) < o.halfT + b.halfT + gap)
        if (hit) { redraws++; continue }
        ok = b
      }
      if (ok) row.push(ok); else dropped++
    }
    placed.push(...row)
  }
  const pots = placed.slice(0, MAX_POTS)
  const nCeil = pots.filter(b => !b.row).length
  // simulation.js layoutElements with ELEMENTS_ARE_CUPS: each floor pot is a heating element; the
  // numbers its clock and its core are drawn from (the cup's width is the bulb's over FLOOR_BULB).
  const shorter = forms.shorter
  const span = cyl ? 2 * geo.radius : 2 * geo.halfX
  const elements = []
  pots.forEach((b, k) => {
    if (!b.row) return
    const a = b.R / FLOOR_BULB // the cup's half width
    const fr = Math.max(0.03, 2 * b.R / shorter)
    const from = cyl ? Math.hypot(b.x, b.z) : Math.abs(b.x)
    const d = from / span / SPOT_SPREAD
    const weight = (0.25 + 0.75 * Math.exp(-d * d / 2)) * ELEMENT_RADIUS[0] / Math.max(ELEMENT_RADIUS[0], fr)
    const coreMin = Math.min(a, ELEMENT_CORE * shorter)
    elements.push({ pot: k, x: b.x, z: b.z, radius: fr * shorter, coreMin, coreMax: a, half: coreMin, halfZ: round ? coreMin : b.halfT, halfT: b.halfT, areaRatio: (2 * a) ** 2 / (CUP_SMALLEST * shorter) ** 2, weight, heat: 0, start: 0, life: 0, next: 0, fresh: true, glow: 0 })
  })
  // extents, for the grid and the field
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (const b of pots) {
    const zr = round ? b.reach : b.halfT
    const yLine = b.row ? geo.floorMin : geo.ceilMax
    const reachY = depthOf(b)
    const y0 = b.row ? yLine - reachY : yLine
    const y1 = b.row ? yLine : yLine + reachY
    const ext = [[b.x - b.reach, b.x + b.reach], [y0, y1], [b.z - zr, b.z + zr]]
    for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], ext[i][0]); hi[i] = Math.max(hi[i], ext[i][1]) }
  }
  return { pots, nCeil, nFloor: pots.length - nCeil, elements, dropped, redraws, shorter, bounds: pots.length ? { lo, hi } : null }
}

// The table the shader reads, POT_FLOATS a pot: x, z, dir, w, rm, rs, yf, neckEnd, cy, R, reach,
// halfT, row, then the bulb's radius at 120 angles and its outline.
export function potTable (pots) {
  const t = new Float32Array(MAX_POTS * POT_FLOATS)
  pots.forEach((b, n) => {
    const o = n * POT_FLOATS
    t.set([b.x, b.z, b.dir, b.w, b.rm, b.rs, b.yf, b.neckEnd, b.cy, b.R, b.reach, b.halfT, b.row, 0, 0, 0], o)
    t.set(b.radii, o + 16)
    t.set(b.outline, o + 16 + OUTLINE)
  })
  return t
}

// The shader's side, the 2D lamp's rules (gpuSimulation.js bRadius, neckHalf, insideBottle and the
// nearest point part of containIn) in the pot's frame. Needs P.round, BOT, floorAt and ceilAt.
export const POT_WGSL = /* wgsl */`
const OUTLINE = ${OUTLINE}u;
const POTF = ${POT_FLOATS}u;
const RADII = 16u;
const POLY = ${16 + OUTLINE}u;
const TAU = 6.2831853;
fn bf(b: u32, k: u32) -> f32 { return BOT[b * POTF + k]; }
fn bRadius(b: u32, theta: f32) -> f32 {
  var a = theta / TAU; a -= floor(a);
  let f = a * f32(OUTLINE);
  let k = min(u32(f), OUTLINE - 1u);
  let t = f - f32(k);
  return mix(bf(b, RADII + k), bf(b, RADII + (k + 1u) % OUTLINE), t);
}
fn neckHalf(b: u32, py: f32) -> f32 {
  let dir = bf(b, 2u); let w = bf(b, 3u); let rm = bf(b, 4u); let rs = bf(b, 5u); let yf = bf(b, 6u);
  let t = abs(py);
  var mouth = 0.0;
  if (t < rm) { mouth = rm - sqrt(max(0.0, rm * rm - (rm - t) * (rm - t))); }
  let u = (py - yf) * dir;
  var shoulder = 0.0;
  if (u > 0.0) { let m = min(u, rs); shoulder = rs - sqrt(max(0.0, rs * rs - m * m)); }
  return w + mouth + shoulder;
}
fn inside2(b: u32, p: vec2f) -> bool {
  let dir = bf(b, 2u); let neckEnd = bf(b, 7u); let cy = bf(b, 8u); let reach = bf(b, 10u);
  if ((p.y - neckEnd) * dir <= 0.0 && p.y * dir >= 0.0 && abs(p.x) <= neckHalf(b, p.y)) { return true; }
  let dy = p.y - cy;
  let d2 = p.x * p.x + dy * dy;
  if (d2 > reach * reach) { return false; }
  let rr = bRadius(b, atan2(dy, p.x));
  return d2 <= rr * rr;
}
fn potLocal(b: u32, p: vec3f) -> vec2f {
  let y2 = select(ceilAt(p.z) - p.y, floorAt(p.z) - p.y, bf(b, 12u) > 0.5);
  if (P.round > 0.5) { return vec2f(length(vec2f(p.x - bf(b, 0u), p.z - bf(b, 1u))), y2); }
  return vec2f(p.x - bf(b, 0u), y2);
}
fn potInZ(b: u32, p: vec3f) -> bool { return P.round > 0.5 || abs(p.z - bf(b, 1u)) <= bf(b, 11u); }
fn inPot(b: u32, p: vec3f) -> bool { return potInZ(b, p) && inside2(b, potLocal(b, p)); }
fn mouthHit(b: u32, p: vec3f) -> bool { return potInZ(b, p) && abs(potLocal(b, p).x) <= neckHalf(b, 0.0); }
// back from the pot's frame: q2 the frame point, p the world point it came from (its side, for Round)
fn potWorld(b: u32, q2: vec2f, p: vec3f) -> vec3f {
  var x = p.x;
  var z = p.z;
  if (P.round > 0.5) {
    var d = vec2f(p.x - bf(b, 0u), p.z - bf(b, 1u));
    let l = length(d);
    d = select(vec2f(1.0, 0.0), d / l, l > 1e-4);
    x = bf(b, 0u) + d.x * q2.x;
    z = bf(b, 1u) + d.y * q2.x;
  } else {
    x = bf(b, 0u) + q2.x;
    z = clamp(p.z, bf(b, 1u) - bf(b, 11u), bf(b, 1u) + bf(b, 11u));
  }
  let y = select(ceilAt(z) - q2.y, floorAt(z) - q2.y, bf(b, 12u) > 0.5);
  return vec3f(x, y, z);
}
// gpuSimulation.js containIn, its nearest point: the line, the neck's wall or a fillet, the outline.
fn nearest2(b: u32, p: vec2f) -> vec2f {
  let dir = bf(b, 2u); let w = bf(b, 3u); let rm = bf(b, 4u); let rs = bf(b, 5u); let yf = bf(b, 6u); let neckEnd = bf(b, 7u);
  let dx = p.x;
  var bestD = abs(p.y);
  var best = vec2f(p.x, 0.0);
  if ((p.y - neckEnd) * dir <= 0.0) {
    let side = select(-1.0, 1.0, dx >= 0.0);
    let fromLine = abs(p.y);
    let pastShoulder = (p.y - yf) * dir;
    var n = vec2f(side * w, p.y);
    var valid = true;
    var rc = 0.0;
    if (fromLine < rm) { rc = rm; } else if (pastShoulder > 0.0) { rc = rs; }
    if (rc > 0.0 && abs(dx) <= w + rc) {
      let cc = vec2f(side * (w + rc), select(yf, dir * rm, fromLine < rm));
      let e = p - cc;
      let el = max(length(e), 1e-6);
      n = cc + e / el * rc;
      if (abs(n.x) > w + rc + 0.01 || n.y * dir < -0.01 || (n.y - neckEnd) * dir > 0.01) { valid = false; }
    } else if (rc > 0.0 && abs(dx) > w + rc) {
      valid = false;
    }
    if (valid) { let d = distance(n, p); if (d < bestD) { bestD = d; best = n; } }
  }
  for (var k2 = 0u; k2 < OUTLINE; k2++) {
    let a = vec2f(bf(b, POLY + k2 * 2u), bf(b, POLY + k2 * 2u + 1u));
    let k3 = (k2 + 1u) % OUTLINE;
    let c = vec2f(bf(b, POLY + k3 * 2u), bf(b, POLY + k3 * 2u + 1u));
    let e = c - a;
    let len2 = max(dot(e, e), 1e-6);
    let t = clamp(dot(p - a, e) / len2, 0.0, 1.0);
    let q = a + e * t;
    let d = distance(q, p);
    if (d < bestD) { bestD = d; best = q; }
  }
  return best;
}
`
