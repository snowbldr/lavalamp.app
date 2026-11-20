// The honeycombs: the floor one tiling of hexagonal cells, each a well (a hexagonal prism going down
// from the floor) holding its own lava, and the ceiling the same tiling going up.
//
// Robert: "new pot idea. hexagonal pots. the whole flor is hexagons that can light in clusters or
// individually. that's how we make it look like consistent globs with a realistic build", "same with
// bottls. no more pots and bottles. geating honeycomb and cooling honeycomb", and "i think we should
// keep it like a honeycomb with actual cells that hold lava, so that the reserve effect is
// maintained. I think that's critical for effect".
//
// So a cell is a pot whose form is a hexagon: everything a pot does is done the same way, per cell
// (sim.js). Carried over from the pots as they are: a particle past the floor's line is kept in the
// cell it entered by (HOME, its index in the same numbering, the ceiling's first), one that comes down
// on a wall goes back up as far as it went past (2D's backFromLine); a lit cell's lava takes its heat
// in full and the lava over it a Gaussian; the reserve cools at RESERVE_COOLING; heat between two cells
// goes through the wall at GLASS_CONDUCTION; a chilled ceiling cell cools its lava; the cells fill full
// at the start, the ceiling's empty; Pot bulk and the band in FLIP N RELAX read the cells as they read
// the pots. What changed: the inside test and the nearest point are a hexagon's (three slabs, where a
// pot walks its outline's 120 segments), the cell under a point found by rounding (no loop over the
// pots), the floor's and the ceiling's glass layers left out (every point of them is over a mouth
// or on a wall a spacing wide), the side walls clip the cells at the container's edge, and a cell's
// lava feels its walls as glass (sim.js cellGlass; the pots' lava never did, and in cells a hand
// wide it packed half again too tight and drew the pool down). In FLIP N RELAX the pool over a cell
// that is not lit, and the cell's own lava, may be bulk (sim.js reachBulk, litNear).
//
// The lattice: cells' centres Size spacings apart (Size is across the flats), pointy topped in x and z,
// axial coordinates (q, r), the centre of (q, r) at x0 + Size (q + r / 2), z0 + Size r sqrt(3) / 2 (x0,
// z0 the floor's middle). Wall: the walls' thickness in spacings, so a cell's inside is the hexagon of
// apothem (Size - Wall) / 2. Depth: how far each cell goes down (up for the ceiling's), in spacings.
// Edge cells: a cell cut by the container's side wall is kept when at least EDGE_SHARE of its inside
// lies within the floor's outline (sampled), and its lava is clipped by the side wall as the pool's
// is; past the last kept cell the floor is flat, a wall top a few spacings wide at most.

import { SPACING } from './geometry.js'

export const HEX_DEFAULTS = { size: 10, depth: 8, wall: 1, reach: 1 }
export const EDGE_SHARE = 0.3
const SQ3 = Math.sqrt(3)

// the centre of cell (q, r)
export function hexCentre (h, q, r) { return [h.x0 + h.f * (q + r / 2), h.z0 + h.f * r * SQ3 / 2] }
// the cell whose centre is nearest (x, z), by cube rounding
export function hexRound (h, x, z) {
  const r = (z - h.z0) / (h.f * SQ3 / 2)
  const q = (x - h.x0) / h.f - r / 2
  const s = -q - r
  let rq = Math.round(q); let rr = Math.round(r); const rs = Math.round(s)
  const dq = Math.abs(rq - q); const dr = Math.abs(rr - r); const ds = Math.abs(rs - s)
  if (dq > dr && dq > ds) rq = -rr - rs; else if (dr > ds) rr = -rq - rs
  return [rq, rr]
}
// how far (dx, dz) is from the centre in apothems' units: the largest of its three flats' distances
export const hexReach = (dx, dz) => Math.max(Math.abs(dx), Math.abs(0.5 * dx + SQ3 / 2 * dz), Math.abs(-0.5 * dx + SQ3 / 2 * dz))
export const HEX_STEPS = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]]
export const hexDistance = (a, b) => (Math.abs(a.q - b.q) + Math.abs(a.r - b.r) + Math.abs(a.q + a.r - b.q - b.r)) / 2

// The two honeycombs for a container (geometry.js). o: { size, depth, wall } in spacings.
export function layoutHoney (geo, o = {}) {
  const s = SPACING
  const f = Math.max(2, o.size ?? HEX_DEFAULTS.size) * s
  const wall = Math.max(0, Math.min(0.8 * f / s, o.wall ?? HEX_DEFAULTS.wall)) * s
  const depth = Math.max(1, o.depth ?? HEX_DEFAULTS.depth) * s
  const a = (f - wall) / 2 // the inside's apothem
  const cyl = geo.kind === 'cylinder'
  const x0 = 0
  const z0 = cyl ? 0 : (geo.box.lo[2] + geo.box.hi[2]) / 2
  const h = { f, a, wall, depth, x0, z0, spacing: s }
  // inside the container's side walls at (x, y, z), less a margin
  const sides = (x, y, z, m) => {
    if (cyl) return Math.hypot(x, z) <= (geo.radiusAt ? geo.radiusAt(y) : geo.radius) - m
    for (const k of [0, 1, 4, 5]) { const pl = geo.planes[k]; if (pl.n[0] * x + pl.n[1] * y + pl.n[2] * z > pl.d - m) return false }
    return true
  }
  // the lattice's (q, r) range over the box
  const lo = geo.box.lo; const hi = geo.box.hi
  const corners = [[lo[0], lo[2]], [hi[0], lo[2]], [lo[0], hi[2]], [hi[0], hi[2]]].map(([x, z]) => hexRound(h, x, z))
  const q0 = Math.min(...corners.map(c => c[0])) - 2; const q1 = Math.max(...corners.map(c => c[0])) + 2
  const r0 = Math.min(...corners.map(c => c[1])) - 2; const r1 = Math.max(...corners.map(c => c[1])) + 2
  h.q0 = q0; h.r0 = r0; h.W = q1 - q0 + 1; h.H = r1 - r0 + 1
  // the inside sampled 9 by 9 over its box (those in the hexagon), the share within the outline
  const N = 9
  const shareOf = (cx, cz, y) => {
    let n = 0; let inn = 0
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const dx = (2 * (i + 0.5) / N - 1) * a; const dz = (2 * (j + 0.5) / N - 1) * a * 2 / SQ3
      if (hexReach(dx, dz) > a) continue
      n++
      if (sides(cx + dx, y, cz + dz, 0.3 * s)) inn++
    }
    return n ? inn / n : 0
  }
  const cells = []
  const slots = [new Int32Array(h.W * h.H).fill(-1), new Int32Array(h.W * h.H).fill(-1)] // ceiling, floor
  for (const row of [0, 1]) {
    for (let r = r0; r <= r1; r++) {
      for (let q = q0; q <= q1; q++) {
        const [cx, cz] = hexCentre(h, q, r)
        if (cx < lo[0] - f || cx > hi[0] + f || cz < lo[2] - f || cz > hi[2] + f) continue
        const y = row ? geo.floorAt(cz) : geo.ceilAt(cz)
        const share = shareOf(cx, cz, y)
        if (share < EDGE_SHARE) continue
        const id = cells.length
        cells.push({ id, row, q, r, x: cx, z: cz, share })
        slots[row][(q - q0) + h.W * (r - r0)] = id
      }
    }
  }
  const at = (row, q, r) => { const i = q - q0; const j = r - r0; return i < 0 || j < 0 || i >= h.W || j >= h.H ? -1 : slots[row][i + h.W * j] }
  // neighbours, and the rim (a cell with a neighbour missing)
  for (const c of cells) {
    c.nb = HEX_STEPS.map(([dq, dr]) => at(c.row, c.q + dq, c.r + dr)).filter(k => k >= 0)
    c.rim = c.nb.length < 6 || c.share < 0.999
  }
  const nCeil = cells.filter(c => !c.row).length
  // the ceiling's first (the shader's rows), then the floor's: they are already in that order
  const floor = cells.filter(c => c.row)
  const ceiling = cells.filter(c => !c.row)
  // the floor's middle and each cell's place about it, for the patterns (patterns.js)
  for (const list of [floor, ceiling]) {
    if (!list.length) continue
    const mx = list.reduce((t, c) => t + c.x, 0) / list.length
    const mz = list.reduce((t, c) => t + c.z, 0) / list.length
    const ex = Math.max(...list.map(c => Math.abs(c.x - mx))) || 1
    const ez = Math.max(...list.map(c => Math.abs(c.z - mz))) || 1
    let centre = list[0]
    for (const c of list) if (Math.hypot(c.x - mx, c.z - mz) < Math.hypot(centre.x - mx, centre.z - mz)) centre = c
    for (const c of list) {
      c.u = (c.x - mx) / ex; c.v = (c.z - mz) / ez // the floor's own extent, -1 to 1 either way
      c.angle = Math.atan2(c.v, c.u)
      c.ring = hexDistance(c, centre)
    }
    list.middle = { x: mx, z: mz, ex, ez, centre: centre.id }
  }
  // the heaters (each floor cell) and the chillers (each ceiling cell): the pots' element, its core the
  // cell's own (a pot's lit core is its bulb, here the cell's whole mouth), the heat over it reaching
  // Heat reach of a cell up (sim.js sets it live from the knob)
  const element = c => ({ pot: c.id, cell: c, x: c.x, z: c.z, radius: HEX_DEFAULTS.reach * f, coreMin: f / 2, coreMax: f / 2, half: f / 2, halfZ: f / 2, halfT: f / 2, areaRatio: 1, weight: 1, heat: 0, start: 0, life: 0, next: 0, fresh: true, glow: 0 })
  const elements = floor.map(element)
  const chillers = ceiling.map(element)
  // the grid's extent: the container's, and the cells' depth past the floor and the ceiling
  const bounds = { lo: [lo[0], geo.floorMin - depth - s, lo[2]], hi: [hi[0], geo.ceilMax + depth + s, hi[2]] }
  // what a cell holds, at the rest spacing: its inside's share in the outline times its prism
  const inner = 2 * SQ3 * a * a
  for (const c of cells) c.capacity = c.share * inner * depth / s ** 3
  return { kind: 'honeycomb', honey: h, cells, floor, ceiling, at, pots: [], nCeil, nFloor: cells.length - nCeil, elements, chillers, bounds, grid: null, dropped: 0, sides }
}

// Is p inside cell c (its hexagon, between its line and its depth, inside the side walls)?
export function inCell (L, c, p, geo, margin = 0) {
  const h = L.honey
  if (hexReach(p[0] - c.x, p[2] - c.z) > h.a - margin) return false
  const line = c.row ? geo.floorAt(p[2]) : geo.ceilAt(p[2])
  const past = c.row ? line - p[1] : p[1] - line
  if (past < margin || past > h.depth - margin) return false
  return L.sides(p[0], p[1], p[2], margin)
}

// The table the shader reads (BOT, in place of the pots'): the ceiling's slots then the floor's
// (W by H each, the cell's index or -1), then each cell's q and r.
export function hexTable (L) {
  const h = L.honey
  const n = h.W * h.H
  const t = new Float32Array(2 * n + 2 * L.cells.length)
  t.fill(-1, 0, 2 * n)
  for (const c of L.cells) {
    t[(c.row ? n : 0) + (c.q - h.q0) + h.W * (c.r - h.r0)] = c.id
    t[2 * n + 2 * c.id] = c.q; t[2 * n + 2 * c.id + 1] = c.r
  }
  return t
}

// The shader's side: P.hexF (centre spacing), hexA (the inside's apothem), hexDepth, hexOX and hexOZ (the
// lattice's origin), hexQ0, hexR0, hexW, hexH (the slots' range). Needs BOT, floorAt and ceilAt.
export const HEX_WGSL = /* wgsl */`
const SQ3 = 1.7320508;
fn hexRound(x: f32, z: f32) -> vec2i {
  let r = (z - P.hexOZ) / (P.hexF * SQ3 * 0.5);
  let q = (x - P.hexOX) / P.hexF - r * 0.5;
  let s = -q - r;
  var rq = round(q); var rr = round(r); let rs = round(s);
  let dq = abs(rq - q); let dr = abs(rr - r); let ds = abs(rs - s);
  if (dq > dr && dq > ds) { rq = -rr - rs; } else if (dr > ds) { rr = -rq - rs; }
  return vec2i(i32(rq), i32(rr));
}
fn hexCentre(c: vec2i) -> vec2f { return vec2f(P.hexOX + P.hexF * (f32(c.x) + 0.5 * f32(c.y)), P.hexOZ + P.hexF * SQ3 * 0.5 * f32(c.y)); }
fn hexReach(d: vec2f) -> f32 { return max(abs(d.x), max(abs(0.5 * d.x + SQ3 * 0.5 * d.y), abs(-0.5 * d.x + SQ3 * 0.5 * d.y))); }
// the cell at lattice place c in a row (the floor's or the ceiling's), or -1
fn hexId(c: vec2i, isFloor: bool) -> i32 {
  let i = c.x - i32(P.hexQ0);
  let j = c.y - i32(P.hexR0);
  let W = i32(P.hexW);
  let H = i32(P.hexH);
  if (i < 0 || j < 0 || i >= W || j >= H) { return -1; }
  return i32(BOT[u32(i + W * j) + select(0u, u32(W * H), isFloor)]);
}
fn hexQR(id: u32) -> vec2i { let b = 2u * u32(P.hexW * P.hexH) + 2u * id; return vec2i(i32(BOT[b]), i32(BOT[b + 1u])); }
// the nearest point of the hexagon of apothem a to d (from its centre): the three slabs, twice, then
// drawn in toward the centre if still out (a corner)
fn hexClamp(d0: vec2f, a: f32) -> vec2f {
  var d = d0;
  var n = array<vec2f, 3>(vec2f(1.0, 0.0), vec2f(0.5, SQ3 * 0.5), vec2f(-0.5, SQ3 * 0.5));
  for (var it = 0; it < 2; it++) {
    for (var k = 0; k < 3; k++) {
      let s = dot(d, n[k]);
      if (abs(s) > a) { d -= n[k] * (s - sign(s) * a); }
    }
  }
  let r = hexReach(d);
  if (r > a) { d *= a / r; }
  return d;
}
// Is p in a cell of its row (the floor's below the floor's line, the ceiling's above its line), and which
fn hexCellAt(p: vec3f, isFloor: bool) -> i32 {
  let c = hexRound(p.x, p.z);
  let id = hexId(c, isFloor);
  if (id < 0) { return -1; }
  if (hexReach(p.xz - hexCentre(c)) > P.hexA) { return -1; }
  let past = select(p.y - ceilAt(p.z), floorAt(p.z) - p.y, isFloor);
  if (past > P.hexDepth) { return -1; }
  return id;
}
`
