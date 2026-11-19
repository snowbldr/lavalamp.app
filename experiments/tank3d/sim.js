// The tank's simulation: pilot two's port of the 2D lamp's GPU liquid (experiments/lava3d2/sim.js,
// itself src/sim/gpuSimulation.js pass for pass, with the same tuned constants), put in the tank or
// the cylinder (geometry.js) with the 2D lamp's world: pots and bottles under the floor and over the
// ceiling (pots.js), each floor pot a heating element on its own clock, the floor's contact heat,
// the hidden lava cooling slower, heat through glass between pots.
//
// What is new against pilot two:
//   - The glass as particles (Robert: "The glass should be a single layer of particles (like we did
//     for the edges and such)"). gpuSimulation.js wallLattice, made a single layer: a staggered
//     lattice one rest spacing apart, half a spacing behind each wall, computed on the fly (nothing
//     stored, never drawn). Lava within a radius of a wall counts its points in its density and is
//     pushed off them by its own near pressure (Glass, wallNear) and pulled by its own pressure
//     (wallPull, 0: a glass the wax does not wet); they push back with the share, as a neighbour
//     would. The sum of g squared over a single layer at the wall is pi R^2 / (6 s^2) = 3.1 at
//     R / s = 2.45, about the half of the lava's 5.6 to 6.0 that the wall cuts away, so one layer is
//     enough to make a particle at the glass as supported as one in the middle. The floor's and the
//     ceiling's layers have a hole at each pot's mouth. The clamp stays behind them, as a backstop.
//     The cylinder's side is the same lattice wrapped round, rows a spacing apart.
//   - The pots (pots.js): gpuSimulation.js containIn in each pot's frame. A particle past the floor
//     (or the ceiling) is kept in the pot it entered by (HOME, carried through the reorder), a stray
//     put back on the nearest point of its own pot, one under no mouth sent back up as far as it
//     went past (a particle size at most), as 2D's backFromLine. Lava in a pot takes no fingers.
//   - The heaters are the floor pots (simulation.js ELEMENTS_ARE_CUPS): each pot's lava takes its
//     element's heat in full, the lava above it a Gaussian over the core (across x and z) and up the
//     element's reach; the floor glows under a lit pot. The clocks are simulation.js's: lightings
//     at elementRate per heatSpots seconds shared by weight, the first the heaviest at once and 1.5
//     times hotter, a core between narrow and the whole cup drawn at each lighting (wider burns
//     shorter), bigger pots burning longer by their area.
//   - Lava under the floor's line cools at heat.js RESERVE_COOLING (0.3); heat between two pots goes
//     through glass (GLASS_CONDUCTION 0.3).
// Not carried: the eddies and drifters (the 2D lamp's Turbulence), the music, the lids.

import { POT_WGSL, potTable, MAX_POTS, POT_FLOATS, inPot } from './pots.js'
import { SPACING } from './geometry.js'

const WG = 64
const MAX_ELEMENTS = 32
const MAX_TOUCHES = 4

const SHADER = /* wgsl */`
struct Params {
  n: u32, cols: u32, rows: u32, layers: u32,
  origin: vec4f,
  radius: f32, dt: f32, stiffness: f32, near: f32,
  rest: f32, maxTemp: f32, gravity: f32, size: f32,
  conduction: f32, wobble: f32, kick: f32, cap: f32,
  viscosity: f32, reach: f32, share: f32, jacobi: f32,
  damp: f32, liftCap: f32, cooling: f32, refH: f32,
  frame: u32, elements: u32, touches: u32, cells: u32,
  progress: f32, floorHeat: f32, floorGlow: f32, heat: f32,
  kickBelow: f32, fingerOverride: f32, capacity: u32, nCeil: u32,
  nFloor: u32, round: f32, kind: f32, cylR: f32,
  wallNear: f32, wallPull: f32, spacing: f32, span: f32,
  reserveCool: f32, glass: f32, pad0: f32, pad1: f32,
}
struct Geo { n: array<vec4f, 6>, t1: array<vec4f, 6>, t2: array<vec4f, 6>, lines: vec4f }
struct Element { x: f32, z: f32, radius: f32, half: f32, heat: f32, glow: f32, halfZ: f32, pot: f32 }
struct Touch { o: vec4f, d: vec4f, v: vec4f, mode: u32, strength: f32, heat: f32, pad: f32 }
struct World { el: array<Element, ${MAX_ELEMENTS}>, t: array<Touch, ${MAX_TOUCHES}> }

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<uniform> W: World;
@group(0) @binding(2) var<storage, read_write> V: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> F: array<f32>;
@group(0) @binding(4) var<storage, read_write> U: array<u32>;
@group(0) @binding(5) var<storage, read_write> A: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read> BOT: array<f32>;
@group(0) @binding(7) var<uniform> G: Geo;

fn floorAt(z: f32) -> f32 { return G.lines.x + G.lines.y * z; }
fn ceilAt(z: f32) -> f32 { return G.lines.z + G.lines.w * z; }
${POT_WGSL}

fn POS(i: u32) -> u32 { return i; }
fn POSOUT(i: u32) -> u32 { return P.capacity + i; }
fn VEL(i: u32) -> u32 { return 2u * P.capacity + i; }
fn VELOUT(i: u32) -> u32 { return 3u * P.capacity + i; }
fn PX(i: u32) -> u32 { return 4u * P.capacity + i; }
fn DELTA(i: u32) -> u32 { return 5u * P.capacity + i; }
fn PREV(i: u32) -> u32 { return 6u * P.capacity + i; }
fn TEMP(i: u32) -> u32 { return i; }
fn TEMPOUT(i: u32) -> u32 { return P.capacity + i; }
fn PRESS(i: u32) -> u32 { return 2u * P.capacity + i; }
fn NEAR(i: u32) -> u32 { return 3u * P.capacity + i; }
fn DENS(i: u32) -> u32 { return 4u * P.capacity + i; }
fn HOME(i: u32) -> u32 { return 5u * P.capacity + i; } // the pot a particle is in, -1 in the tank
fn CELLOF(i: u32) -> u32 { return i; }
fn SORTED(i: u32) -> u32 { return P.capacity + i; }
fn CELLSTART(c: u32) -> u32 { return 2u * P.capacity + c; }
fn MEAN() -> u32 { return P.cells; }

fn hash(a: u32, b: u32, c: u32) -> f32 {
  var h = a * 747796405u + b * 2891336453u + c * 374761393u + 277803737u;
  h = (h ^ (h >> 17u)) * 0xed5ad4bbu;
  h = (h ^ (h >> 11u)) * 0xac4c1b51u;
  h = (h ^ (h >> 15u)) * 0x31848babu;
  h = h ^ (h >> 14u);
  return f32(h & 0x00ffffffu) / 16777216.0;
}
fn skewedNormal(i: u32, salt: u32, lo: f32, hi: f32, skew: f32) -> f32 {
  let u = max(hash(i, P.frame, salt), 1e-7);
  let v = hash(i, P.frame, salt + 1u);
  var num = sqrt(-2.0 * log(u)) * cos(6.2831853 * v);
  num = clamp(num / 10.0 + 0.5, 0.0, 1.0);
  num = pow(num, skew);
  return trunc(num * (hi - lo) + lo);
}
fn cellOf3(p: vec3f) -> vec3i {
  let c = (p - P.origin.xyz) / P.origin.w;
  return clamp(vec3i(floor(c)), vec3i(0), vec3i(i32(P.cols) - 1, i32(P.rows) - 1, i32(P.layers) - 1));
}
fn cellIndex(c: vec3i) -> u32 { return u32(c.x) + P.cols * (u32(c.y) + P.rows * u32(c.z)); }

// A row of pots (the ceiling's: first 0, the floor's: first nCeil): keep a particle past the row's
// line inside the pot it entered by (gpuSimulation.js containIn).
fn containRow(i: u32, pIn: vec3f, first: u32, count: u32, isFloor: bool) -> vec3f {
  var p = pIn;
  var k = i32(F[HOME(i)]);
  if (k < i32(first) || k >= i32(first + count)) {
    k = -1;
    for (var j = first; j < first + count; j++) { if (inPot(j, p)) { k = i32(j); break; } }
    if (k < 0) { for (var j = first; j < first + count; j++) { if (mouthHit(j, p)) { k = i32(j); break; } } }
    if (k < 0) {
      F[HOME(i)] = -1.0;
      if (isFloor) { let fl = floorAt(p.z); p.y = fl + min(fl - p.y, P.size); }
      else { let ce = ceilAt(p.z); p.y = ce - min(p.y - ce, P.size); }
      return p;
    }
    F[HOME(i)] = f32(k);
  }
  let b = u32(k);
  var q = p;
  if (!potInZ(b, q)) { q = potWorld(b, potLocal(b, q), q); }
  let l = potLocal(b, q);
  if (inside2(b, l)) { return q; }
  return potWorld(b, nearest2(b, l), q);
}
// The side walls: the tank's four planes (left, right, front, back) or the cylinder's side.
fn containSides(pIn: vec3f) -> vec3f {
  var p = pIn;
  if (P.kind > 0.5) {
    let rho = length(p.xz);
    if (rho > P.cylR) { p = vec3f(p.x * P.cylR / rho, p.y, p.z * P.cylR / rho); }
    return p;
  }
  for (var k = 0u; k < 6u; k++) {
    if (k == 2u || k == 3u) { continue; }
    let n = G.n[k].xyz;
    let s = dot(n, p) - G.n[k].w;
    if (s > 0.0) { p -= n * s; }
  }
  return p;
}
fn contain(i: u32, pIn: vec3f) -> vec3f {
  var p = pIn;
  if (p.y < floorAt(p.z)) {
    if (P.nFloor > 0u) { p = containRow(i, p, P.nCeil, P.nFloor, true); }
    else { F[HOME(i)] = -1.0; let fl = floorAt(p.z); p.y = fl + min(fl - p.y, P.size); }
  } else if (p.y > ceilAt(p.z)) {
    if (P.nCeil > 0u) { p = containRow(i, p, 0u, P.nCeil, false); }
    else { F[HOME(i)] = -1.0; let ce = ceilAt(p.z); p.y = ce - min(p.y - ce, P.size); }
  } else { F[HOME(i)] = -1.0; }
  if (F[HOME(i)] < 0.0) { p = containSides(p); }
  return p;
}
// The side wall's gap and outward normal (the kick's wall rule).
fn wallGap(p: vec3f) -> vec4f {
  if (P.kind > 0.5) {
    let rho = max(length(p.xz), 1e-4);
    return vec4f(p.x / rho, 0.0, p.z / rho, P.cylR - rho);
  }
  var best = vec4f(0.0, 0.0, 0.0, 1e9);
  for (var k = 0u; k < 6u; k++) {
    if (k == 2u || k == 3u) { continue; }
    let gap = G.n[k].w - dot(G.n[k].xyz, p);
    if (gap < best.w) { best = vec4f(G.n[k].xyz, gap); }
  }
  return best;
}

// The glass, a single layer of particles behind every wall (see the header).
struct GS { d: f32, dn: f32, s: vec3f }
fn glassPoint(acc: ptr<function, GS>, p: vec3f, g: vec3f, pi: f32, ni: f32, dt2: f32) {
  let dv = g - p;
  let r = length(dv);
  if (r >= P.radius || r == 0.0) { return; }
  let gg = 1.0 - r / P.radius;
  (*acc).d += gg * gg;
  (*acc).dn += gg * gg * gg;
  let pair = (pi * gg * P.wallPull + ni * gg * gg * P.wallNear) * dt2;
  (*acc).s += dv / r * pair;
}
fn inMouth(g: vec3f, isFloor: bool) -> bool {
  let first = select(0u, P.nCeil, isFloor);
  let count = select(P.nCeil, P.nFloor, isFloor);
  for (var j = first; j < first + count; j++) { if (mouthHit(j, g)) { return true; } }
  return false;
}
fn glass(p: vec3f, pi: f32, ni: f32) -> GS {
  var acc: GS;
  acc.d = 0.0; acc.dn = 0.0; acc.s = vec3f(0.0);
  if (P.wallNear <= 0.0 && P.wallPull <= 0.0) { return acc; }
  let s = P.spacing;
  let R = P.radius;
  let dt2 = P.dt * P.dt;
  for (var k = 0u; k < 6u; k++) {
    let n = G.n[k].xyz;
    if (dot(n, n) < 0.5) { continue; }
    let dist = G.n[k].w - dot(n, p);
    let dx = dist + 0.5 * s;
    if (dx >= R || dx <= 0.0) { continue; }
    let foot = p + n * dx;
    let t1 = G.t1[k].xyz;
    let t2 = G.t2[k].xyz;
    let a0 = dot(foot, t1);
    let b0 = dot(foot, t2);
    let base = foot - t1 * a0 - t2 * b0;
    let span = sqrt(R * R - dx * dx);
    let j0 = i32(floor((b0 - span) / s));
    let j1 = i32(ceil((b0 + span) / s));
    let holes = k == 2u || k == 3u;
    for (var j = j0; j <= j1; j++) {
      let off = select(0.0, 0.5 * s, (j & 1) != 0);
      let i0 = i32(floor((a0 - span - off) / s));
      let i1 = i32(ceil((a0 + span - off) / s));
      for (var ii = i0; ii <= i1; ii++) {
        let g = base + t1 * (f32(ii) * s + off) + t2 * (f32(j) * s);
        if (holes && length(g - p) < R && inMouth(g, k == 2u)) { continue; }
        glassPoint(&acc, p, g, pi, ni, dt2);
      }
    }
  }
  if (P.kind > 0.5) {
    // the cylinder's side: the layer at radius cylR + s / 2, rows a spacing apart in y, points a
    // spacing apart round it, every other row turned by half a step
    let rho = length(p.xz);
    let dx = P.cylR + 0.5 * s - rho;
    if (dx < R && dx > 0.0) {
      let Rl = P.cylR + 0.5 * s;
      let nT = max(8.0, round(6.2831853 * Rl / s));
      let dT = 6.2831853 / nT;
      let phi = atan2(p.z, p.x);
      let span = sqrt(R * R - dx * dx);
      let aspan = span / Rl + dT;
      let j0 = i32(floor((p.y - span) / s));
      let j1 = i32(ceil((p.y + span) / s));
      for (var j = j0; j <= j1; j++) {
        let off = select(0.0, 0.5, (j & 1) != 0);
        let m0 = i32(floor((phi - aspan) / dT - off));
        let m1 = i32(ceil((phi + aspan) / dT - off));
        for (var m = m0; m <= m1; m++) {
          let th = (f32(m) + off) * dT;
          glassPoint(&acc, p, vec3f(Rl * cos(th), f32(j) * s, Rl * sin(th)), pi, ni, dt2);
        }
      }
    }
  }
  return acc;
}

// simulation.js powerAt: the warm up front from the middle, then floorHeat with floorGlow under
// each lit pot (across x and z), capped at 3.
fn heaterPower(x: f32, z: f32) -> f32 {
  if (P.progress < 1.0) {
    let r = select(abs(x), length(vec2f(x, z)), P.kind > 0.5) / P.span;
    return clamp((P.progress * 1.2 - r) / 0.2, 0.6, 1.0);
  }
  var power = P.floorHeat;
  for (var e = 0u; e < P.elements; e++) {
    let el = W.el[e];
    if (el.glow <= 0.0) { continue; }
    let dx = (x - el.x) / el.half;
    let dz = (z - el.z) / el.halfZ;
    power += P.floorGlow * el.glow * exp(-dx * dx - dz * dz);
  }
  return min(power, 3.0);
}

@compute @workgroup_size(${WG})
fn drift(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i == 0u) { atomicStore(&A[MEAN()], 0u); }
  if (i >= P.n) { return; }
  var p = V[POS(i)].xyz;
  V[PREV(i)] = vec4f(p, F[TEMP(i)]);
  var t = F[TEMP(i)];
  let home = F[HOME(i)];
  let fl = floorAt(p.z);
  // heat.js nextTemperature: cooling (slower in a floor pot, heat.js RESERVE_COOLING), then the
  // contact heat near the floor.
  if (t > 0.0) { t -= skewedNormal(i, 1u, 0.25, 2.75, 1.8) * P.cooling * select(1.0, P.reserveCool, p.y < fl); }
  let fromFloor = p.y - fl;
  if (fromFloor < P.refH * 0.2 && t < P.maxTemp) {
    let d = max(1.0, abs(fromFloor));
    let inc = skewedNormal(i, 3u, 0.0, 5.0, 1.0) / d * heaterPower(p.x, p.z) * P.heat;
    t += inc;
    if (abs(fromFloor) < P.size) { t += inc * inc; }
  }
  // the lit pots: their own lava in full, the lava above a Gaussian over the core and up the reach
  for (var e = 0u; e < P.elements; e++) {
    let el = W.el[e];
    let heat = el.heat * el.glow * P.heat;
    if (heat <= 0.0) { continue; }
    if (home >= 0.0) {
      if (home == el.pot) { t = max(t, min(P.maxTemp, t + heat)); }
      continue;
    }
    let dx = (p.x - el.x) * el.radius / el.half;
    let dz = (p.z - el.z) * el.radius / el.halfZ;
    let d2 = (dx * dx + dz * dz + fromFloor * fromFloor) / (el.radius * el.radius);
    if (d2 < 4.0) { t = min(P.maxTemp, t + heat * exp(-d2)); }
  }
  // Fingers: the ray from the camera through the pointer; push (1) moves the lava with the pointer
  // and away from the ray, heat (2) as the 2D finger's. Not in the pots.
  var finger = vec3f(0.0);
  var stirred = 0.0;
  if (home < 0.0) {
    for (var k = 0u; k < P.touches; k++) {
      let tc = W.t[k];
      let rel = p - tc.o.xyz;
      let along = dot(rel, tc.d.xyz);
      if (along <= 0.0) { continue; }
      let off = rel - tc.d.xyz * along;
      let r = length(off);
      let q = r / tc.v.w;
      if (q > 2.5) { continue; }
      let w = exp(-q * q);
      if (tc.mode == 2u) { t += tc.heat * tc.strength * w; }
      else {
        stirred = max(stirred, min(1.0, P.fingerOverride * w));
        let u = select(vec3f(0.0), off / r, r > 0.0);
        finger += (250.0 * tc.strength * u + tc.v.xyz) * w;
      }
    }
  }
  t = clamp(t, 0.0, P.maxTemp);
  F[TEMP(i)] = t;
  let lift = max(P.gravity - t, -P.liftCap * P.gravity);
  let driftV = vec3f(0.0, -lift, 0.0);
  var v = V[VEL(i)].xyz;
  if (P.wobble > 0.0) { v += (driftV - v) * max(min(1.0, P.dt / P.wobble), stirred); } else { v = driftV; }
  V[VEL(i)] = vec4f(v, 0.0);
  p = contain(i, p + (v + finger) * P.dt);
  V[PX(i)] = vec4f(p, 0.0);
  V[POS(i)] = vec4f(p, t);
}

@compute @workgroup_size(256)
fn clearCells(@builtin(global_invocation_id) id: vec3u) {
  for (var j = 0u; j < 4u; j++) { let c = id.x * 4u + j; if (c < P.cells) { atomicStore(&A[c], 0u); } }
}
@compute @workgroup_size(${WG})
fn countCells(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= P.n) { return; }
  let c = cellIndex(cellOf3(V[POS(i)].xyz));
  U[CELLOF(i)] = c;
  atomicAdd(&A[c], 1u);
}
const SCAN_BLOCK = 1024u;
fn BLOCKSUM(b: u32) -> u32 { return 2u * P.capacity + P.cells + 1u + b; }
var<workgroup> sums: array<u32, 256>;
@compute @workgroup_size(256)
fn scanBlocks(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) lid: u32) {
  let base = wg.x * SCAN_BLOCK + lid * 4u;
  var c4 = array<u32, 4>(0u, 0u, 0u, 0u);
  for (var j = 0u; j < 4u; j++) { let c = base + j; if (c < P.cells) { c4[j] = atomicLoad(&A[c]); } }
  let s = c4[0] + c4[1] + c4[2] + c4[3];
  sums[lid] = s;
  workgroupBarrier();
  for (var off = 1u; off < 256u; off = off << 1u) {
    var v = 0u;
    if (lid >= off) { v = sums[lid - off]; }
    workgroupBarrier();
    sums[lid] += v;
    workgroupBarrier();
  }
  var run = sums[lid] - s;
  for (var j = 0u; j < 4u; j++) { let c = base + j; if (c < P.cells) { U[CELLSTART(c)] = run; run += c4[j]; } }
  if (lid == 255u) { U[BLOCKSUM(wg.x)] = sums[255]; }
}
@compute @workgroup_size(256)
fn scanSums(@builtin(local_invocation_index) lid: u32) {
  let nb = (P.cells + SCAN_BLOCK - 1u) / SCAN_BLOCK;
  let chunk = (nb + 255u) / 256u;
  let a = lid * chunk;
  let b = min(a + chunk, nb);
  var s = 0u;
  for (var k = a; k < b; k++) { s += U[BLOCKSUM(k)]; }
  sums[lid] = s;
  workgroupBarrier();
  if (lid == 0u) {
    var run = 0u;
    for (var k = 0u; k < 256u; k++) { let x = sums[k]; sums[k] = run; run += x; }
    U[CELLSTART(P.cells)] = run;
  }
  workgroupBarrier();
  var run = sums[lid];
  for (var k = a; k < b; k++) { let x = U[BLOCKSUM(k)]; U[BLOCKSUM(k)] = run; run += x; }
}
@compute @workgroup_size(256)
fn scanAdd(@builtin(global_invocation_id) id: vec3u) {
  for (var j = 0u; j < 4u; j++) {
    let c = id.x * 4u + j;
    if (c < P.cells) { U[CELLSTART(c)] += U[BLOCKSUM(c / SCAN_BLOCK)]; atomicStore(&A[c], 0u); }
  }
}
@compute @workgroup_size(${WG})
fn scatter(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= P.n) { return; }
  let c = U[CELLOF(i)];
  let k = U[CELLSTART(c)] + atomicAdd(&A[c], 1u);
  U[SORTED(k)] = i;
}
fn rowRun(c: vec3i, dy: i32, dz: i32) -> vec2u {
  let y = c.y + dy;
  let z = c.z + dz;
  if (y < 0 || z < 0 || y >= i32(P.rows) || z >= i32(P.layers)) { return vec2u(0u, 0u); }
  let x0 = max(c.x - 1, 0);
  let x1 = min(c.x + 1, i32(P.cols) - 1);
  return vec2u(U[CELLSTART(cellIndex(vec3i(x0, y, z)))], U[CELLSTART(cellIndex(vec3i(x1, y, z)) + 1u)]);
}

@compute @workgroup_size(${WG})
fn density(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.n) { return; }
  let i = U[SORTED(id.x)];
  let p = V[POS(i)].xyz;
  let c = cellOf3(p);
  var d = 0.0;
  var dn = 0.0;
  for (var dz = -1; dz <= 1; dz++) {
    for (var dy = -1; dy <= 1; dy++) {
      let run = rowRun(c, dy, dz);
      for (var k = run.x; k < run.y; k++) {
        let j = U[SORTED(k)];
        if (j == i) { continue; }
        let r = length(V[POS(j)].xyz - p);
        if (r >= P.radius) { continue; }
        let g = 1.0 - r / P.radius;
        d += g * g;
        dn += g * g * g;
      }
    }
  }
  if (F[HOME(i)] < 0.0) { let gs = glass(p, 0.0, 0.0); d += gs.d; dn += gs.dn; }
  F[DENS(i)] = d;
  F[PRESS(i)] = P.stiffness * (d - P.rest);
  F[NEAR(i)] = P.near * dn;
  atomicAdd(&A[MEAN()], u32(d * 64.0));
}

@compute @workgroup_size(${WG})
fn relax(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.n) { return; }
  let i = U[SORTED(id.x)];
  let p = V[POS(i)].xyz;
  let c = cellOf3(p);
  let dt2 = P.dt * P.dt;
  let pi = F[PRESS(i)];
  let ni = F[NEAR(i)];
  var own = vec3f(0.0);
  var pushed = vec3f(0.0);
  for (var dz = -1; dz <= 1; dz++) {
    for (var dy = -1; dy <= 1; dy++) {
      let run = rowRun(c, dy, dz);
      for (var k = run.x; k < run.y; k++) {
        let j = U[SORTED(k)];
        if (j == i) { continue; }
        let dv = V[POS(j)].xyz - p;
        let r = length(dv);
        if (r >= P.radius || r == 0.0) { continue; }
        let g = 1.0 - r / P.radius;
        let u = dv / r;
        own += u * ((pi * g + ni * g * g) * dt2);
        pushed -= u * ((F[PRESS(j)] * g + F[NEAR(j)] * g * g) * dt2) * P.share;
      }
    }
  }
  if (F[HOME(i)] < 0.0) { let gs = glass(p, pi, ni); own += gs.s; pushed -= gs.s * P.share; }
  var delta = (pushed - own) * P.jacobi;
  let prev = V[DELTA(i)].xyz;
  if (P.damp < 1.0 && dot(delta, prev) < 0.0) { delta *= P.damp; }
  let cap = P.reach * P.radius * P.jacobi;
  let shift = length(delta);
  if (shift > cap) { delta *= cap / shift; }
  V[DELTA(i)] = vec4f(delta, 0.0);
  let q0 = p + delta;
  let q = contain(i, q0);
  // a pot's glass takes the momentum carried into it (gpuSimulation.js relax)
  if (F[HOME(i)] >= 0.0) {
    let nv = q - q0;
    let nl = length(nv);
    if (nl > 1e-4) {
      let u = nv / nl;
      var v = V[VEL(i)].xyz;
      let into = dot(v, u);
      if (into < 0.0) { v -= into * u; V[VEL(i)] = vec4f(v, 0.0); }
    }
  }
  V[POSOUT(i)] = vec4f(q, F[TEMP(i)]);
}

@compute @workgroup_size(${WG})
fn copyPos(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < P.n) { V[POS(id.x)] = V[POSOUT(id.x)]; }
}

@compute @workgroup_size(${WG})
fn kick(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.n) { return; }
  let i = U[SORTED(id.x)];
  let p = V[POS(i)].xyz;
  var v = V[VEL(i)].xyz;
  let inTank = F[HOME(i)] < 0.0;
  let wg = wallGap(p);
  let onWall = inTank && wg.w < 2.0;
  let mean = f32(atomicLoad(&A[MEAN()])) / 64.0 / f32(P.n);
  let skin = F[DENS(i)] < P.kickBelow * mean;
  if (P.wobble > 0.0 && P.kick > 0.0 && skin && !onWall) {
    var sum = p - V[PX(i)].xyz;
    var weight = 1.0;
    let c = cellOf3(p);
    for (var dz = -1; dz <= 1; dz++) {
      for (var dy = -1; dy <= 1; dy++) {
        let run = rowRun(c, dy, dz);
        for (var k = run.x; k < run.y; k++) {
          let j = U[SORTED(k)];
          if (j == i) { continue; }
          let pj = V[POS(j)].xyz;
          let r = length(pj - p);
          if (r >= P.radius) { continue; }
          let g = 1.0 - r / P.radius;
          sum += g * (pj - V[PX(j)].xyz);
          weight += g;
        }
      }
    }
    v += sum / weight / P.dt * P.kick * P.jacobi;
    let speed = length(v);
    let limit = P.cap * P.gravity;
    if (speed > limit) { v *= limit / speed; }
  }
  if (inTank && wg.w < 1.0) {
    let into = dot(v, wg.xyz);
    if (into > 0.0) { v -= into * wg.xyz; }
  }
  V[VEL(i)] = vec4f(v, 0.0);
}

// Viscosity and conduction in one walk (pilot two's viscConduct), heat between two pots through glass.
@compute @workgroup_size(${WG})
fn viscConduct(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.n) { return; }
  let i = U[SORTED(id.x)];
  let p = V[POS(i)].xyz;
  let vi = V[VEL(i)].xyz;
  let t = F[TEMP(i)];
  let home = F[HOME(i)];
  var v = vi;
  let visc = P.viscosity > 0.0 && P.wobble > 0.0;
  var impulse = vec3f(0.0);
  var total = 0.0;
  var weight = 0.0;
  var heat = 0.0;
  let c = cellOf3(p);
  for (var dz = -1; dz <= 1; dz++) {
    for (var dy = -1; dy <= 1; dy++) {
      let run = rowRun(c, dy, dz);
      for (var k = run.x; k < run.y; k++) {
        let j = U[SORTED(k)];
        if (j == i) { continue; }
        let dv = V[POS(j)].xyz - p;
        let r = length(dv);
        if (r >= P.radius) { continue; }
        var g = 1.0 - r / P.radius;
        if (visc && r > 0.0) {
          let u = dv / r;
          let approach = dot(vi - V[VEL(j)].xyz, u);
          if (approach > 0.0) {
            let w = min(1.0, P.dt * g * P.viscosity) * 0.5;
            impulse += w * approach * u;
            total += w;
          }
        }
        let other = F[HOME(j)];
        if (home >= 0.0 && other >= 0.0 && other != home) { g *= P.glass; }
        weight += g;
        heat += g * F[TEMP(j)];
      }
    }
  }
  if (total > 0.0) { v -= impulse * ((1.0 - exp(-total)) / total); }
  V[VELOUT(i)] = vec4f(v, 0.0);
  let around = select(t, heat / weight, weight > 0.0);
  F[TEMPOUT(i)] = t + P.conduction * (around - t);
}
@compute @workgroup_size(${WG})
fn copyBoth(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i < P.n) { V[VEL(i)] = V[VELOUT(i)]; let t = F[TEMPOUT(i)]; F[TEMP(i)] = t; V[POS(i)].w = t; }
}
// The particles put in cell order (pilot two), HOME carried in the pressure's slot (rebuilt by every
// density pass before it is read).
@compute @workgroup_size(${WG})
fn gather1(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= P.n) { return; }
  let i = U[SORTED(k)];
  V[POSOUT(k)] = V[POS(i)]; V[VELOUT(k)] = V[VEL(i)]; F[TEMPOUT(k)] = F[TEMP(i)]; F[PRESS(k)] = F[HOME(i)];
}
@compute @workgroup_size(${WG})
fn put1(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= P.n) { return; }
  V[POS(k)] = V[POSOUT(k)]; V[VEL(k)] = V[VELOUT(k)]; F[TEMP(k)] = F[TEMPOUT(k)]; F[HOME(k)] = F[PRESS(k)];
}
@compute @workgroup_size(${WG})
fn gather2(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= P.n) { return; }
  let i = U[SORTED(k)];
  V[POSOUT(k)] = V[PX(i)]; V[VELOUT(k)] = V[DELTA(i)];
}
@compute @workgroup_size(${WG})
fn put2(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= P.n) { return; }
  V[PX(k)] = V[POSOUT(k)]; V[DELTA(k)] = V[VELOUT(k)];
}
@compute @workgroup_size(${WG})
fn gather3(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= P.n) { return; }
  V[POSOUT(k)] = V[PREV(U[SORTED(k)])];
}
@compute @workgroup_size(${WG})
fn put3(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= P.n) { return; }
  V[PREV(k)] = V[POSOUT(k)]; U[SORTED(k)] = k;
}
`

export const PHASES = ['drift', 'grid', 'relax', 'kick', 'viscosity']

// The 2D GPU lamp's defaults as pilot two carried them (radius 25, Pull 2700 over rest 400, Near
// 1.44 Pull for the 3D kernel sums, Inertia 0.87, Kick 6, Cap 3.4, Viscosity 32, Reach 0.5, Share
// 0.1, Jacobi 0.5, Damp 0.25, Skin 300), and the heater's (settings.js: Heat 15 s, Element heat 8,
// Burn 15 s, Pulses 4, Core 0.1, floor 0.2 and glow 2).
export const SIM_DEFAULTS = {
  radius: 25, pull: 2700, rest: 400, nearScale: 1.44, maxTempPer900: 5030, gravityPer900: 500, size: 4,
  conduction: 0.07, wobble: 0.87, kick: 6, cap: 3.4, viscosity: 32, reach: 0.5, share: 0.1, jacobi: 0.5,
  damp: 0.25, liftCap: 10, kickBelow: 300, heatSpots: 15, elementHeat: 8, elementLife: 15, elementRate: 4,
  elementLifeScale: 4, floorHeat: 0.2, floorGlow: 2, touchHeat: 12, fingerOverride: 4,
  wallNear: 1, wallPull: 0, reserveCooling: 0.3, glassConduction: 0.3
}
const ELEMENT_HEAT = [3, 8]
const ELEMENT_LIFE = [5, 15]
const WARMUP = 0.5
const FIRST_BOOST = 1.5

// geo: geometry.js; layout: pots.js layoutPots; pool: lava depth over the floor, of the height.
export function createSim (device, { geo, layout, pool, round, seed = 1 }) {
  const spacing = SPACING
  const radius = SIM_DEFAULTS.radius
  const cell = radius
  // the grid: the container and its pots
  const lo = [...geo.box.lo]
  const hi = [...geo.box.hi]
  if (layout.bounds) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], layout.bounds.lo[i]); hi[i] = Math.max(hi[i], layout.bounds.hi[i]) }
  const origin = lo.map(v => v - cell)
  const cols = Math.ceil((hi[0] - lo[0]) / cell) + 3
  const rows = Math.ceil((hi[1] - lo[1]) / cell) + 3
  const layers = Math.ceil((hi[2] - lo[2]) / cell) + 3
  const cells = cols * rows * layers

  // The lava: a slab pool deep on the floor at the rest spacing, jittered, and every floor pot full
  // (simulation.js fill: the floor bottles' worth inside them, the rest as a slab).
  const rnd = (() => { let s = (seed * 2654435761) >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } })()
  const pts = []
  const homes = []
  const jit = () => (rnd() - 0.5) * 0.2 * spacing
  const insideTank = p => {
    if (geo.kind === 'cylinder') { if (Math.hypot(p[0], p[2]) > geo.radius - 0.3 * spacing) return false } else {
      for (const k of [0, 1, 4, 5]) { const pl = geo.planes[k]; if (pl.n[0] * p[0] + pl.n[1] * p[1] + pl.n[2] * p[2] > pl.d - 0.3 * spacing) return false }
    }
    return p[1] > geo.floorAt(p[2]) + 0.3 * spacing && p[1] < geo.ceilAt(p[2])
  }
  const poolTop = pool * geo.refH
  for (let y = geo.floorMin + 0.5 * spacing; y < geo.ceilMax; y += spacing) {
    let any = false
    for (let z = geo.box.lo[2] + 0.5 * spacing; z < geo.box.hi[2]; z += spacing) {
      for (let x = geo.box.lo[0] + 0.5 * spacing; x < geo.box.hi[0]; x += spacing) {
        const p = [x + jit(), y + jit(), z + jit()]
        if (p[1] - geo.floorAt(p[2]) > poolTop) continue
        any = true
        if (!insideTank(p)) continue
        pts.push(p); homes.push(-1)
      }
    }
    if (!any) break
  }
  const local = { floorAt: geo.floorAt, ceilAt: geo.ceilAt }
  layout.pots.forEach((b, k) => {
    if (!b.row) return
    const zr = round ? b.reach : b.halfT
    const reachY = Math.max(b.cy + b.reach, b.neckEnd)
    for (let y = geo.floorMin - reachY; y < geo.floorAt(b.z); y += spacing) {
      for (let z = b.z - zr + 0.5 * spacing; z < b.z + zr; z += spacing) {
        for (let x = b.x - b.reach + 0.5 * spacing; x < b.x + b.reach; x += spacing) {
          const p = [x + jit(), y + jit(), z + jit()]
          if (p[1] > geo.floorAt(p[2]) - 0.3 * spacing) continue
          if (!inPot(b, p, local, round)) continue
          pts.push(p); homes.push(k)
        }
      }
    }
  })
  const n = pts.length
  const capacity = Math.max(WG, Math.ceil(n / WG) * WG)
  const gravity = SIM_DEFAULTS.gravityPer900 * geo.refH / 900

  const module = device.createShaderModule({ code: SHADER, label: 'tank3d sim' })
  module.getCompilationInfo().then(info => { for (const m of info.messages) if (m.type === 'error') console.error(`sim ${m.lineNum}:${m.linePos} ${m.message}`) })
  const entries = ['drift', 'clearCells', 'countCells', 'scanBlocks', 'scanSums', 'scanAdd', 'scatter', 'density', 'relax', 'copyPos', 'kick', 'viscConduct', 'copyBoth', 'gather1', 'put1', 'gather2', 'put2', 'gather3', 'put3']
  const layout0 = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ...[2, 3, 4, 5].map(binding => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } })),
      { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } }
    ]
  })
  const pl = device.createPipelineLayout({ bindGroupLayouts: [layout0] })
  const pipes = {}
  for (const name of entries) pipes[name] = device.createComputePipeline({ layout: pl, compute: { module, entryPoint: name } })
  const storage = size => device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST })
  const vec4Bytes = capacity * 16
  const WORLD_BYTES = MAX_ELEMENTS * 32 + MAX_TOUCHES * 64
  const buffers = {
    params: device.createBuffer({ size: 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    world: device.createBuffer({ size: WORLD_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    V: storage(7 * vec4Bytes),
    F: storage(6 * capacity * 4),
    U: storage((2 * capacity + cells + 1 + Math.ceil(cells / 1024)) * 4),
    A: storage((cells + 1) * 4),
    BOT: storage(MAX_POTS * POT_FLOATS * 4),
    G: device.createBuffer({ size: 19 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  }
  const order = ['params', 'world', 'V', 'F', 'U', 'A', 'BOT', 'G']
  const bindGroup = device.createBindGroup({ layout: layout0, entries: order.map((name, binding) => ({ binding, resource: { buffer: buffers[name] } })) })
  {
    const pos = new Float32Array(capacity * 4)
    pts.forEach((p, k) => pos.set([p[0], p[1], p[2], 0.8 * gravity], 4 * k))
    device.queue.writeBuffer(buffers.V, 0, pos)
    device.queue.writeBuffer(buffers.V, 4 * vec4Bytes, pos)
    device.queue.writeBuffer(buffers.V, 6 * vec4Bytes, pos)
    const f = new Float32Array(6 * capacity)
    f.fill(0.8 * gravity, 0, capacity)
    homes.forEach((h, k) => { f[5 * capacity + k] = h })
    device.queue.writeBuffer(buffers.F, 0, f)
    device.queue.writeBuffer(buffers.BOT, 0, potTable(layout.pots))
    const g = new Float32Array(19 * 4)
    geo.planes.forEach((q, k) => { g.set([...q.n, q.d], 4 * k); g.set([...q.t1, 0], 24 + 4 * k); g.set([...q.t2, 0], 48 + 4 * k) })
    g.set(geo.lines, 72)
    device.queue.writeBuffer(buffers.G, 0, g)
  }

  // the heater's clocks (simulation.js step, ELEMENTS_ARE_CUPS)
  const elements = layout.elements.slice(0, MAX_ELEMENTS)
  let heaterTime = 0
  let kicked = false
  const randomRange = (a, b) => a + (b - a) * rnd()
  function ignite (el, o) {
    el.heat = randomRange(o.elementHeat * ELEMENT_HEAT[0] / ELEMENT_HEAT[1], o.elementHeat) * (el.kickOff ? FIRST_BOOST : 1)
    el.kickOff = false
    el.start = heaterTime
    let lifeScale = Math.min(SIM_DEFAULTS.elementLifeScale, el.areaRatio)
    const u = rnd()
    el.half = el.coreMin + (el.coreMax - el.coreMin) * u * u
    el.halfZ = round ? el.half : Math.max(spacing, el.halfT * el.half / el.coreMax)
    lifeScale = Math.max(1, lifeScale * el.coreMin / el.half)
    el.life = randomRange(o.elementLife * ELEMENT_LIFE[0] / ELEMENT_LIFE[1], o.elementLife) * lifeScale
    el.next = 0
  }
  function tickElements (dt, o) {
    heaterTime += dt
    if (heaterTime < WARMUP || !(o.heatSpots > 0)) { for (const el of elements) el.glow = 0; return }
    let weight = 0
    for (const el of elements) weight += el.weight
    if (!kicked && elements.length) {
      kicked = true
      let best = elements[0]
      for (const el of elements) if (el.weight > best.weight) best = el
      best.next = heaterTime; best.fresh = false; best.kickOff = true
    }
    for (const el of elements) {
      if (el.heat > 0) { if (heaterTime - el.start > el.life) el.heat = 0 } else {
        if (el.next === 0) {
          const wait = o.heatSpots / o.elementRate * weight / el.weight
          el.next = heaterTime + wait * (el.fresh ? randomRange(0, 1) : randomRange(0.5, 1.5))
          el.fresh = false
        }
        if (heaterTime >= el.next) ignite(el, o)
      }
      el.glow = el.heat > 0 ? Math.sin(Math.PI * (heaterTime - el.start) / el.life) : 0
    }
  }

  const pdata = new ArrayBuffer(256)
  const pu = new Uint32Array(pdata)
  const pf = new Float32Array(pdata)
  const wdata = new ArrayBuffer(WORLD_BYTES)
  const wf = new Float32Array(wdata)
  const wu = new Uint32Array(wdata)
  let frame = 0
  let time = 0
  function writeParams (dt, o, touches) {
    const d = SIM_DEFAULTS
    const g = gravity * o.gravity
    pu[0] = n; pu[1] = cols; pu[2] = rows; pu[3] = layers
    pf.set([...origin, cell], 4)
    pf[8] = radius; pf[9] = dt; pf[10] = d.pull / d.rest; pf[11] = d.pull * d.nearScale * o.near
    pf[12] = d.rest; pf[13] = d.maxTempPer900 * geo.refH / 900 * o.gravity; pf[14] = g; pf[15] = d.size
    pf[16] = o.conduction; pf[17] = o.wobble; pf[18] = o.kick * Math.min(1, time); pf[19] = d.cap
    pf[20] = o.viscosity; pf[21] = d.reach; pf[22] = d.share; pf[23] = d.jacobi
    pf[24] = d.damp; pf[25] = d.liftCap; pf[26] = geo.refH / 1000 * o.cooling; pf[27] = geo.refH
    pu[28] = frame; pu[29] = elements.length; pu[30] = Math.min(MAX_TOUCHES, touches.length); pu[31] = cells
    pf[32] = Math.min(1, heaterTime / 2); pf[33] = d.floorHeat; pf[34] = d.floorGlow; pf[35] = o.heat
    pf[36] = d.kickBelow; pf[37] = d.fingerOverride; pu[38] = capacity; pu[39] = layout.nCeil
    pu[40] = layout.nFloor; pf[41] = round ? 1 : 0; pf[42] = geo.kindId; pf[43] = geo.radius || 0
    pf[44] = o.glass; pf[45] = d.wallPull; pf[46] = spacing; pf[47] = geo.span
    pf[48] = d.reserveCooling; pf[49] = d.glassConduction
    device.queue.writeBuffer(buffers.params, 0, pdata)
    wf.fill(0)
    elements.forEach((el, k) => wf.set([el.x, el.z, el.radius, el.half, el.heat, el.glow, el.halfZ, el.pot], k * 8))
    touches.slice(0, MAX_TOUCHES).forEach((t, k) => {
      const b = MAX_ELEMENTS * 8 + k * 16
      wf.set([...t.o, 0, ...t.d, 0, ...t.v, t.radius], b)
      wu[b + 12] = t.mode
      wf[b + 13] = t.strength ?? 1
      wf[b + 14] = d.touchHeat
    })
    device.queue.writeBuffer(buffers.world, 0, wdata)
  }

  function step (encoder, dt, o, touches, passes = () => ({})) {
    tickElements(dt, { heatSpots: SIM_DEFAULTS.heatSpots, elementRate: SIM_DEFAULTS.elementRate, elementHeat: SIM_DEFAULTS.elementHeat, elementLife: SIM_DEFAULTS.elementLife })
    frame++
    writeParams(dt, o, touches)
    time += dt
    const groups = Math.ceil(n / WG)
    const cg = Math.ceil(cells / 1024)
    const phase = (name, fn) => { const pass = encoder.beginComputePass(passes(name)); pass.setBindGroup(0, bindGroup); fn(pass); pass.end() }
    const run = (pass, name, count) => { pass.setPipeline(pipes[name]); pass.dispatchWorkgroups(count) }
    phase('drift', p => run(p, 'drift', groups))
    phase('grid', p => { run(p, 'clearCells', cg); run(p, 'countCells', groups); run(p, 'scanBlocks', cg); run(p, 'scanSums', 1); run(p, 'scanAdd', cg); run(p, 'scatter', groups); if (frame % 30 === 1) for (const g of ['gather1', 'put1', 'gather2', 'put2', 'gather3', 'put3']) run(p, g, groups) })
    phase('relax', p => { for (let k = 0; k < 2; k++) { run(p, 'density', groups); run(p, 'relax', groups); run(p, 'copyPos', groups) } })
    phase('kick', p => run(p, 'kick', groups))
    phase('viscosity', p => { run(p, 'viscConduct', groups); run(p, 'copyBoth', groups) })
  }

  async function read () {
    const bytes = n * 16
    const buf = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(buffers.V, 0, buf, 0, bytes)
    device.queue.submit([enc.finish()])
    await buf.mapAsync(GPUMapMode.READ)
    const out = new Float32Array(buf.getMappedRange().slice(0))
    buf.unmap(); buf.destroy()
    return out
  }

  return {
    n, capacity, cells, gravity, elements, geo, layout, potParticles: homes.filter(h => h >= 0).length,
    grid: { lo, hi },
    posBuf: buffers.V, prevOffset: 6 * vec4Bytes,
    step, read,
    get time () { return time },
    destroy () { for (const b of Object.values(buffers)) b.destroy() }
  }
}
