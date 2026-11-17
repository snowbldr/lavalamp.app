// The simulation on the GPU, in WebGPU compute shaders, behind the same shape as simulation.js:
// createGpuSimulation({ device, width, height, params }) gives { step, state, count, setTouches }.
// Robert: "yeah, do it. it's on the road for 3d anyway". The CPU could not get past about 6000
// particles at 60 fps (the lab liquid at radius 20: one particle per 106 px², a desktop window
// wants 30000 and its reservoirs as many again), and the last CPU trick, the sweep, changed the
// liquid. Here every particle is computed from the same snapshot (Jacobi), where the CPU's
// relaxation is sequential (Gauss-Seidel), so the two are the same model but not the same
// solver: the GPU wants more Settle passes to converge as far per frame.
//
// This first version carries the pinch lab's world: a flat box, the floor heater with its warm
// up front, fingers, gravity and heat, the carried velocity (Wobble, Kick, Cap, Skin), Reach,
// Wall, viscosity, conduction and Settle. createGpuLamp adds the lamp's world: the stir and
// eddies, the heating elements and heat spots, and the bottles and pots (Robert: "the lava looks
// incredible the dynamics are amazing. we need to get the rest of the lavalamp working on gpu").
// The bottles are simulation.js's geometry, laid out and drawn on the CPU, uploaded as a table
// (the neck's numbers, the bulb's radius at 120 angles, the outline as a polygon) and enforced
// in the shader by the same rules: a particle past the lip or the floor line is locked to the
// bottle it entered through (its home), a stray is put back on the nearest point of its own
// bottle, and heat between bottles goes through glass. Positions and temperatures come back to
// the CPU each frame for the renderer (one frame late); drawing from the GPU's own buffers is
// the next step.
//
// Every step is a fixed list of passes over one bind group:
//   drift      cool and heat each particle, ease its velocity toward its drift, move it
//   clear      zero the grid's counts
//   count      which cell each particle is in, counted
//   scan       cell starts, a prefix sum, one thread (the grid is a few thousand cells)
//   scatter    particles sorted into their cells
//   density    sum of kernel weights over the 3x3 cells, pressure and near pressure
//   relax      the pressure step: a particle's own move plus the pushes its neighbours' moves give
//              it, capped at Reach, into a second buffer that is then copied back
//   kick       the move carried as velocity on the skin, capped; walls and floor
//   viscosity  approaching neighbours slow each other, half the impulse each
//   conduct    temperature eased toward the neighbours' mean
// density and relax repeat for each extra Settle pass.

import { createSimulation, STIR_OVERRIDE } from './simulation.js'
import { carryPoint, refill as refillCount, stretchMap } from './carry.js'

const WORKGROUP = 64
// CROWD: a shortcut where the lava is packed far past anything a lamp reaches by itself (Robert, 2026-11-08: "can we just
// take some kind of processing shortcut if there's too many particles in one area? disable conduction or something
// maybe"). A particle whose 3 by 3 cells hold over CROWD_MOST particles (the candidates its neighbour loops walk; at rest
// at 2560 by 1318 the most is about 320, a 798 px black hole held 2.5 s at Black hole 1 753, a pull 8 times as strong
// packed onto a point 3,000 to 4,600) skips conduct and viscosity, and density, relax and kick visit every stride-th
// candidate (stride the candidates over CROWD_VISITS, rounded up, from an offset of its own) and count each visit stride
// times. Under CROWD_MOST nothing changes, bit for bit. Measured at 2560 by 1318, 57,000 particles, that packed pull held
// 2.5 s, five spots each: the held frame 10.4 to 13.0 ms (worst second 75 to 94 fps) before, 8.4 to 8.7 ms (114 to 119
// fps) after. A tool's pinch at its strength cap (1) never packs this far, so it is a guard, not a change to it.
const CROWD_MOST = 1200
const CROWD_VISITS = 400
// The most touches a frame: a tool driving a push front beside its glints wanted more than the
// pointer's four, and eight cost nothing (a 256 byte uniform, the shader's loop runs to P.touches).
const MAX_TOUCHES = 8
const FIXED = 64 // the mean density is summed in fixed point: integer atomics are all WGSL has
// The bottle table: 16 scalars (cx, lineY, dir, w, rm, rs, yf, neckEnd, cy, R, reach, then room),
// the bulb's radius at OUTLINE_POINTS angles, and the outline as OUTLINE_POINTS x,y pairs.
const OUTLINE_POINTS = 120
const BOTTLE_FLOATS = 16 + OUTLINE_POINTS * 3
const MAX_BOTTLES = 64
const GLASS_CONDUCTION = 0.3 // simulation.js
const RESERVE_COOLING = 0.3 // heat.js
const RELAX_CAP = 20 // fluid.js

export const SHADER = /* wgsl */`
// Four storage buffers, not one per array: this device allows 8 per shader stage (the adapter
// 10), and the bind group had 15. V holds the vec2 arrays in sections of the capacity: pos, posOut, vel,
// velOut, px. F the f32 arrays: temp, tempOut, press, pressNear, dens. U the u32 arrays: cellOf,
// sorted, then cellStart. A the atomics: cellCount, then the mean density accumulator.
struct Params {
  n: u32,
  cols: u32,
  rows: u32,
  frame: u32,
  width: f32,
  height: f32,
  radius: f32,
  cell: f32,
  dt: f32,
  stiffness: f32,
  near: f32,
  rest: f32,
  maxTemp: f32,
  gravity: f32,
  size: f32,
  conduction: f32,
  wobble: f32,
  kick: f32,
  cap: f32,
  viscosity: f32,
  reach: f32,
  kickBelow: f32,
  wallPush: f32,
  share: f32,
  heater: f32,
  progress: f32,
  touchHeat: f32,
  touchRadius: f32,
  cooling: f32,
  touches: u32,
  capacity: u32,
  cellCap: u32,
  jacobi: f32,
  kickSmooth: f32,
  worldPower: f32,
  elementCount: u32,
  gridCols: u32,
  gridRows: u32,
  gridCell: f32,
  impulseX: f32,
  impulseY: f32,
  elementsAt: u32,
  flowAt: u32,
  ceilingBottles: u32,
  floorBottles: u32,
  relaxCap: f32,
  gridTop: f32,
  fingerOverride: f32,
  liftCap: f32,
  damp: f32,
  wallNear: f32,
  wallPull: f32,
  touchStrength: f32,
  lid: f32, // the drop's lidded pot as a HOME value, -1 for none (simulation.js lidPot)
  plumeX: f32, // the drop's pump (simulation.js plume): its centre, width and reach in px,
  plumeWidth: f32, // its heat a step and its push up in px/s at the floor, 0 for none
  plumeReach: f32,
  plumeHeat: f32,
  plumePush: f32,
  ceilingCool: f32, // how many times faster lava in the ceiling bottles cools (app.js, the music's activity), 1 as tuned
  minTemp: f32, // no lava cools under this (params.minTemp), 0 as tuned
  flapEdge: f32, // the lid opened as a flap (params.lidFlap): lava past this x on the open side is let through
  flapSide: f32, // +1 open to the right of the edge, -1 to the left, 0 the whole lid as tuned
  plumeTilt: f32, // a tool's tilt on the pump's heat and push across its width (simulation.js dropOpts), 0 as tuned
  layered: f32, // Layered (simulation.js layerScale): the spread in gravities, 0 off as tuned
  layerCenter: f32,
  layerCurve: f32,
  layerBands: f32,
  layerReverse: f32,
  densityMass: f32, // Density physics (simulation.js densityMass): Mass, Heat take and Cling, each 0 off as tuned
  densityHeat: f32,
  densityCling: f32,
  downX: f32, // which way buoyancy pulls in the lamp's frame, a unit vector (simulation.js params.downX): a phone's tilt; (0, 1) as tuned
  downY: f32,
  tilted: f32, // 1 when down is not straight down, else the drift is exactly the tuned one
  pad0: f32,
}
// A touch's own radius (px), heat (per step) and strength (simulation.js setTouches): writeParams
// fills them with the lamp's touchRadius, touchHeat and touchStrength for a touch without its
// own, so the pointer's finger is as it was.
struct Touch { x: f32, y: f32, vx: f32, vy: f32, mode: u32, radius: f32, heat: f32, strength: f32 }
struct Touches { t: array<Touch, ${MAX_TOUCHES}> }

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<uniform> T: Touches;
@group(0) @binding(2) var<storage, read_write> V: array<vec2f>;
@group(0) @binding(3) var<storage, read_write> F: array<f32>;
@group(0) @binding(4) var<storage, read_write> U: array<u32>;
@group(0) @binding(5) var<storage, read_write> A: array<atomic<u32>>;
// The lamp's world, sampled on the CPU each step: the heater's power per column of the floor
// (256 columns), the lit elements (x, radius, half width, heat times glow; 8 floats each), and
// the stirring (the convection roll and the eddies) on a grid, two floats a point.
@group(0) @binding(6) var<storage, read_write> WLD: array<f32>;
// The bottles: the ceiling's then the floor's, BOTTLE_FLOATS each (see bottleTable).
@group(0) @binding(7) var<storage, read_write> BOT: array<f32>;

fn POS(i: u32) -> u32 { return i; }
fn POSOUT(i: u32) -> u32 { return P.capacity + i; }
fn VEL(i: u32) -> u32 { return 2u * P.capacity + i; }
fn VELOUT(i: u32) -> u32 { return 3u * P.capacity + i; }
fn PX(i: u32) -> u32 { return 4u * P.capacity + i; }
fn DELTA(i: u32) -> u32 { return 5u * P.capacity + i; } // the particle's last relaxation move
fn TEMP(i: u32) -> u32 { return i; }
fn TEMPOUT(i: u32) -> u32 { return P.capacity + i; }
fn PRESS(i: u32) -> u32 { return 2u * P.capacity + i; }
fn NEAR(i: u32) -> u32 { return 3u * P.capacity + i; }
fn DENS(i: u32) -> u32 { return 4u * P.capacity + i; }
fn HOME(i: u32) -> u32 { return 5u * P.capacity + i; } // the bottle a hidden particle is in, as a float; -1 for none
fn PLACE(i: u32) -> u32 { return 6u * P.capacity + i; } // Layered: the particle's place on the colour gradient, -1 for none
// Layered (simulation.js layerScale): a particle's weight over gravity by its place on the colour gradient, 1 for
// none or with Density off; the drift's neutral buoyancy and the density physics (Mass, Heat take) are read from it.
fn layerS(i: u32) -> f32 {
  let place = F[PLACE(i)];
  if (P.layered <= 0.0 || place < 0.0) { return 1.0; }
  var u = select(place, 1.0 - place, P.layerReverse > 0.0);
  if (P.layerBands >= 2.0) { u = min(P.layerBands - 1.0, floor(u * P.layerBands)) / (P.layerBands - 1.0); }
  let pu = select(0.0, pow(u, P.layerCurve), u > 0.0);
  let pc = select(0.0, pow(P.layerCenter, P.layerCurve), P.layerCenter > 0.0);
  return max(0.0, 1.0 + P.layered * (pc - pu));
}
// Heat take (simulation.js densityHeat): the heat capacity, 1 with the knob off.
fn heatCap(i: u32) -> f32 {
  if (P.densityHeat <= 0.0) { return 1.0; }
  return max(0.25, 1.0 + P.densityHeat * (layerS(i) - 1.0));
}
fn CELLOF(i: u32) -> u32 { return i; }
fn SORTED(i: u32) -> u32 { return P.capacity + i; }
fn CELLSTART(c: u32) -> u32 { return 2u * P.capacity + c; }
fn COUNT(c: u32) -> u32 { return c; }
fn MEAN() -> u32 { return P.cellCap; }

// A hash of (particle, frame, salt) to a float in [0, 1).
fn hash(a: u32, b: u32, c: u32) -> f32 {
  var h = a * 747796405u + b * 2891336453u + c * 374761393u + 277803737u;
  h = (h ^ (h >> 17u)) * 0xed5ad4bbu;
  h = (h ^ (h >> 11u)) * 0xac4c1b51u;
  h = (h ^ (h >> 15u)) * 0x31848babu;
  h = h ^ (h >> 14u);
  return f32(h & 0x00ffffffu) / 16777216.0;
}
// random.js's randomNormalDistribution: a normal folded into 0 to 1, skewed, scaled, truncated.
fn skewedNormal(i: u32, salt: u32, lo: f32, hi: f32, skew: f32) -> f32 {
  let u = max(hash(i, P.frame, salt), 1e-7);
  let v = hash(i, P.frame, salt + 1u);
  var num = sqrt(-2.0 * log(u)) * cos(6.2831853 * v);
  num = clamp(num / 10.0 + 0.5, 0.0, 1.0);
  num = pow(num, skew);
  return trunc(num * (hi - lo) + lo);
}
fn cellX(x: f32) -> i32 { return clamp(i32(floor(x / P.cell)), 0, i32(P.cols) - 1); }
fn cellY(y: f32) -> i32 { return clamp(i32(floor((y - P.gridTop) / P.cell)), 0, i32(P.rows) - 1); }
fn cellIndex(p: vec2f) -> u32 { return u32(cellX(p.x)) + u32(cellY(p.y)) * P.cols; }
// The candidates in the 3 by 3 cells about cell (cx, cy), from the cell starts (a row of cells is one run of the sorted list).
fn crowdAt(cx: i32, cy: i32) -> u32 {
  var n = 0u;
  let x0 = u32(max(cx - 1, 0)); let x1 = u32(min(cx + 1, i32(P.cols) - 1));
  for (var yy = max(cy - 1, 0); yy <= min(cy + 1, i32(P.rows) - 1); yy++) {
    let row = u32(yy) * P.cols;
    n += U[CELLSTART(row + x1 + 1u)] - U[CELLSTART(row + x0)];
  }
  return n;
}
// The stride a neighbour loop walks at (see CROWD): 1 under CROWD_MOST.
fn strideAt(cx: i32, cy: i32) -> u32 {
  let n = crowdAt(cx, cy);
  return select(1u, (n + ${CROWD_VISITS - 1}u) / ${CROWD_VISITS}u, n > ${CROWD_MOST}u);
}


// simulation.js's bottles. A bottle is a mouth of half width w in the line at lineY (the lip for
// the ceiling, the bottom edge for the floor), a neck to neckEnd in direction dir (-1 up, +1
// down) with fillets rm at the mouth and rs at the shoulder (yf), and a bulb centred at cy whose
// radius at a canvas angle is the table's, OUTLINE points around; the outline itself follows as
// a polygon, for putting a stray particle back on its nearest point.
const OUTLINE = ${OUTLINE_POINTS}u;
const BOTTLE = ${BOTTLE_FLOATS}u;
const RADII = 16u;
const POLY = ${16 + OUTLINE_POINTS}u;
const TAU = 6.2831853;
const GLASS = ${GLASS_CONDUCTION}; // conduction between bottles, a share of the usual
fn bf(b: u32, k: u32) -> f32 { return BOT[b * BOTTLE + k]; }
fn bRadius(b: u32, theta: f32) -> f32 {
  var a = theta / TAU; a -= floor(a);
  let f = a * f32(OUTLINE);
  let k = u32(f);
  let t = f - f32(k);
  return mix(bf(b, RADII + k), bf(b, RADII + (k + 1u) % OUTLINE), t);
}
fn neckHalf(b: u32, py: f32) -> f32 {
  let lineY = bf(b, 1u); let dir = bf(b, 2u); let w = bf(b, 3u); let rm = bf(b, 4u); let rs = bf(b, 5u); let yf = bf(b, 6u);
  let t = abs(py - lineY);
  var mouth = 0.0;
  if (t < rm) { mouth = rm - sqrt(max(0.0, rm * rm - (rm - t) * (rm - t))); }
  let u = (py - yf) * dir;
  var shoulder = 0.0;
  if (u > 0.0) { let m = min(u, rs); shoulder = rs - sqrt(max(0.0, rs * rs - m * m)); }
  return w + mouth + shoulder;
}
fn insideBottle(b: u32, p: vec2f) -> bool {
  let cx = bf(b, 0u); let lineY = bf(b, 1u); let dir = bf(b, 2u); let neckEnd = bf(b, 7u); let cy = bf(b, 8u); let reach = bf(b, 10u);
  let dx = p.x - cx;
  if ((p.y - neckEnd) * dir <= 0.0 && (p.y - lineY) * dir >= 0.0 && abs(dx) <= neckHalf(b, p.y)) { return true; }
  let dy = p.y - cy;
  let d2 = dx * dx + dy * dy;
  if (d2 > reach * reach) { return false; }
  let rr = bRadius(b, atan2(dy, dx));
  return d2 <= rr * rr;
}
// simulation.js containIn: keep a particle past the row's line inside one bottle of the row, the
// one it entered through (HOME), or hold it at the line under no mouth. Returns the position.
fn containIn(i: u32, p: vec2f, first: u32, count: u32) -> vec2f {
  let lineY = bf(first, 1u);
  let dir = bf(first, 2u);
  if ((p.y - lineY) * dir <= 0.0) { F[HOME(i)] = -1.0; return p; }
  var k = i32(F[HOME(i)]);
  if (k < i32(first) || k >= i32(first + count)) {
    k = -1;
    for (var j = first; j < first + count; j++) { if (insideBottle(j, p)) { k = i32(j); break; } }
    if (k < 0) { for (var j = first; j < first + count; j++) { if (abs(p.x - bf(j, 0u)) <= neckHalf(j, lineY)) { k = i32(j); break; } } }
    // Back as far as it went past, mirrored (a particle size at most), not onto the line: on the
    // line the eddies stacked a row there and left a row of holes above it (simulation.js backFromLine).
    if (k < 0) { return vec2f(p.x, lineY - dir * min(abs(p.y - lineY), P.size)); }
    if (k == i32(P.lid)) { return vec2f(p.x, lineY - dir * min(abs(p.y - lineY), P.size)); } // a lidded pot takes nothing in
    F[HOME(i)] = f32(k);
  }
  let b = u32(k);
  if (insideBottle(b, p)) { return p; }
  let cx = bf(b, 0u); let w = bf(b, 3u); let rm = bf(b, 4u); let rs = bf(b, 5u); let yf = bf(b, 6u); let neckEnd = bf(b, 7u);
  let dx = p.x - cx;
  var bestD = abs(p.y - lineY);
  var best = vec2f(p.x, lineY);
  if ((p.y - neckEnd) * dir <= 0.0) {
    // In the neck's span but outside its walls: sideways to the wall, or out of a fillet along
    // its radius; past a fillet's square the lip, so the line or the bulb is the way back.
    let side = select(-1.0, 1.0, dx >= 0.0);
    let fromLine = abs(p.y - lineY);
    let pastShoulder = (p.y - yf) * dir;
    var n = vec2f(cx + side * w, p.y);
    var valid = true;
    var rc = 0.0;
    if (fromLine < rm) { rc = rm; } else if (pastShoulder > 0.0) { rc = rs; }
    if (rc > 0.0 && abs(dx) <= w + rc) {
      let cc = vec2f(cx + side * (w + rc), select(yf, lineY + dir * rm, fromLine < rm));
      let e = p - cc;
      let el = max(length(e), 1e-6);
      n = cc + e / el * rc;
      if (abs(n.x - cx) > w + rc + 0.01 || (n.y - lineY) * dir < -0.01 || (n.y - neckEnd) * dir > 0.01) { valid = false; }
    } else if (rc > 0.0 && abs(dx) > w + rc) {
      valid = false;
    }
    if (valid) { let d = distance(n, p); if (d < bestD) { bestD = d; best = n; } }
  }
  // The nearest point on the bulb's outline.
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
// simulation.js contain, the position part: the side walls, then the floor's pots below the
// bottom edge and the ceiling's bottles above the lip (the lip is the top edge), or the flat
// box when there are none. Returns the position; the caller decides what the glass does to the
// velocity.
fn contain(i: u32, pIn: vec2f) -> vec2f {
  var p = pIn;
  p.x = clamp(p.x, 0.0, P.width);
  if (P.ceilingBottles + P.floorBottles > 0u) {
    // The drop's lid: the lidded pot's lava that reaches the floor's line is held under it.
    // Each held a different depth under the line (0.5 to 6.5 px, by the particle's number): held
    // all at one depth they stacked in flat rows against the lid and left in stripes.
    if (P.lid >= 0.0 && i32(F[HOME(i)]) == i32(P.lid) && p.y <= P.height && !(P.flapSide != 0.0 && (p.x - P.flapEdge) * P.flapSide > 0.0)) { p.y = P.height + 0.5 + f32((i * 2654435761u) >> 29u) * 0.857; } // simulation.js LID_DEPTH; the renderers keep its glow from showing white
    if (p.y > P.height) {
      if (P.floorBottles > 0u) { p = containIn(i, p, P.ceilingBottles, P.floorBottles); } else { p.y = P.height; F[HOME(i)] = -1.0; }
    } else if (p.y < 0.0) {
      if (P.ceilingBottles > 0u) { p = containIn(i, p, 0u, P.ceilingBottles); } else { p.y = 0.0; F[HOME(i)] = -1.0; }
    } else { F[HOME(i)] = -1.0; }
  } else {
    p.y = clamp(p.y, 0.0, P.height);
  }
  return p;
}

// The floor heater's power under x: the lamp's, by column, when a world is sampled; else the
// lab's, a front from the middle while warming up, then full.
fn heaterPower(x: f32) -> f32 {
  if (P.worldPower > 0.5) { return WLD[u32(clamp(x / P.width * 256.0, 0.0, 255.0))]; }
  if (P.heater < 0.5) { return 0.0; }
  if (P.progress >= 1.0) { return 1.0; }
  let half = P.width * 0.5;
  let r = abs(x - half) / half;
  let p = (P.progress * 1.2 - r) / 0.2;
  return clamp(p, 0.6, 1.0);
}

@compute @workgroup_size(${WORKGROUP})
fn drift(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i == 0u) { atomicStore(&A[MEAN()], 0u); }
  if (i >= P.n) { return; }
  var p = V[POS(i)];
  var t = F[TEMP(i)];
  let t0 = t;
  // heat.js nextTemperature: cooling, then contact heating near the floor.
  // Lava hidden in a pot below the floor cools at heat.js's RESERVE_COOLING: the base of a lamp
  // is glass over the bulb and holds its warmth.
  if (t > 0.0) { t -= skewedNormal(i, 1u, 0.25, 2.75, 1.8) * P.cooling * select(1.0, ${RESERVE_COOLING}, p.y > P.height) * select(1.0, max(1.0, P.ceilingCool), p.y < 0.0); }
  let fromFloor = P.height - p.y;
  if (p.y > P.height * 0.8 && t < P.maxTemp) {
    let d = max(1.0, abs(fromFloor));
    let inc = skewedNormal(i, 3u, 0.0, 5.0, 1.0) / d * heaterPower(p.x);
    t += inc;
    if (abs(fromFloor) < P.size) { t += inc * inc; }
  }
  // The lit elements' heat in depth: a Gaussian over each element's radius, as simulation.js.
  for (var e = 0u; e < P.elementCount; e++) {
    let o = P.elementsAt + e * 8u;
    let ex = WLD[o]; let er = WLD[o + 1u]; let eh = WLD[o + 2u]; let heat = WLD[o + 3u];
    if (heat <= 0.0 || er <= 0.0 || eh <= 0.0) { continue; }
    let pot = WLD[o + 4u]; // the floor bottle this element is, as a HOME value, or -1
    if (F[HOME(i)] >= 0.0) {
      // Lava in a pot: its own element's heat in full, wherever it sits (simulation.js elementHeat).
      // A tool's tilted blast (simulation.js dropOpts): the heat and the cap's rise over neutral times
      // 1 + tilt times where the lava sits across the cup.
      if (F[HOME(i)] == pot) {
        let tilt = WLD[o + 6u];
        if (tilt == 0.0) { t = max(t, min(select(P.maxTemp, WLD[o + 5u], WLD[o + 5u] > 0.0), t + heat)); }
        else {
          let f = 1.0 + tilt * clamp((p.x - ex) / eh, -1.0, 1.0);
          let cap = select(P.maxTemp, min(P.maxTemp, P.gravity + (WLD[o + 5u] - P.gravity) * f), WLD[o + 5u] > 0.0);
          t = max(t, min(cap, t + heat * f));
        }
      }
      continue;
    }
    if (WLD[o + 7u] > 0.0) { continue; } // an instant blast heats only its own pot's lava (simulation.js dropOpts)
    if (WLD[o + 5u] > 0.0 && P.lid >= 0.0 && pot == P.lid && P.flapSide == 0.0) { continue; } // a lidded pot heats only its own lava; with its flap open (params.lidFlap) it heats over its mouth as an open one, else its lava stays plugged under the cold pool
    let dx = (p.x - ex) * er / eh;
    let d2 = (dx * dx + fromFloor * fromFloor) / (er * er);
    if (d2 < 4.0) { t = min(P.maxTemp, t + heat * exp(-d2) * select(1.0, 1.0 + WLD[o + 6u] * clamp((p.x - ex) / eh, -1.0, 1.0), WLD[o + 6u] != 0.0)); } // a tool's tilt over the mouth too
  }
  // The stirring at this point, from the grid, bilinear: velocity and how much the eddies here
  // override the inertia (simulation.js overrideAt), three floats a point.
  var stir = vec2f(P.impulseX, P.impulseY);
  var stirred = 0.0; // how much the stirring here overrides the inertia (override is a WGSL keyword)
  if (P.gridCols > 1u && P.gridRows > 1u) {
    let gx = clamp(p.x / P.gridCell, 0.0, f32(P.gridCols - 1u) - 0.001);
    let gy = clamp(p.y / P.gridCell, 0.0, f32(P.gridRows - 1u) - 0.001);
    let x0 = u32(floor(gx)); let y0 = u32(floor(gy));
    let fx = gx - f32(x0); let fy = gy - f32(y0);
    let at = P.flowAt;
    let i00 = at + (x0 + y0 * P.gridCols) * 3u;
    let i10 = i00 + 3u;
    let i01 = i00 + P.gridCols * 3u;
    let i11 = i01 + 3u;
    let v00 = vec3f(WLD[i00], WLD[i00 + 1u], WLD[i00 + 2u]); let v10 = vec3f(WLD[i10], WLD[i10 + 1u], WLD[i10 + 2u]);
    let v01 = vec3f(WLD[i01], WLD[i01 + 1u], WLD[i01 + 2u]); let v11 = vec3f(WLD[i11], WLD[i11 + 1u], WLD[i11 + 2u]);
    let s = mix(mix(v00, v10, fx), mix(v01, v11, fx), fy);
    stir += s.xy;
    stirred = s.z;
  }
  // Fingers: heat, cool, push, pull, spin.
  var finger = vec2f(0.0, 0.0);
  for (var k = 0u; k < P.touches; k++) {
    let tc = T.t[k];
    let d = p - vec2f(tc.x, tc.y);
    let r = length(d);
    let q = r / tc.radius;
    if (q > 2.5) { continue; }
    let m = tc.mode & 7u; // bit 3: a flat touch (simulation.js TOUCH_EDGE), full weight to its radius and a sharp edge
    let e = (q - 1.0) / 0.15;
    let w = select(exp(-q * q), select(exp(-e * e), 1.0, q <= 1.0), tc.mode >= 8u);
    if (m == 3u) { t += tc.heat * tc.strength * w; }
    else if (m == 4u) { t -= tc.heat * tc.strength * w; }
    else { stirred = max(stirred, min(1.0, P.fingerOverride * w)); } // a moving finger overrides the inertia by its weight, simulation.js STIR_OVERRIDE.finger
    if (m == 0u) { let u = select(vec2f(0.0), d / r, r > 0.0); finger += (250.0 * tc.strength * u + vec2f(tc.vx, tc.vy)) * w; }
    else if (m == 1u) { if (r > 0.0) { let speed = min(250.0 * tc.strength * w, r / P.dt); finger += -d / r * speed + vec2f(tc.vx, tc.vy) * w; } }
    else if (m == 2u) { let core = tc.radius * 0.5; let c = r / core; let speed = 300.0 * tc.strength * 2.0 * c / (1.0 + c * c) * exp(-(q * q) / 4.0); if (r > 0.0) { finger += vec2f(-d.y, d.x) / r * speed + vec2f(tc.vx, tc.vy) * w; } }
  }
  // The drop's pump (simulation.js plume): heat and a push up over the firing pot, falling off
  // across and upward, in the tank only; it moves the lava even out of an empty pot.
  if (P.plumeHeat > 0.0 && F[HOME(i)] < 0.0) {
    let dx = (p.x - P.plumeX) / P.plumeWidth;
    let up = max(0.0, fromFloor) / P.plumeReach;
    let g = exp(-dx * dx - up) * select(1.0, 1.0 + P.plumeTilt * clamp(dx, -1.0, 1.0), P.plumeTilt != 0.0);
    t += P.plumeHeat * g;
    finger += vec2f(0.0, -P.plumePush * g);
  }
  if (P.densityHeat > 0.0) { t = t0 + (t - t0) / heatCap(i); } // Heat take: heavy lava heats and cools slower
  t = clamp(t, 0.0, P.maxTemp);
  F[TEMP(i)] = max(t, P.minTemp);
  // Lava in a bottle takes no stirring (simulation.js: the eddies packed the pots).
  if (F[HOME(i)] >= 0.0) { finger = vec2f(0.0); stir = vec2f(0.0); stirred = 0.0; }
  // Buoyancy goes through the inertia; the stirring (roll, eddies, fingers, impulse) moves the
  // lava at full strength this step, and under a finger or inside a strong eddy the carried
  // velocity gives way to the drift (no memory there), as simulation.js STIR_OVERRIDE.
  // Layered (simulation.js layerScale): a placed particle's neutral buoyancy by its place on the colour gradient.
  var weight = P.gravity;
  if (P.layered > 0.0 && F[PLACE(i)] >= 0.0) { weight = P.gravity * layerS(i); }
  let lift = max(weight - t, -P.liftCap * P.gravity);
  let drift = select(vec2f(0.0, lift), lift * vec2f(P.downX, P.downY), P.tilted > 0.0);
  var v = V[VEL(i)];
  if (P.wobble > 0.0) { v += (drift - v) * max(min(1.0, P.dt / P.wobble), stirred); } else { v = drift; }
  V[VEL(i)] = v;
  p += (v + finger + stir) * P.dt;
  // Kept inside the box here and after every relaxation pass, not only at the end of the step:
  // with the floor enforced once, each pass pushed the bottom row through it and back and 300
  // particles sat on the floor line (the CPU keeps 17), took the floor's contact heat, and the
  // pool warmed through warm up where the CPU's cooled; with it enforced every pass, 148, and the
  // warm up matches the CPU (mean temperature 340 against 345 at six seconds).
  p = contain(i, p);
  V[PX(i)] = p;
  V[POS(i)] = p;
}

@compute @workgroup_size(${WORKGROUP})
fn clearCells(@builtin(global_invocation_id) id: vec3u) {
  let c = id.x;
  if (c < P.cols * P.rows) { atomicStore(&A[COUNT(c)], 0u); }
}

@compute @workgroup_size(${WORKGROUP})
fn countCells(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= P.n) { return; }
  let c = cellIndex(V[POS(i)]);
  U[CELLOF(i)] = c;
  atomicAdd(&A[COUNT(c)], 1u);
}

@compute @workgroup_size(1)
fn scan() {
  let cells = P.cols * P.rows;
  var sum = 0u;
  for (var c = 0u; c < cells; c++) {
    U[CELLSTART(c)] = sum;
    sum += atomicLoad(&A[COUNT(c)]);
    atomicStore(&A[COUNT(c)], 0u); // reused as the scatter cursor
  }
  U[CELLSTART(cells)] = sum;
}

@compute @workgroup_size(${WORKGROUP})
fn scatter(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= P.n) { return; }
  let c = U[CELLOF(i)];
  let k = U[CELLSTART(c)] + atomicAdd(&A[COUNT(c)], 1u);
  U[SORTED(k)] = i;
}

// The glass as particles. The side walls used to be a clamp applied after the relaxation
// (contain): a particle against the wall was pushed into it by its neighbours every pass and
// put back, and with neighbours on one side only it was unsupported and one-sidedly pulled,
// so the wall layer sank and the band beside it rose, a cell at each wall that churned a
// still pool (measured 2026-11-02: 157 particles on the wall lines, each tried 1.5 px into the
// wall a pass; the band within 15 px jittered 14% of a spacing a step against 0 in the middle;
// Robert: "I bet we need a border of actual particles with a near setting. The particles need
// to form a solid boundary and can be constant, but should apply at the boundary instead of
// any kind of hard clamp"). So: a fixed lattice of boundary particles behind each side wall,
// one every spacing (a sixth of the radius) in rows half a spacing in from the wall, staggered,
// as deep as the radius. Lava within a radius of the wall counts them in its density and is
// pushed off them by its own near pressure (wallNear times) and pulled to them by its own
// pressure (wallPull times, 0 for a glass the lava does not wet); they push back with the
// lava's own pressures, as a neighbour of the same liquid would. The lattice is computed on the
// fly, nothing is stored, and only lava near a wall pays for it. wallNear 0 is off: the clamp
// alone, as before.
fn wallSpacing() -> f32 { return P.radius / 6.0; }
// Calls body(dv, g) for each lattice point within the radius of p: dv from p to the point.
fn wallLattice(p: vec2f, side: u32) -> bool {
  let dist = select(P.width - p.x, p.x, side == 0u);
  return P.wallNear > 0.0 && dist < P.radius;
}

// CELL_ORDER: the neighbour passes (density, relax, kick, viscosity, conduct) take their particles in
// cell order, thread k on the k-th particle of the sorted list (scatter), not thread i on particle i, so a
// SIMD group runs particles from the same few cells and its loops are about the same length. Each
// particle's sums are the same, over the same neighbours in the same order, and each pass writes only its
// own particle (the OUT buffers, its own DENS, PRESS, NEAR and DELTA, and kick its own position and
// velocity in place, as it did), so what the lamp computes is unchanged; only which thread does it.
// Why: a GPU group runs as long as its longest loop. A black hole pinch (a tool's flat pull) gathers
// thousands of particles into one spot, each with thousands of neighbour candidates, and taken by index
// they sat in most groups of the dispatch: at 2560 by 1318 (54939 particles) 4192 gathered sat in 1278 of
// 1717 groups of 32, and the lanes paid went from 17.3 to 175.9 million a pass while the neighbours
// themselves only went from 13.5 to 29.9 million (30.8 million in cell order). The spread grows as the lamp
// runs and stirs its particles, so a fresh lamp hardly showed it. Held, the gathered pinch ran 39 to 64 fps
// by index and 95 to 120 in cell order. Robert: "still extremely laggy... during the pinches".
@compute @workgroup_size(${WORKGROUP})
fn density(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.n) { return; }
  let i = U[SORTED(id.x)]; // in cell order, see CELL_ORDER
  let p = V[POS(i)];
  let cx = cellX(p.x);
  let cy = cellY(p.y);
  let stride = strideAt(cx, cy); // see CROWD
  let lead = i % stride;
  var d = 0.0;
  var dn = 0.0;
  for (var yy = max(cy - 1, 0); yy <= min(cy + 1, i32(P.rows) - 1); yy++) {
    for (var xx = max(cx - 1, 0); xx <= min(cx + 1, i32(P.cols) - 1); xx++) {
      let c = u32(xx) + u32(yy) * P.cols;
      let end = U[CELLSTART(c + 1u)];
      for (var k = U[CELLSTART(c)] + lead; k < end; k += stride) {
        let j = U[SORTED(k)];
        if (j == i) { continue; }
        let r = length(V[POS(j)] - p);
        if (r >= P.radius) { continue; }
        let g = 1.0 - r / P.radius;
        d += g * g;
        dn += g * g * g;
      }
    }
  }
  d *= f32(stride);
  dn *= f32(stride);
  for (var side = 0u; side < 2u; side++) {
    if (!wallLattice(p, side)) { continue; }
    let s = wallSpacing();
    let rows = u32(ceil(P.radius / s));
    for (var r = 0u; r < rows; r++) {
      let wx = select(P.width + (f32(r) + 0.5) * s, -(f32(r) + 0.5) * s, side == 0u);
      let dx = wx - p.x;
      if (abs(dx) >= P.radius) { continue; }
      let span = sqrt(P.radius * P.radius - dx * dx);
      let off = select(0.0, 0.5 * s, (r & 1u) == 1u);
      let k0 = i32(floor((p.y - span - off) / s));
      let k1 = i32(ceil((p.y + span - off) / s));
      for (var k = k0; k <= k1; k++) {
        let rr = length(vec2f(dx, f32(k) * s + off - p.y));
        if (rr >= P.radius) { continue; }
        let g = 1.0 - rr / P.radius;
        d += g * g;
        dn += g * g * g;
      }
    }
  }
  F[DENS(i)] = d;
  F[PRESS(i)] = P.stiffness * (d - P.rest);
  F[NEAR(i)] = P.near * dn;
  atomicAdd(&A[MEAN()], u32(d * ${FIXED}.0));
}

// fluid.js relax, every particle at once: i's own move toward or away from each neighbour, and
// the share of each neighbour's move that lands on i, from the same positions.
@compute @workgroup_size(${WORKGROUP})
fn relax(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.n) { return; }
  let i = U[SORTED(id.x)]; // in cell order, see CELL_ORDER
  let p = V[POS(i)];
  let cx = cellX(p.x);
  let cy = cellY(p.y);
  let dt2 = P.dt * P.dt;
  let pi = F[PRESS(i)];
  let ni = F[NEAR(i)];
  let stride = strideAt(cx, cy); // see CROWD
  let lead = i % stride;
  var own = vec2f(0.0, 0.0);
  var pushed = vec2f(0.0, 0.0);
  // Cling (simulation.js densityCling): the pressure between two placed particles taken at 1 - Cling times how far
  // apart their colours are.
  let clingOn = P.densityCling > 0.0;
  let placeI = F[PLACE(i)];
  for (var yy = max(cy - 1, 0); yy <= min(cy + 1, i32(P.rows) - 1); yy++) {
    for (var xx = max(cx - 1, 0); xx <= min(cx + 1, i32(P.cols) - 1); xx++) {
      let c = u32(xx) + u32(yy) * P.cols;
      let end = U[CELLSTART(c + 1u)];
      for (var k = U[CELLSTART(c)] + lead; k < end; k += stride) {
        let j = U[SORTED(k)];
        if (j == i) { continue; }
        let d = V[POS(j)] - p;
        let r = length(d);
        if (r >= P.radius || r == 0.0) { continue; }
        let g = 1.0 - r / P.radius;
        let u = d / r;
        var hold = 1.0;
        if (clingOn) { let placeJ = F[PLACE(j)]; if (placeI >= 0.0 && placeJ >= 0.0) { hold = max(0.0, 1.0 - P.densityCling * abs(placeI - placeJ)); } }
        own += u * ((pi * g * hold + ni * g * g) * dt2);
        pushed -= u * ((F[PRESS(j)] * g * hold + F[NEAR(j)] * g * g) * dt2) * P.share;
      }
    }
  }
  // Every particle moves at once from the same snapshot, so two neighbours closing on each other
  // both take the whole step and cross; the sequential solver never does that. The move is scaled
  // by the Jacobi factor (under relaxation) and Settle passes make up the convergence. Reach caps
  // the whole move, the pushes received included: a particle's own move was capped and the pushes
  // were not, and where the heat finger packed lava past its density the near pressure spiked, a
  // hundred neighbours each pushed from the same snapshot, and the pool erupted into a spray
  // (Robert: "on the gpu, in pinch, with current settings, it sometimes randomly explodes").
  own *= f32(stride);
  pushed *= f32(stride);
  for (var side = 0u; side < 2u; side++) {
    if (!wallLattice(p, side)) { continue; }
    let s = wallSpacing();
    let rows = u32(ceil(P.radius / s));
    for (var r = 0u; r < rows; r++) {
      let wx = select(P.width + (f32(r) + 0.5) * s, -(f32(r) + 0.5) * s, side == 0u);
      let dx = wx - p.x;
      if (abs(dx) >= P.radius) { continue; }
      let span = sqrt(P.radius * P.radius - dx * dx);
      let off = select(0.0, 0.5 * s, (r & 1u) == 1u);
      let k0 = i32(floor((p.y - span - off) / s));
      let k1 = i32(ceil((p.y + span - off) / s));
      for (var k = k0; k <= k1; k++) {
        let dv = vec2f(dx, f32(k) * s + off - p.y);
        let rr = length(dv);
        if (rr >= P.radius || rr == 0.0) { continue; }
        let g = 1.0 - rr / P.radius;
        let u = dv / rr;
        let pair = (pi * g * P.wallPull + ni * g * g * P.wallNear) * dt2;
        own += u * pair;
        pushed -= u * pair * P.share;
      }
    }
  }
  var delta = (pushed - own) * P.jacobi; // WGSL reserves the word move
  // Mass (simulation.js densityMass): a heavy particle takes less of the move, a light one more.
  if (P.densityMass > 0.0) { delta /= max(0.2, 1.0 + P.densityMass * (layerS(i) - 1.0)); }
  // Every particle moving at once is a Jacobi iteration, unstable where the lava is packed: in
  // the cold floor at Near 1101 and Radius 25 each neighbour's reply undoes about seven times the
  // move, so the pool never settles, the Reach cap sets how far the oscillation swings (6 px in a
  // lattice 3.6 px apart) and it comes out as rings around holes, the honeycomb (Robert,
  // 2026-11-01: "it just ruins the effect"). Damping every move, or capping it near the spacing,
  // stopped the rings and also stopped the pool flowing: hot lava could no longer push through
  // the packed lava above it and the pool lifted off as a slab. The oscillation is the only part
  // that reverses every pass, so a move that reverses the particle's previous one is taken at
  // damp of its length and a move that continues it is taken whole: the rings lose their swing,
  // a particle pushing through, a neck drawing, a skin pulling in, all keep theirs. damp 1 is off.
  let prev = V[DELTA(i)];
  if (P.damp < 1.0 && dot(delta, prev) < 0.0) { delta *= P.damp; }
  // Lava hidden in a bottle is capped at fluid.js's RELAX_CAP as well, as simulation.js does.
  var cap = P.reach * P.radius;
  if (F[HOME(i)] >= 0.0) { cap = min(cap, P.relaxCap); }
  cap *= P.jacobi;
  let shift = length(delta);
  if (shift > cap) { delta *= cap / shift; }
  V[DELTA(i)] = delta;
  let q0 = p + delta;
  let q = contain(i, q0);
  // Glass takes the momentum carried into it, as the side walls do in kick: the part of the
  // velocity pointing into the bottle wall that just pushed the particle back goes. Only the
  // bottles do this; the flat floor and ceiling of the box are left as they were tuned.
  if (q0.y > P.height || q0.y < 0.0) {
    let n = q - q0;
    let nl = length(n);
    if (nl > 1e-4) {
      let u = n / nl;
      var v = V[VEL(i)];
      let into = dot(v, u);
      if (into < 0.0) { v -= into * u; V[VEL(i)] = v; }
    }
  }
  V[POSOUT(i)] = q;
}

@compute @workgroup_size(${WORKGROUP})
fn copyPos(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i < P.n) { V[POS(i)] = V[POSOUT(i)]; }
}

@compute @workgroup_size(${WORKGROUP})
fn kick(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.n) { return; }
  let i = U[SORTED(id.x)]; // in cell order, see CELL_ORDER
  var p = V[POS(i)];
  var v = V[VEL(i)];
  let onWall = p.x < 2.0 || p.x > P.width - 2.0;
  let mean = f32(atomicLoad(&A[MEAN()])) / ${FIXED}.0 / f32(P.n);
  var skin = false;
  if (P.kickBelow > 0.0) { skin = F[DENS(i)] < P.kickBelow * mean; } else { skin = F[PRESS(i)] < 0.0; }
  // The sequential solver computes a particle's move after half its neighbours have already
  // moved toward it, so its move, and the kick made from it, is about half the move computed from
  // one snapshot: the kick is scaled by the Jacobi factor (GPU Kick 3 measured as the CPU's Kick 6:
  // lamp area 17% against 16%, fastest particle 189 against 208 px/s, mean 62 against 77).
  if (P.wobble > 0.0 && skin && !onWall) {
    var delta = p - V[PX(i)];
    if (P.kickSmooth > 0.5) {
      // The move averaged over the neighbourhood. Every particle moving at once leaves a
      // checkerboard of small opposite moves between neighbours that the sequential solver never
      // has; those cancel in the average, and the real motion, a neck's recoil, a blob's skin
      // pulled in, is the same across a neighbourhood and survives. Kicking the raw move launched
      // the whole pool to the ceiling in the first second (1668 px/s at the lab's 3050, with the
      // heater off; the CPU 129).
      var sum = delta;
      var weight = 1.0;
      let cx = cellX(p.x);
      let cy = cellY(p.y);
      let stride = strideAt(cx, cy); // see CROWD
      let lead = i % stride;
      let counted = f32(stride); // each visit counts stride times
      for (var yy = max(cy - 1, 0); yy <= min(cy + 1, i32(P.rows) - 1); yy++) {
        for (var xx = max(cx - 1, 0); xx <= min(cx + 1, i32(P.cols) - 1); xx++) {
          let c = u32(xx) + u32(yy) * P.cols;
          let end = U[CELLSTART(c + 1u)];
          for (var k = U[CELLSTART(c)] + lead; k < end; k += stride) {
            let j = U[SORTED(k)];
            if (j == i) { continue; }
            let r = length(V[POS(j)] - p);
            if (r >= P.radius) { continue; }
            let g = 1.0 - r / P.radius;
            sum += g * (V[POS(j)] - V[PX(j)]) * counted;
            weight += g * counted;
          }
        }
      }
      delta = sum / weight;
    }
    v += delta / P.dt * P.kick * P.jacobi;
    let speed = length(v);
    let limit = P.cap * P.gravity;
    if (speed > limit) { v *= limit / speed; }
  }
  // Walls take the momentum carried into them; the Wall margin eases lava off them.
  if (p.x < 0.0) { p.x = 0.0; v.x = max(v.x, 0.0); } else if (p.x > P.width) { p.x = P.width; v.x = min(v.x, 0.0); }
  if (P.wallPush > 0.0) {
    if (p.x < P.wallPush) { v.x += (P.wallPush - p.x) * 2.0; } else if (p.x > P.width - P.wallPush) { v.x -= (p.x - (P.width - P.wallPush)) * 2.0; }
  }
  // The floor and ceiling (and the bottles past them) were enforced by contain in the relaxation
  // passes, and the position has not moved since.
  V[POS(i)] = p;
  V[VEL(i)] = v;
}

// fluid.js viscosity, every pair from both sides: each particle takes its half of the impulse.
@compute @workgroup_size(${WORKGROUP})
fn viscosity(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.n) { return; }
  let i = U[SORTED(id.x)]; // in cell order, see CELL_ORDER
  let p = V[POS(i)];
  let vi = V[VEL(i)];
  var v = vi;
  let cx = cellX(p.x);
  let cy = cellY(p.y);
  if (P.viscosity > 0.0 && P.wobble > 0.0 && crowdAt(cx, cy) <= ${CROWD_MOST}u) { // skipped where crowded, see CROWD
    // The CPU applies the pairs one after another, each on the velocity the pairs before it left,
    // so a particle with a hundred approaching neighbours loses its approach once, not a hundred
    // times. Summed from one snapshot the impulses add up and the pool explodes (Viscosity 64:
    // 7500 px/s; 100: four hundred thousand). What a run of fractions w1, w2, ... leaves of the
    // approach is their product of (1 - w), about exp(-sum w), so the sum of impulses is scaled
    // to take away (1 - exp(-sum w)) of it in all.
    var impulse = vec2f(0.0, 0.0);
    var total = 0.0;
    for (var yy = max(cy - 1, 0); yy <= min(cy + 1, i32(P.rows) - 1); yy++) {
      for (var xx = max(cx - 1, 0); xx <= min(cx + 1, i32(P.cols) - 1); xx++) {
        let c = u32(xx) + u32(yy) * P.cols;
        let end = U[CELLSTART(c + 1u)];
        for (var k = U[CELLSTART(c)]; k < end; k++) {
          let j = U[SORTED(k)];
          if (j == i) { continue; }
          let d = V[POS(j)] - p;
          let r = length(d);
          if (r >= P.radius || r == 0.0) { continue; }
          let g = 1.0 - r / P.radius;
          let u = d / r;
          let approach = dot(vi - V[VEL(j)], u);
          if (approach <= 0.0) { continue; }
          let w = min(1.0, P.dt * g * P.viscosity) * 0.5;
          impulse += w * approach * u;
          total += w;
        }
      }
    }
    if (total > 0.0) { v -= impulse * ((1.0 - exp(-total)) / total); }
  }
  V[VELOUT(i)] = v;
}

@compute @workgroup_size(${WORKGROUP})
fn copyVel(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i < P.n) { V[VEL(i)] = V[VELOUT(i)]; }
}

@compute @workgroup_size(${WORKGROUP})
fn conduct(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.n) { return; }
  let i = U[SORTED(id.x)]; // in cell order, see CELL_ORDER
  let p = V[POS(i)];
  let t = F[TEMP(i)];
  var weight = 0.0;
  var heat = 0.0;
  let cx = cellX(p.x);
  let cy = cellY(p.y);
  let home = F[HOME(i)];
  if (crowdAt(cx, cy) > ${CROWD_MOST}u) { F[TEMPOUT(i)] = t; return; } // skipped where crowded, see CROWD
  for (var yy = max(cy - 1, 0); yy <= min(cy + 1, i32(P.rows) - 1); yy++) {
    for (var xx = max(cx - 1, 0); xx <= min(cx + 1, i32(P.cols) - 1); xx++) {
      let c = u32(xx) + u32(yy) * P.cols;
      let end = U[CELLSTART(c + 1u)];
      for (var k = U[CELLSTART(c)]; k < end; k++) {
        let j = U[SORTED(k)];
        if (j == i) { continue; }
        let r = length(V[POS(j)] - p);
        if (r >= P.radius) { continue; }
        var g = 1.0 - r / P.radius;
        // Heat crossing from one bottle to another goes through glass (simulation.js GLASS_CONDUCTION).
        let other = F[HOME(j)];
        if (home >= 0.0 && other >= 0.0 && other != home) { g *= GLASS; }
        weight += g;
        heat += g * F[TEMP(j)];
      }
    }
  }
  let around = select(t, heat / weight, weight > 0.0);
  F[TEMPOUT(i)] = t + P.conduction * (around - t) / heatCap(i); // Heat take: 1 with it off
}

@compute @workgroup_size(${WORKGROUP})
fn copyTemp(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i < P.n) { F[TEMP(i)] = F[TEMPOUT(i)]; }
}
`

const TOUCH_MODES = { push: 0, pull: 1, spin: 2, heat: 3, cool: 4 }
const PARAM_FLOATS = 76 // the Params struct, 76 fields, 304 bytes with its padding (a uniform's size is a multiple of 16)
// The most a relaxation pass may move a particle, in radii, whatever Reach says. The Jacobi
// solver resolves a packed cold pool only a few rows a pass, and moves of a whole radius let the
// floor compress and burst (the GPU's Reach default has been 0.5 since that was measured, 979 to
// 0 particles over 700 px/s) or, milder, settle into a honeycomb of rings in the coldest lava
// (Robert, 2026-11-01: "getting this weird emergent pattern... can we not add a guard for that to
// prevent it in code?"). His saved settings carried the CPU's Reach 1 onto the GPU once saves
// loaded after the backend was known, and the honeycomb followed within minutes.
const REACH_CAP = 0.5 // the honeycomb itself formed at 0.5 as well; see docs/decisions.md, 2026-11-01
const POWER_COLUMNS = 256
const MAX_ELEMENTS = 32
const ELEMENTS_AT = POWER_COLUMNS
const FLOW_AT = POWER_COLUMNS + MAX_ELEMENTS * 8
const FLOW_CELL = 24 // px between stirring samples
const MAX_FLOW_POINTS = 16384
const WORLD_FLOATS = FLOW_AT + MAX_FLOW_POINTS * 3 // vx, vy, override a point

export function isWebGpuAvailable () {
  return typeof navigator !== 'undefined' && !!navigator.gpu
}

// The device, once per page.
let devicePromise = null
export function getGpuDevice () {
  if (!devicePromise) {
    devicePromise = (async () => {
      if (!isWebGpuAvailable()) return null
      const adapter = await navigator.gpu.requestAdapter()
      if (!adapter) return null
      return adapter.requestDevice()
    })()
  }
  return devicePromise
}

export function createGpuSimulation ({ device, width: width0, height: height0, params, random = Math.random, onLost = null }) {
  // The browser can take the device away at any time (its GPU process restarts, the machine
  // sleeps, a driver resets): every call on it then fails, and a step kept running on it
  // threw "Instance dropped in popErrorScope" sixty times a second until the tab was closed
  // (Robert: "I experienced a crash on my mac"). Once lost, step does nothing and whoever
  // created the lamp is told once, with the browser's reason.
  let lost = null
  device.lost.then(info => {
    lost = info
    console.error('gpu device lost:', info.reason, info.message)
    if (onLost) onLost(info)
  })
  let width = width0
  let height = height0
  // Room for params.capacity particles if given (the lamp passes its GPU budget: the count follows
  // the window and can grow after the sim is made), else the count at creation.
  const capacity = Math.max(64, Math.ceil(Math.max(params.particleCount, params.capacity || 0) / WORKGROUP) * WORKGROUP)
  let alive = 0
  let time = 0
  let heaterTime = 0
  let frame = 0
  let touches = []
  let world = null // set by createGpuLamp: { elementCount, gridCols, gridRows, gridCell, lid }
  const impulse = [0, 0]
  const state = {
    x: new Float32Array(capacity),
    y: new Float32Array(capacity),
    temp: new Float32Array(capacity),
    p: new Float32Array(capacity),
    vx: new Float32Array(capacity),
    vy: new Float32Array(capacity),
    home: new Float32Array(capacity).fill(-1), // the bottle a particle was spawned in; the GPU keeps the live one
    id: new Int32Array(capacity)
  }
  for (let i = 0; i < capacity; i++) state.id[i] = i

  const module = device.createShaderModule({ code: SHADER })
  module.getCompilationInfo().then(info => { for (const m of info.messages) if (m.type === 'error') console.error(`gpu shader ${m.lineNum}:${m.linePos} ${m.message}`) })
  const entries = ['drift', 'clearCells', 'countCells', 'scan', 'scatter', 'density', 'relax', 'copyPos', 'kick', 'viscosity', 'copyVel', 'conduct', 'copyTemp']
  const layout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } }
    ]
  })
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] })
  const pipelines = {}
  for (const name of entries) pipelines[name] = device.createComputePipeline({ layout: pipelineLayout, compute: { module, entryPoint: name } })

  const storage = (size) => device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST })
  const vec2Bytes = capacity * 8
  const f32Bytes = capacity * 4
  let cell = Math.max(4, params.interactionRadius)
  // The grid covers the lamp and its bottles: from gridTop (the top of the highest bulb, 0 with
  // no bottles) to the bottom of the deepest pot. Clamping the hidden lava into the edge rows
  // instead would put a pot's thousands of particles in one row of cells.
  let gridTop = 0
  let gridBottom = height
  let cols = Math.ceil(width / cell) + 1
  let rows = Math.ceil((gridBottom - gridTop) / cell) + 1
  let cellCap = Math.max(cols * rows + 1, 64)
  const buffers = {
    params: device.createBuffer({ size: PARAM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    touches: device.createBuffer({ size: MAX_TOUCHES * 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    V: storage(6 * vec2Bytes), // pos, posOut, vel, velOut, px, delta
    F: storage(7 * f32Bytes), // temp, tempOut, press, pressNear, dens, home, place
    U: null, // cellOf, sorted, cellStart (sized with the grid)
    A: null, // cellCount, mean accumulator
    WLD: storage(WORLD_FLOATS * 4), // the lamp's world, see createGpuLamp
    BOT: storage(MAX_BOTTLES * BOTTLE_FLOATS * 4) // the bottles, see setBottles
  }
  const sizeGrid = () => { buffers.U = storage((2 * capacity + cellCap) * 4); buffers.A = storage((cellCap + 1) * 4) }
  sizeGrid()
  device.queue.writeBuffer(buffers.F, 5 * f32Bytes, new Float32Array(capacity).fill(-1)) // home: none
  // Layered: each particle's place on the colour gradient, by index (render/staticColors.js), -1 for none; kept here
  // too, so a change goes up as the run of slots it touched.
  const places = new Float32Array(capacity).fill(-1)
  device.queue.writeBuffer(buffers.F, 6 * f32Bytes, places)
  const sendPlaces = (lo, hi) => { if (hi > lo) device.queue.writeBuffer(buffers.F, 6 * f32Bytes + lo * 4, places, lo, hi - lo) }
  // Two sets of staging buffers for the readback: one may be mapped (being read) while the other
  // takes the next frame's copy, so the state the CPU sees is at most a frame old. With one set,
  // every frame while a map was pending went uncopied, and a harness stepping sixty frames in one
  // go then read the state from the first of them.
  const staging = [0, 1].map(() => ({ pos: device.createBuffer({ size: vec2Bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), temp: device.createBuffer({ size: f32Bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), press: device.createBuffer({ size: f32Bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), vel: device.createBuffer({ size: vec2Bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), busy: false }))
  let bindGroup = makeBindGroup()
  function makeBindGroup () {
    const order = ['params', 'touches', 'V', 'F', 'U', 'A', 'WLD', 'BOT']
    return device.createBindGroup({ layout, entries: order.map((name, binding) => ({ binding, resource: { buffer: buffers[name] } })) })
  }
  function layoutGrid () {
    cols = Math.ceil(width / cell) + 1
    rows = Math.ceil((gridBottom - gridTop) / cell) + 1
    const needed = cols * rows + 1
    if (needed > cellCap) {
      cellCap = needed
      buffers.U.destroy()
      buffers.A.destroy()
      sizeGrid()
      bindGroup = makeBindGroup()
    }
  }
  function fitGrid () {
    const want = Math.max(4, params.interactionRadius)
    if (want === cell) return
    cell = want
    layoutGrid()
  }

  // The bottles, from simulation.js's lists (bottles() and floorBottles()): the ceiling's then
  // the floor's, as a table the shader reads (see BOTTLE_FLOATS). The floor's pots are also where
  // the reserve spawns, and how much of it there is.
  let ceiling = []
  let floor = []
  let reserve = 0 // particles the pots hold between them, on top of params.particleCount
  const areaOf = b => {
    let sum = 0
    const n = 72
    for (let k = 0; k < n; k++) { const rr = b.radiusAt(k / n * Math.PI * 2); sum += rr * rr }
    return Math.PI * sum / n + 2 * b.w * Math.abs(b.neckEnd - b.lineY)
  }
  function setBottles (ceilingList, floorList) {
    ceiling = (ceilingList || []).slice(0, MAX_BOTTLES)
    floor = (floorList || []).slice(0, MAX_BOTTLES - ceiling.length)
    const table = new Float32Array(MAX_BOTTLES * BOTTLE_FLOATS)
    let top = 0
    let bottom = height
    ceiling.concat(floor).forEach((b, n) => {
      const o = n * BOTTLE_FLOATS
      table[o] = b.cx; table[o + 1] = b.lineY; table[o + 2] = b.dir; table[o + 3] = b.w; table[o + 4] = b.rm; table[o + 5] = b.rs
      table[o + 6] = b.yf; table[o + 7] = b.neckEnd; table[o + 8] = b.cy; table[o + 9] = b.R; table[o + 10] = b.reach
      for (let k = 0; k < OUTLINE_POINTS; k++) table[o + 16 + k] = b.radiusAt(k / OUTLINE_POINTS * Math.PI * 2)
      table.set(b.outline.subarray(0, OUTLINE_POINTS * 2), o + 16 + OUTLINE_POINTS)
      if (b.dir < 0) top = Math.min(top, b.cy - b.reach); else bottom = Math.max(bottom, b.cy + b.reach)
    })
    device.queue.writeBuffer(buffers.BOT, 0, table)
    let area = 0
    for (const b of floor) area += areaOf(b) * (b.cx <= 0 || b.cx >= width ? 0.5 : 1)
    reserve = Math.round(area / (params.spawnArea || 400))
    if (top !== gridTop || bottom !== gridBottom) { gridTop = top; gridBottom = bottom; layoutGrid() }
  }

  // The lava arrives as a warm slab on the floor, as simulation.js spawns it, with the pots'
  // worth inside the pots first (a pot picked by area, a point picked uniformly inside it).
  function fill (target) {
    target = Math.min(capacity, target)
    if (target <= alive) { alive = target; return }
    const spawnArea = params.spawnArea || 400
    const hidden = Math.max(0, Math.min(target, reserve) - alive)
    const depth = Math.max(0, spawnArea * (target - Math.min(target, reserve)) / width)
    const xs = new Float32Array(2 * capacity)
    const ts = new Float32Array(capacity)
    const homes = new Float32Array(capacity).fill(-1)
    for (let i = 0; i < alive; i++) { xs[2 * i] = state.x[i]; xs[2 * i + 1] = state.y[i]; ts[i] = state.temp[i]; homes[i] = state.home[i] }
    const areas = floor.map(areaOf)
    const total = areas.reduce((a, b) => a + b, 0)
    const s = Math.sqrt(spawnArea / 0.866)
    const cols = Math.max(1, Math.floor(width / s))
    for (let i = alive; i < target; i++) {
      // The hexagonal lattice of simulation.js's spawn, the same two draws, so a seed gives both
      // the same slab; the slab starts settled instead of jumping.
      const slot = Math.max(0, i - alive - hidden)
      const row = Math.floor(slot / cols)
      const col = slot % cols
      let x = ((col + 0.5 + 0.5 * (row & 1)) * (width / cols) + (random() - 0.5) * 0.2 * s + width) % width
      let y = height - (row + 0.5) * s * 0.866 + (random() - 0.5) * 0.2 * s
      if (i - alive < hidden && floor.length) {
        let pick = random() * total
        let k = floor.length - 1
        for (let j = 0; j < floor.length; j++) { pick -= areas[j]; if (pick <= 0) { k = j; break } }
        const b = floor[k]
        const bulb = areas[k] - 2 * b.w * Math.abs(b.neckEnd - b.lineY)
        for (let tries = 0; tries < 50; tries++) {
          let px, py
          if (random() * areas[k] < bulb) {
            px = b.cx + (random() * 2 - 1) * b.reach
            py = b.cy + (random() * 2 - 1) * b.reach
            const rr = b.radiusAt(Math.atan2(py - b.cy, px - b.cx))
            if ((px - b.cx) ** 2 + (py - b.cy) ** 2 > rr * rr) continue
          } else {
            px = b.cx + (random() * 2 - 1) * b.w
            py = b.lineY + random() * (b.neckEnd - b.lineY)
          }
          if (px < 0 || px > width) continue
          x = px; y = py
          homes[i] = ceiling.length + k
          break
        }
      }
      xs[2 * i] = x; xs[2 * i + 1] = y
      ts[i] = 0.8 * params.gravity
      state.x[i] = x; state.y[i] = y; state.temp[i] = ts[i]; state.home[i] = homes[i]
    }
    places.fill(-1, alive, target) // a slot born again is no one's place yet
    sendPlaces(alive, target)
    alive = target
    device.queue.writeBuffer(buffers.V, 0, xs) // pos
    device.queue.writeBuffer(buffers.V, 4 * vec2Bytes, xs) // px
    device.queue.writeBuffer(buffers.V, 2 * vec2Bytes, new Float32Array(2 * capacity)) // vel
    device.queue.writeBuffer(buffers.F, 0, ts) // temp
    device.queue.writeBuffer(buffers.F, 5 * f32Bytes, homes) // home
  }

  const paramData = new ArrayBuffer(PARAM_FLOATS * 4)
  const pu = new Uint32Array(paramData)
  const pf = new Float32Array(paramData)
  const touchData = new ArrayBuffer(MAX_TOUCHES * 32)
  const tf = new Float32Array(touchData)
  const tu = new Uint32Array(touchData)

  function writeParams (dt) {
    const { interactionRadius, stiffness, stiffnessNear, restDensity, maxTemp, gravity, particleSize, conduction = 0.02, wobble = 0, wobbleKick = 1, wobbleMax = 2, viscosity = 0, reach = Infinity, kickBelow = 0, wallPush = 0, share = 0.1, heater = true, touchHeat = 12, touchRadius = 0 } = params
    pu[0] = alive; pu[1] = cols; pu[2] = rows; pu[3] = frame
    pf[4] = width; pf[5] = height; pf[6] = interactionRadius; pf[7] = cell
    pf[8] = dt; pf[9] = stiffness; pf[10] = stiffnessNear; pf[11] = restDensity
    pf[12] = maxTemp; pf[13] = gravity; pf[14] = particleSize; pf[15] = conduction
    pf[16] = wobble; pf[17] = wobbleKick * Math.min(1, time); pf[18] = wobbleMax; pf[19] = viscosity // the kick over the first second, so the spawn's settling is not thrown into velocity
    pf[20] = Math.min(REACH_CAP, Number.isFinite(reach) ? reach : 1e9); pf[21] = kickBelow; pf[22] = wallPush; pf[23] = share
    pf[24] = heater ? 1 : 0; pf[25] = Math.min(1, heaterTime / 2); pf[26] = touchHeat
    pf[27] = touchRadius > 0 ? touchRadius : Math.max(80, 0.12 * Math.min(width, height))
    pf[28] = height / 1000 // cooling scale, heat.js REFERENCE_HEIGHT
    pu[29] = Math.min(MAX_TOUCHES, touches.length)
    pu[30] = capacity
    pu[31] = cellCap
    pf[32] = params.jacobi ?? 0.5 // the relaxation move scale per pass; see settle in step
    pf[33] = params.kickSmooth ?? 1
    pf[34] = world ? 1 : 0
    pu[35] = world ? world.elementCount : 0
    pu[36] = world ? world.gridCols : 0
    pu[37] = world ? world.gridRows : 0
    pf[38] = world ? world.gridCell : 1
    pf[39] = impulse[0]; pf[40] = impulse[1]
    pu[41] = ELEMENTS_AT
    pu[42] = FLOW_AT
    pu[43] = ceiling.length
    pu[44] = floor.length
    pf[45] = RELAX_CAP
    pf[46] = gridTop
    pf[47] = STIR_OVERRIDE.finger
    pf[48] = params.liftCap > 0 ? params.liftCap : 10
    pf[49] = params.damp ?? 0.25 // what is left of a relaxation move that reverses the last one; see relax
    pf[50] = params.wallNear ?? 0; pf[51] = params.wallPull ?? 0 // the glass as particles; see wallLattice
    pf[52] = params.touchStrength ?? 1
    pf[53] = world && world.lid >= 0 ? ceiling.length + world.lid : -1
    const plume = world && world.plume
    pf[54] = plume ? plume.x : 0; pf[55] = plume ? plume.width : 1; pf[56] = plume ? plume.reach : 1; pf[57] = plume ? plume.heat : 0; pf[58] = plume ? plume.push : 0
    pf[59] = params.ceilingCool ?? 1
    pf[60] = params.minTemp ?? 0
    pf[61] = params.lidFlap ? params.lidFlap.edge : 0; pf[62] = params.lidFlap ? params.lidFlap.side : 0
    pf[63] = plume && plume.tilt ? plume.tilt : 0
    pf[64] = params.layered > 0 ? params.layered : 0
    pf[65] = params.layerCenter ?? 0.5; pf[66] = params.layerCurve ?? 1; pf[67] = params.layerBands ?? 0; pf[68] = params.layerReverse ? 1 : 0
    pf[69] = params.densityMass > 0 ? params.densityMass : 0; pf[70] = params.densityHeat > 0 ? params.densityHeat : 0; pf[71] = params.densityCling > 0 ? params.densityCling : 0
    const tilted = Number.isFinite(params.downX) && Number.isFinite(params.downY) && (params.downX !== 0 || params.downY !== 1)
    pf[72] = tilted ? params.downX : 0; pf[73] = tilted ? params.downY : 1; pf[74] = tilted ? 1 : 0; pf[75] = 0
    impulse[0] = 0; impulse[1] = 0
    device.queue.writeBuffer(buffers.params, 0, paramData)
    // Each touch's own radius, heat and strength, the lamp's (pf[26], pf[27], pf[52], the very
    // values the shader read for every touch before) for a touch without them.
    for (let k = 0; k < MAX_TOUCHES; k++) {
      const t = touches[k]
      const o = k * 8
      tf[o] = t ? t.x : 0; tf[o + 1] = t ? t.y : 0; tf[o + 2] = t ? t.vx || 0 : 0; tf[o + 3] = t ? t.vy || 0 : 0
      tu[o + 4] = t ? (TOUCH_MODES[t.mode] ?? 0) + (t.flat ? 8 : 0) : 0 // a flat touch in bit 3
      tf[o + 5] = t && t.radius > 0 ? t.radius : pf[27]
      tf[o + 6] = t && t.heat != null ? t.heat : pf[26]
      tf[o + 7] = t && t.strength != null ? t.strength : pf[52]
    }
    device.queue.writeBuffer(buffers.touches, 0, touchData)
  }

  let warned = false
  let reads = 0 // readbacks landed, for debugging
  let lastMoved = [] // the slots the last carry moved a particle into (see carry)
  let carried = 0 // carries made (see carry): a readback copied before the last one is of the old lamp and is dropped
  async function readBack (set) {
    set.busy = true
    const gen = carried
    try {
      await Promise.all([set.pos.mapAsync(GPUMapMode.READ), set.temp.mapAsync(GPUMapMode.READ), set.press.mapAsync(GPUMapMode.READ), set.vel.mapAsync(GPUMapMode.READ)])
      const xy = new Float32Array(set.pos.getMappedRange())
      const t = new Float32Array(set.temp.getMappedRange())
      const pr = new Float32Array(set.press.getMappedRange())
      const v = new Float32Array(set.vel.getMappedRange())
      const n = gen === carried ? alive : 0
      for (let i = 0; i < n; i++) { state.x[i] = xy[2 * i]; state.y[i] = xy[2 * i + 1]; state.vx[i] = v[2 * i]; state.vy[i] = v[2 * i + 1] }
      if (n) { state.temp.set(t.subarray(0, n)); state.p.set(pr.subarray(0, n)) }
      set.pos.unmap(); set.temp.unmap(); set.press.unmap(); set.vel.unmap()
      if (n) reads++
    } catch (err) {
      if (!warned && !lost) { warned = true; console.warn('gpu readback', err) } // a destroyed lamp's last readback is no news
    }
    set.busy = false
  }

  function step (dt) {
    if (lost) return
    const target = Math.min(capacity, Math.trunc(params.particleCount) + reserve)
    if (target !== alive) fill(target)
    fitGrid()
    if (params.heater !== false) heaterTime += dt
    frame++
    writeParams(dt)
    // Settle counts full relaxation passes; the GPU runs each as two half moves (Jacobi factor
    // 0.5), which measured against the sequential CPU solver on a cold pool over ten seconds:
    // CPU pool top 839 px, density 24.8; GPU at one full Jacobi move 618 and 27.3 (a spray); at two
    // half moves 825 and 22.7; at three third moves 846 and 21.9.
    const settle = 2 * Math.max(1, Math.round(params.settle || 1))
    const groups = Math.ceil(alive / WORKGROUP)
    const cellGroups = Math.ceil((cols * rows) / WORKGROUP)
    const encoder = device.createCommandEncoder()
    const run = (name, count) => {
      const pass = encoder.beginComputePass()
      pass.setPipeline(pipelines[name])
      pass.setBindGroup(0, bindGroup)
      pass.dispatchWorkgroups(count)
      pass.end()
    }
    run('drift', groups)
    run('clearCells', cellGroups)
    run('countCells', groups)
    run('scan', 1)
    run('scatter', groups)
    for (let pass = 0; pass < settle; pass++) {
      run('density', groups)
      run('relax', groups)
      run('copyPos', groups)
    }
    run('kick', groups)
    run('viscosity', groups)
    run('copyVel', groups)
    run('conduct', groups)
    run('copyTemp', groups)
    const set = staging.find(s => !s.busy)
    if (set) {
      encoder.copyBufferToBuffer(buffers.V, 0, set.pos, 0, vec2Bytes)
      encoder.copyBufferToBuffer(buffers.F, 0, set.temp, 0, f32Bytes)
      encoder.copyBufferToBuffer(buffers.F, 2 * f32Bytes, set.press, 0, f32Bytes)
      encoder.copyBufferToBuffer(buffers.V, 2 * vec2Bytes, set.vel, 0, vec2Bytes)
    }
    device.pushErrorScope('validation')
    device.queue.submit([encoder.finish()])
    device.popErrorScope().then(e => { if (e && !warned) { warned = true; console.error('gpu validation', e.message) } }).catch(() => {}) // rejects once the device is lost
    if (set) readBack(set)
    time += dt
  }

  return {
    step,
    state,
    get count () { return alive },
    setTouches (list) { touches = list || [] },
    // Layered: places on the colour gradient by index (render/staticColors.js take), reset forgetting the old.
    setPlaces ({ keys, values, reset }) {
      if (reset) places.fill(-1)
      let lo = reset ? 0 : capacity
      let hi = reset ? capacity : 0
      for (let k = 0; k < keys.length; k++) {
        const key = keys[k]
        if (key >= capacity) continue
        places[key] = values[k]
        if (key < lo) lo = key
        if (key + 1 > hi) hi = key + 1
      }
      sendPlaces(lo, hi)
    },
    push (fx, fy) { impulse[0] += fx; impulse[1] += fy },
    // The world's samples for the next step: power columns, elements, flow grid (Float32Array).
    setWorld (floats, info) { world = info; device.queue.writeBuffer(buffers.WLD, 0, floats) },
    resize (w, h) { width = w; height = h; if (!floor.length) gridBottom = h; layoutGrid() },
    setBottles,
    get reserve () { return reserve },
    // Everything at rest: temperature, velocity, the kick's previous position and the damping's
    // last move all zeroed, so a still test starts from a lava with nothing in it but position
    // (Robert, 2026-11-02: "start with a non-moving lava and then zero out everything's temp,
    // velocity, momentum, etc"). The next readback brings the zeros into state.
    calm () {
      const zeros2 = new Float32Array(2 * capacity)
      device.queue.writeBuffer(buffers.F, 0, new Float32Array(2 * capacity)) // temp, tempOut
      device.queue.writeBuffer(buffers.V, 2 * vec2Bytes, zeros2) // vel, velOut (two vec2 arrays)
      device.queue.writeBuffer(buffers.V, 5 * vec2Bytes, new Float32Array(2 * capacity).subarray(0, 2 * capacity)) // delta
      const xs = new Float32Array(2 * capacity)
      for (let i = 0; i < alive; i++) { xs[2 * i] = state.x[i]; xs[2 * i + 1] = state.y[i] }
      device.queue.writeBuffer(buffers.V, 4 * vec2Bytes, xs) // px = pos, so the kick sees no move
      state.temp.fill(0); state.vx.fill(0); state.vy.fill(0)
    },
    // Move every particle by fn(x, y) (the lamp turning with the phone), from the last readback.
    transform (fn) { carried++; const xs = new Float32Array(2 * capacity); for (let i = 0; i < alive; i++) { const [nx, ny] = fn(state.x[i], state.y[i]); state.x[i] = nx; state.y[i] = ny; xs[2 * i] = nx; xs[2 * i + 1] = ny } device.queue.writeBuffer(buffers.V, 0, xs); device.queue.writeBuffer(buffers.V, 4 * vec2Bytes, xs) },
    // Carry the lava to a new size or frame (simulation.js carry, carry.js), from the last readback: from and to are
    // the lamp's bottle lists before and after (createGpuLamp has them from its shell). With refill the count is
    // brought to the new target by copying lava beside random particles, or by dropping the last slots as fill does
    // (the slots are the particles' identity here: Static colors and the streamers know them by index).
    carry (w, h, { map, heat = 1, refill = false, from, to }) {
      carried++
      const reserveBefore = reserve
      width = w; height = h
      if (!floor.length) gridBottom = h
      layoutGrid()
      setBottles(to.ceiling, to.floor)
      const out = [0, 0]
      const turnsFrame = map.b !== 0 || map.d !== 0
      for (let i = 0; i < alive; i++) {
        carryPoint(state.x[i], state.y[i], from, to, map, out)
        state.x[i] = out[0]; state.y[i] = out[1]
        if (heat !== 1 && heat > 0) state.temp[i] *= heat
        if (turnsFrame) { const vx = state.vx[i]; state.vx[i] = map.a * vx + map.b * state.vy[i]; state.vy[i] = map.d * vx + map.e * state.vy[i] }
      }
      // The count met at once, the pots and the open lamp each to their share (carry.js refill). Fewer: the last slot
      // moved into each one taken away (dropping the last slots took the spawn's slab, the visible pool, and left the
      // pots packed); a moved slot is a new particle to Static colors (moved, for the renderer).
      let target = alive
      if (refill) target = Math.min(capacity, Math.trunc(params.particleCount) + reserve)
      const moved = []
      const before = alive
      if (target !== alive && alive > 0) {
        const s = Math.sqrt((params.spawnArea || 400) / 0.866) * 0.3
        alive = refillCount({
          alive,
          target,
          isPot: i => state.y[i] > height,
          potRatio: reserveBefore > 0 ? reserve / reserveBefore : 1,
          remove: j => {
            const last = alive - 1
            alive--
            if (j === last) return
            state.x[j] = state.x[last]; state.y[j] = state.y[last]; state.temp[j] = state.temp[last]
            state.vx[j] = state.vx[last]; state.vy[j] = state.vy[last]
            places[j] = -1
            moved.push(j)
          },
          copy: (i, j) => {
            state.x[i] = Math.max(0, Math.min(width, state.x[j] + (Math.random() - 0.5) * s))
            state.y[i] = state.y[j] + (Math.random() - 0.5) * s
            state.temp[i] = state.temp[j]; state.vx[i] = state.vx[j]; state.vy[i] = state.vy[j]
            places[i] = -1
          }
        })
        target = alive
        sendPlaces(0, Math.max(before, alive))
      }
      // Every particle's bottle from where it now is (the card keeps the live one, which a readback does not bring):
      // past the floor, the nearest pot; above the ceiling, the nearest bottle; else none.
      const n = Math.max(alive, target)
      const homes = new Float32Array(n)
      for (let i = 0; i < n; i++) {
        const list = state.y[i] > height ? to.floor : state.y[i] < 0 ? to.ceiling : null
        let home = -1
        if (list && list.length) {
          let k = 0
          for (let q = 1; q < list.length; q++) if (Math.abs(state.x[i] - list[q].cx) < Math.abs(state.x[i] - list[k].cx)) k = q
          home = list === to.floor ? to.ceiling.length + k : k
        }
        homes[i] = home
        state.home[i] = home
      }
      lastMoved = moved
      const xs = new Float32Array(2 * n)
      const vs = new Float32Array(2 * n)
      const ts = new Float32Array(n)
      for (let i = 0; i < n; i++) { xs[2 * i] = state.x[i]; xs[2 * i + 1] = state.y[i]; vs[2 * i] = state.vx[i]; vs[2 * i + 1] = state.vy[i]; ts[i] = state.temp[i] }
      device.queue.writeBuffer(buffers.V, 0, xs) // pos
      device.queue.writeBuffer(buffers.V, 4 * vec2Bytes, xs) // px
      device.queue.writeBuffer(buffers.V, 2 * vec2Bytes, vs) // vel
      device.queue.writeBuffer(buffers.F, 0, ts) // temp
      device.queue.writeBuffer(buffers.F, f32Bytes, ts) // tempOut
      device.queue.writeBuffer(buffers.F, 5 * f32Bytes, homes) // home
      alive = target
    },
    get moved () { return lastMoved },
    get width () { return width },
    get height () { return height },
    // Finished with the GPU work queued so far (for timing).
    settled () { return device.queue.onSubmittedWorkDone() },
    // Read a buffer straight back, for poking from the console.
    async probe (buffer, offsetFloats = 0, floats = 8) {
      const src = buffers[buffer]
      const staging = device.createBuffer({ size: floats * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
      const enc = device.createCommandEncoder()
      enc.copyBufferToBuffer(src, offsetFloats * 4, staging, 0, floats * 4)
      device.queue.submit([enc.finish()])
      await staging.mapAsync(GPUMapMode.READ)
      const out = Array.from(new Float32Array(staging.getMappedRange()))
      staging.unmap(); staging.destroy()
      return out
    },
    debug () { return { warned, reads, alive, capacity } },
    endWarmup () { heaterTime = Math.max(heaterTime, 2) }, // the floor's heat front done (simulation.js endWarmup)
    // Finished with: the buffers given back to the device and no more steps, for a lamp started over
    // in place (app.js restart). A readback in flight rejects and is swallowed as a lost device's is.
    destroy () {
      lost = lost || { reason: 'destroyed' }
      for (const b of Object.values(buffers)) if (b) b.destroy()
      for (const set of staging) { set.pos.destroy(); set.temp.destroy(); set.press.destroy(); set.vel.destroy() }
    },
    gpu: true
  }
}

// The lamp on the GPU: the particles in createGpuSimulation, the world (the heater's front and
// its elements and heat spots, the convection roll, the eddies) in a simulation.js with no
// particles, stepped alongside and sampled onto the GPU each frame: the heater's power per
// column of the floor, the lit elements, and the stirring on a grid FLOW_CELL px apart. The
// shell also lays out the bottles and pots, which go up as a table whenever they change (a
// resize, the Bottles knob); the shell itself holds no lava (worldOnly), so its reservoirs do not
// fill with CPU particles.
export function createGpuLamp ({ device, width, height, params, onLost }) {
  const shellParams = new Proxy(params, { get (t, k) { if (k === 'particleCount') return 0; if (k === 'worldOnly') return true; return t[k] } })
  const shell = createSimulation({ width, height, params: shellParams })
  const gpu = createGpuSimulation({ device, width, height, params, onLost })
  const floats = new Float32Array(WORLD_FLOATS)
  let bottlesSeen = null
  let potsSeen = null
  const grid = { floats, at: FLOW_AT, stride: 3, cols: 0, rows: 0, cell: FLOW_CELL } // the last stirring sampled, for a view to read (render/dyeField.js)
  function sample () {
    const w = gpu.width
    const h = gpu.height
    const bottles = shell.bottles()
    const pots = shell.floorBottles()
    if (bottles !== bottlesSeen || pots !== potsSeen) { bottlesSeen = bottles; potsSeen = pots; gpu.setBottles(bottles, pots) }
    for (let c = 0; c < POWER_COLUMNS; c++) floats[c] = shell.heaterAt((c + 0.5) / POWER_COLUMNS * w)
    const elements = shell.heaterElements()
    let n = 0
    for (const el of elements) {
      if (n >= MAX_ELEMENTS || !(el.glow > 0) || !(el.heat > 0)) continue
      const o = ELEMENTS_AT + n * 8
      floats[o] = el.x; floats[o + 1] = el.radius; floats[o + 2] = el.halfWidth; floats[o + 3] = el.heat * el.glow
      floats[o + 4] = el.pot >= 0 ? bottles.length + el.pot : -1 // HOME counts the ceiling bottles first
      floats[o + 5] = el.capTemp || 0 // a lidded or opened pot heats its lava to this temperature at most
      floats[o + 6] = el.mode === 'blast' && el.tilt ? el.tilt : 0 // a tool's tilt across the cup (simulation.js dropOpts), 0 as tuned
      floats[o + 7] = el.mode === 'blast' && el.potOnly ? 1 : 0 // a tool's instant blast: its own pot's lava only
      n++
    }
    let gridCols = Math.floor(w / FLOW_CELL) + 2
    let gridRows = Math.floor(h / FLOW_CELL) + 2
    let gridCell = FLOW_CELL
    while (gridCols * gridRows > MAX_FLOW_POINTS) { gridCell *= 1.5; gridCols = Math.floor(w / gridCell) + 2; gridRows = Math.floor(h / gridCell) + 2 }
    const stirring = (params.stir || 0) !== 0 || (params.turbulence || 0) !== 0
    for (let gy = 0; gy < gridRows; gy++) {
      for (let gx = 0; gx < gridCols; gx++) {
        const o = FLOW_AT + (gx + gy * gridCols) * 3
        if (stirring) { const [vx, vy] = shell.flowAt(gx * gridCell, gy * gridCell); floats[o] = vx; floats[o + 1] = vy; floats[o + 2] = shell.overrideAt(gx * gridCell, gy * gridCell) } else { floats[o] = 0; floats[o + 1] = 0; floats[o + 2] = 0 }
      }
    }
    gpu.setWorld(floats, { elementCount: n, gridCols, gridRows, gridCell, lid: shell.lid, plume: shell.plume })
    grid.cols = gridCols; grid.rows = gridRows; grid.cell = gridCell
  }
  // The fingers act on the GPU side, so the shell steps and is sampled without them (they would
  // land twice through the flow grid); they are given back to it after, so the flow field drawn
  // from shell.flowAt shows them, as the CPU lamp's does.
  let fingers = []
  return {
    step (dt) {
      shell.setTouches([])
      shell.step(dt)
      sample()
      gpu.step(dt)
      shell.setTouches(fingers)
    },
    resize (w, h) { shell.resize(w, h); gpu.resize(w, h) },
    // The lamp carried to a new size or frame (simulation.js carry): the shell's world (eddies, pulses, bottles laid
    // out again) and then the lava on the card, from the shell's bottles before and after.
    carry (w, h, { map = null, heat = 1, refill = false } = {}) {
      map = map || stretchMap(gpu.width, gpu.height, w, h)
      const from = { width: gpu.width, height: gpu.height, floor: shell.floorBottles(), ceiling: shell.bottles() }
      shell.carry(w, h, { map, heat: 1, refill: false })
      const to = { width: w, height: h, floor: shell.floorBottles(), ceiling: shell.bottles() }
      bottlesSeen = to.ceiling; potsSeen = to.floor
      gpu.carry(w, h, { map, heat, refill, from, to })
    },
    push: gpu.push,
    setTouches (list) { fingers = list || []; gpu.setTouches(fingers) },
    setPlaces: gpu.setPlaces,
    transform: gpu.transform,
    flowAt: shell.flowAt,
    // The stirring as the step just sampled it onto the GPU, the samples at gx * cell, gy * cell (vx, vy, override): the
    // Dyed fluid view reads it here rather than calling flowAt a few thousand times more a frame. Read only.
    flowGrid: () => grid,
    heaterAt: shell.heaterAt,
    heaterElements: shell.heaterElements,
    lightElement: shell.lightElement,
    spawnEddy: shell.spawnEddy,
    endWarmup () { shell.endWarmup(); gpu.endWarmup() },
    pulseWave: shell.pulseWave,
    splat: shell.splat,
    flipEddies: shell.flipEddies,
    ventPot: shell.ventPot,
    retirePot: shell.retirePot,
    chargePot: shell.chargePot,
    dropPot: shell.dropPot,
    ceilingAt: shell.ceilingAt,
    floorAt: shell.floorAt,
    bottles: shell.bottles,
    floorBottles: shell.floorBottles,
    core: gpu, // the particle simulation itself, for poking from the console
    get eddies () { return shell.eddies },
    get drifting () { return shell.drifting },
    get lid () { return shell.lid },
    get state () { return gpu.state },
    get count () { return gpu.count },
    get width () { return gpu.width },
    get height () { return gpu.height },
    get reads () { return gpu.debug().reads },
    get moved () { return gpu.moved }, // the slots the last carry moved another particle into // readbacks landed: the page smooths between them (app.js)
    destroy: gpu.destroy,
    gpu: true
  }
}
