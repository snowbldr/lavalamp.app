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
//   - The grid (pots.js layoutGrid) fires in groups instead (see the firing in createSim): a pot and
//     its neighbours on a normal lit together, and the ceiling's bottles chilled the same way. Only
//     the lit heaters and chillers go to the GPU, and the floor's and ceiling's glass test only the
//     mouths near a particle, so dozens of pots cost about what ten did.
//   - The honeycombs (hex.js, patterns.js; Robert: "no more pots and bottles. geating honeycomb and
//     cooling honeycomb"): the floor and the ceiling each one tiling of hexagonal cells, every cell a
//     pot (containHex, the cell's glass, the same heat and HOME), lit from a Pattern or fire() (the
//     honeycombs' firing in createSim). The pots stay behind the Floor select.
// Not carried: the eddies and drifters (the 2D lamp's Turbulence), the music, the lids.
//
// FLIP N RELAX (Robert: "is FLIP way faster? Do we just need to do it?" then "could we build a
// hybrid? we call it FLIP N RELAX"), a second Sim beside Relax. FLIP alone simulates water: no surface
// tension, and the lamp's character (sticky blobs, pinching, streamers, droplets chopped off by the
// finger) lives in the relaxation's near pressure, at the surface. Inside the pool and the big blobs,
// most of the particles, the relaxation's six neighbour walks a step do nothing but hold the packing.
// So a grid does the bulk and the relaxation keeps the surface:
//   - A MAC grid on the neighbour grid's own cells (a radius, 2.45 spacings): every particle splats
//     its velocity (after the drift's buoyancy, fingers kept apart) to the faces and its weight and
//     heat to the cells, trilinear, in fixed point atomics (pilot one's p2g).
//   - Cells: solid outside the walls and past the floor and the ceiling but not in a pot (once), lava
//     over liquid of the rest density, empty under (the free surface). A lava cell is full over
//     fullFrac; solid counts as full, so the glass and the floor do not make a band (the glass
//     particles stand in for the missing neighbours there, as they do in Relax).
//   - The bulk: particles not in a pot whose cell has every cell within Band cells full. They skip
//     the density, relax, kick and viscosity walks; the band (the rest) runs them as in Relax,
//     reading the bulk's density and pressures from the cells' weight.
//   - The pressure: divergence less Packing's share of the cell's density error (both ways in the
//     bulk, outward only at the edge), red black Gauss Seidel over relaxed, warm started, the free
//     surface at q = 0, solids closed; then the faces projected.
//   - Grid to the bulk: the FLIP / PIC blend (PIC is the bulk's viscosity), the step's move redone
//     at that velocity; heat conducted toward the cells' (Robert's heat grid on equal particles, the
//     grid's wider reach scaled by gridConduct).
// The bulk is held at Relax's own packing (HYBRID_DEFAULTS restCell), so the seam between the two
// is not a step in density.
//
// The fast grid (Robert: "It's definitely faster, but I feel like we're just scratching the surface
// here"). Measured first, by the timestamps at 189k particles: the grid (splat, solve, read back) was
// about 1 ms of the pilot's 7.3, the band's six neighbour walks about 5.7. So the band's walks are what
// it cuts: g2p lists the band particles, nbrBuild walks the cells once for each and lists its
// neighbours (within List reach radii), and the density, relax, kick and viscosity passes read the list.
// Steps 7.35 to 5.12 ms (Relax 10.88), the lava's numbers as the pilot's. Tried first and rejected,
// by the number: a thinner band (Band by reach) alone saved nothing (the bulk 47% to 64%, the step
// 7.4 to 7.6 ms): a workgroup of sorted particles at the surface costs as much with a few band
// particles in it as with all; and the sweeps in tiles of workgroup memory (see gridNodes).
// Two knobs raise the bulk further: Band by reach (the band from the particle itself, fractions of a
// cell) and Pot bulk (the pots' deep lava); with both the step is 4.44 ms. ?fastGrid=0 is the pilot.
//
// The band's walks, cheaper (Robert: "work on teh surface zone's neighbour walk"). By the profiler at
// 191k, a step's band was the list's build 0.46, two densities 0.59, two relaxes 0.79, the kick 0.33
// and the viscosity 0.46 ms (medians), about 2.7 of a 5 ms step, linear in the band's count. Kept:
// Fused (the first density summed while the list is built: the build already measures every pair, in
// the walk's order, so the sums are the density pass's own; one walk fewer) and List reach 1 (was
// 1.05 radii: lists 57 long against 65, MAXN 96 and the list's room half the particles, 37 against
// 52 MB at 191k). Step, least of 4 alternating rounds: 157k 4.72 to 4.16 ms, 191k 5.25 to 4.70, 246k
// 6.90 to 6.05; the lava's numbers as before. Off by default, a retune: One walk (the kick and the
// viscosity in one walk, 4 to 5% more, more small pieces off a slice) and Band iterations 1 (a
// third more off the step, a softer surface: more free pieces). Tried and dropped, no gain by the
// number: the band's passes sized by an indirect dispatch (the early returns cost nothing measurable)
// and a neighbour's two pressures read as one pair.
//
// Merge (variable size particles, see mergeCells): off by default. It keeps the lava's mass and heat
// to the particle and the chopping (a slice left 50 and 35 small pieces at 0.3 and 1.5 s), and cuts
// the live particles 14 to 24%, but the step is no faster by the measure (189k: 4.91 against 5.03 ms
// in one quiet round, noise either way on a busy GPU): the cost is the band's walks, which merging
// the deep bulk does not touch, and the draw's splat does the same work over a wider footprint.
//
// Calm merge (calmCells, mergeCalm; off by default) and Deep tier: toward 90% fewer particles (Robert:
// "try to aim for 90% less particles?"). The band itself merges where the lava is calm, the pots' lava
// too, ahead of the pointer everything splits, and with Deep tier a cell deep in the bulk is one particle.
// Measured (FLIP N RELAX, 2560x1294, seed 1, Calm speed and shear 6, Merge and Deep tier on): live
// particles 156k to 60 to 62k, 194k to 70 to 73k, 247k to 63 to 71k (61 to 75% fewer); the step 4.0 to
// 4.2 against 3.0 ms, 4.6 to 4.8 against 3.4 to 3.6, 5.0 to 5.3 against 3.4 to 3.8. Mass exact, heat to
// 4 in ten million with the heating off. Against it: the merged surface is lumpy where it is coarse, the
// units beside merged ones move 1.5 to 4 times as much a step, and the lamp runs colder (mean
// temperature 125 against 150, seed 1), its cause not found. The rest of the way to 90% is the lava that
// moves: a rising column or a sheared pool stays fine, and merging it is a look Robert has to judge.

import { POT_WGSL, potTable, MAX_POTS, POT_FLOATS, inPot, potExtent } from './pots.js'
import { HEX_WGSL, hexTable, inCell } from './hex.js'
import { patternCells, patternWait, clusterOf } from './patterns.js'
import { SPACING } from './geometry.js'
import { computePhase } from './profile.js'

const WG = 64
const MAX_ELEMENTS = 160 // lit at once: the floor's heaters and the ceiling's chillers (only the lit ones are sent)
const MAX_TOUCHES = 4
const COUNTERS = 12

// The band's walks (density, relax, kick, viscosity): with the fast grid, each band particle's
// neighbours listed once a step (nbrBuild) and read from the list (a particle past the list's room,
// or with more neighbours than it holds, walks the cells as before); body: the pair's code, with i,
// j and p in scope. The list keeps the walk's order, so its sums are the walk's.
function neighbours (body) {
  return `  let nl = nbrList(slot);
  if (nl.y != NONE) {
    for (var m = 0u; m < nl.y; m++) {
      let j = NB[nl.x + m * P.nbCap];
${body}
    }
  } else {
    let cw = cellOf3(p);
    for (var dz = -1; dz <= 1; dz++) {
      for (var dy = -1; dy <= 1; dy++) {
        let run = rowRun(cw, dy, dz);
        for (var k = run.x; k < run.y; k++) {
          let j = U[SORTED(k)];
          if (j == i) { continue; }
${body}
        }
      }
    }
  }`
}
const MAXN = 96 // a band particle's listed neighbours (73 within the radius at the rest packing; 189k, List reach 1: mean 57, 31 of 48k over 96)
const NB_SHARE = 0.5 // the list's room, of the particles (the band is 25 to 33% of them by reach, more by cell; past it a particle walks the cells)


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
  reserveCool: f32, glass: f32, suck: f32, restCell: f32,
  hyb: u32, band: u32, flip: f32, packing: f32,
  liquid: f32, fullFrac: f32, omega: f32, gridConduct: f32,
  passes: f32, byReach: u32, bandR: f32, potBulk: f32,
  merge: u32, ratio: u32, mergeDepth: f32, listed: u32,
  nbCap: u32, mergeHeat: f32, walks: u32, skin: f32,
  calm: u32, calmSpeed: f32, calmShear: f32, calmThick: f32,
  deep: u32, tier: u32, tierDepth: f32, pad1: f32,
  hex: f32, hexF: f32, hexA: f32, hexDepth: f32,
  hexOX: f32, hexOZ: f32, hexQ0: f32, hexR0: f32,
  hexW: f32, hexH: f32, hexOpen: f32, pad3: f32,
}
// lamp: the cylinder's lamp profile (geometry.js): floor y, ceiling y, end radius, taper height (0: straight)
struct Geo { n: array<vec4f, 6>, t1: array<vec4f, 6>, t2: array<vec4f, 6>, lines: vec4f, lamp: vec4f }
struct Element { x: f32, z: f32, radius: f32, half: f32, heat: f32, glow: f32, halfZ: f32, pot: f32 }
// mode 0: the pointer hovering (Calm merge's reach only, no push); reach: Calm merge splits within it (main.js touches)
struct Touch { o: vec4f, d: vec4f, v: vec4f, mode: u32, strength: f32, heat: f32, reach: f32 }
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
// The cylinder's radius at height y (geometry.js radiusAt): cylR over the straight part, narrowing
// over the taper to the end radius at the floor and the ceiling; and the taper's slope (radius lost a
// unit of height) with its sign: -1 in the bottom frustum, 1 in the top, 0 on the straight part.
fn taperSlope() -> f32 { return select(0.0, (P.cylR - G.lamp.z) / G.lamp.w, G.lamp.w > 0.0); }
fn taperSide(y: f32) -> f32 {
  if (G.lamp.w <= 0.0) { return 0.0; }
  if (y < G.lamp.x + G.lamp.w) { return -1.0; }
  if (y > G.lamp.y - G.lamp.w) { return 1.0; }
  return 0.0;
}
fn cylRAt(y: f32) -> f32 {
  if (G.lamp.w <= 0.0) { return P.cylR; }
  let past = clamp(max(G.lamp.x + G.lamp.w - y, y - (G.lamp.y - G.lamp.w)), 0.0, G.lamp.w);
  return P.cylR - taperSlope() * past;
}
${POT_WGSL}
${HEX_WGSL}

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
// Merge (variable size): the lava a particle carries, in particles (1, or Ratio when merged; 0 a free
// slot, kept at GRAVE and skipped by every pass and by the draw)
fn MASS(i: u32) -> u32 { return 6u * P.capacity + i; }
// the density from the lava alone, DENS without the glass's share: render.js's droplet beads read it (a lone
// droplet against the glass had a DENS of 1.5 to 4 from the glass alone, and lost its whole bead)
fn LDENS(i: u32) -> u32 { return 7u * P.capacity + i; }
// the lava within the radius (units, a merged neighbour its mass; the glass left out): render.js's neck weight
// reads it to tell a thin neck from a blob's surface, whose LDENS are the same
fn NCOUNT(i: u32) -> u32 { return 8u * P.capacity + i; }
const GRAVE = vec4f(0.0, -1e7, 0.0, 0.0);
// a neighbour's lava in the band's sums: with Merge a merged particle counts as the units it carries
// (Calm merge puts merged particles beside the band); without, 1 and no read
fn mOf(j: u32) -> f32 { if (P.merge == 0u) { return 1.0; } return F[MASS(j)]; }
fn CELLOF(i: u32) -> u32 { return i; }
fn SORTED(i: u32) -> u32 { return P.capacity + i; }
fn CELLSTART(c: u32) -> u32 { return 2u * P.capacity + c; }
fn MEAN() -> u32 { return P.cells; }
// the live particles this step (the sort's total; n until something merges)
fn LIVE() -> u32 { return U[CELLSTART(P.cells)]; }
// the free slots' stack (Merge): its top in A, the slots after the band's list in U
fn FREE_TOP() -> u32 { return P.cells + 1u + ${COUNTERS}u; }
fn FREE(j: u32) -> u32 { return BAND_LIST(P.capacity) + j; }
// Counters for measuring (read back by readCounters): heat put in by the lit pots, by the floor's
// contact, taken out by the chilled bottles and by plain cooling (temperature times 4, summed), and
// particles leaving and entering the ceiling's bottles and the floor's pots (counted at every
// crossing of a mouth, so lava sitting in a mouth counts over and over), and lava crossing two levels in
// the open tank: 0.15 of the height under the ceiling down (8) and up (9), 0.3 over the floor up (10)
// and down (11), the flow out of the bottles and out of the pool.
fn CNT(k: u32) -> u32 { return P.cells + 1u + k; }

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
// A honeycomb (hex.js): keep a particle past the row's line inside the cell it entered by, as
// containRow does a pot's; one that comes down on a wall goes back up as far as it went past. The side
// walls then clip it (containIn), as they clip a cell cut by the container's edge.
fn containHex(i: u32, pIn: vec3f, isFloor: bool) -> vec3f {
  var p = pIn;
  let first = select(0u, P.nCeil, isFloor);
  let count = select(P.nCeil, P.nFloor, isFloor);
  var k = i32(F[HOME(i)]);
  if (k < i32(first) || k >= i32(first + count)) {
    let c = hexRound(p.x, p.z);
    let id = hexId(c, isFloor);
    if (id < 0 || hexReach(p.xz - hexCentre(c)) > P.hexA) {
      F[HOME(i)] = -1.0;
      if (isFloor) { let fl = floorAt(p.z); p.y = fl + min(fl - p.y, P.size); }
      else { let ce = ceilAt(p.z); p.y = ce - min(p.y - ce, P.size); }
      return p;
    }
    k = id;
    F[HOME(i)] = f32(k);
  }
  let ctr = hexCentre(hexQR(u32(k)));
  let d = hexClamp(p.xz - ctr, P.hexA);
  p.x = ctr.x + d.x;
  p.z = ctr.y + d.y;
  if (isFloor) { p.y = max(p.y, floorAt(p.z) - P.hexDepth); } else { p.y = min(p.y, ceilAt(p.z) + P.hexDepth); }
  return p;
}
// The side walls: the tank's four planes (left, right, front, back) or the cylinder's side.
fn containSides(pIn: vec3f) -> vec3f {
  var p = pIn;
  if (P.kind > 0.5) {
    let rho = length(p.xz);
    let r = cylRAt(p.y);
    if (rho > r) { p = vec3f(p.x * r / rho, p.y, p.z * r / rho); }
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
  let before = F[HOME(i)];
  let p = containIn(i, pIn);
  let after = F[HOME(i)];
  if (before != after) {
    let nc = f32(P.nCeil);
    if (before >= 0.0) { atomicAdd(&A[CNT(select(6u, 4u, before < nc))], 1u); }
    if (after >= 0.0) { atomicAdd(&A[CNT(select(7u, 5u, after < nc))], 1u); }
  }
  return p;
}
fn containIn(i: u32, pIn: vec3f) -> vec3f {
  var p = pIn;
  if (P.hex > 0.5) {
    if (p.y < floorAt(p.z)) { p = containHex(i, p, true); }
    else if (p.y > ceilAt(p.z)) { p = containHex(i, p, false); }
    else { F[HOME(i)] = -1.0; return containSides(p); }
    // a cell cut by the side wall: the cell and the wall in turn until the lava is in both
    // (alternating projections onto two convex sets; once each left 159 particles of the cylinder's
    // rim cells up to 0.3 spacings into a wall at the glass, twice the same)
    p = containSides(p);
    let k = F[HOME(i)];
    if (k >= 0.0) {
      let isFloor = k >= f32(P.nCeil);
      let ctr = hexCentre(hexQR(u32(k)));
      for (var it = 0; it < 8; it++) {
        if (hexReach(p.xz - ctr) <= P.hexA * 1.0001) { break; }
        p = containHex(i, p, isFloor);
        p = containSides(p);
      }
      // in a frustum the glass leans in, and a rim cell's deepest corner can lie wholly outside it: no
      // place at that height, so up (down at the ceiling) half a spacing a step until there is
      if (hexReach(p.xz - ctr) > P.hexA * 1.0001) { p.y += select(-0.5, 0.5, isFloor) * P.spacing; p = containHex(i, p, isFloor); }
    }
    return p;
  }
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
    // in a frustum the glass leans: its outward normal is out and down (the bottom) or up (the top)
    let k = taperSide(p.y) * taperSlope();
    let l = sqrt(1.0 + k * k);
    return vec4f(p.x / rho / l, k / l, p.z / rho / l, (cylRAt(p.y) - rho) / l);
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
// The pots whose mouths a particle's glass points can fall in (the grid has dozens a row; a point
// tests only these): mouths within the radius of p.
const NEAR_POTS = 12u;
struct Near { k: array<u32, NEAR_POTS>, n: u32 }
fn nearMouths(p: vec3f, isFloor: bool) -> Near {
  var out: Near;
  out.n = 0u;
  let first = select(0u, P.nCeil, isFloor);
  let count = select(P.nCeil, P.nFloor, isFloor);
  for (var j = first; j < first + count; j++) {
    let reach = P.radius + neckHalf(j, 0.0);
    let uv = abs(potUV(j, p));
    let boxed = (uv.x < reach) && (uv.y < P.radius + bf(j, 11u));
    let disc = length(vec2f(p.x - bf(j, 0u), p.z - bf(j, 1u))) < reach;
    let near = select(boxed, disc, P.round > 0.5);
    if (near && out.n < NEAR_POTS) { out.k[out.n] = j; out.n++; }
  }
  return out;
}
fn inMouth(g: vec3f, near: ptr<function, Near>) -> bool {
  for (var m = 0u; m < (*near).n; m++) { if (mouthHit((*near).k[m], g)) { return true; } }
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
    if (holes && P.hex > 0.5) { continue; } // the honeycombs: every point a mouth or a wall a spacing wide (hex.js)
    var near: Near;
    near.n = 0u;
    if (holes) { near = nearMouths(p, k == 2u); }
    for (var j = j0; j <= j1; j++) {
      let off = select(0.0, 0.5 * s, (j & 1) != 0);
      let i0 = i32(floor((a0 - span - off) / s));
      let i1 = i32(ceil((a0 + span - off) / s));
      for (var ii = i0; ii <= i1; ii++) {
        let g = base + t1 * (f32(ii) * s + off) + t2 * (f32(j) * s);
        if (near.n > 0u && length(g - p) < R && inMouth(g, &near)) { continue; }
        glassPoint(&acc, p, g, pi, ni, dt2);
      }
    }
  }
  if (P.kind > 0.5) {
    // the cylinder's side: the layer half a spacing behind the glass, rows a spacing apart along the
    // profile (from the floor's rim, so in y on the straight part), points a spacing apart round it,
    // every other row turned by half a step. Straight (no taper): rows at y = j s, past the floor and
    // the ceiling too, as before; tapered, only the rows on the glass, the floor's and the ceiling's
    // layers covering the corners.
    let rho = length(p.xz);
    let k = taperSlope();
    let l = sqrt(1.0 + k * k); // a frustum's slant a unit of height
    let lHere = select(1.0, l, taperSide(p.y) != 0.0);
    let dx = (cylRAt(p.y) - rho) / lHere + 0.5 * s;
    if (dx < R + s && dx > 0.0) {
      let T = G.lamp.w;
      let lc = T * l; // a frustum's slant length
      let ya = G.lamp.x + T;
      let yb = G.lamp.y - T;
      let total = 2.0 * lc + (yb - ya);
      // the particle's place along the profile (its height's), and the reach either way
      var u0 = p.y;
      if (T > 0.0) { u0 = select(select(lc + (p.y - ya), lc + (yb - ya) + (p.y - yb) * l, p.y > yb), (p.y - G.lamp.x) * l, p.y < ya); }
      let span = R + s;
      let phi = atan2(p.z, p.x);
      let j0 = i32(floor((u0 - span) / s));
      let j1 = i32(ceil((u0 + span) / s));
      for (var j = j0; j <= j1; j++) {
        let u = f32(j) * s;
        // the row's point on the profile (radius, height) and its outward normal
        var rr = P.cylR;
        var y = u;
        var nr = 1.0;
        var ny = 0.0;
        if (T > 0.0) {
          if (u < -0.01 * s || u > total + 0.01 * s) { continue; }
          if (u < lc) { rr = G.lamp.z + k * u / l; y = G.lamp.x + u / l; nr = 1.0 / l; ny = -k / l; }
          else if (u > lc + (yb - ya)) { let w = u - lc - (yb - ya); rr = P.cylR - k * w / l; y = yb + w / l; nr = 1.0 / l; ny = k / l; }
          else { y = ya + (u - lc); }
        }
        let Rl = rr + 0.5 * s * nr;
        let yl = y + 0.5 * s * ny;
        if (abs(yl - p.y) >= R) { continue; }
        let nT = max(8.0, round(6.2831853 * Rl / s));
        let dT = 6.2831853 / nT;
        let aspan = sqrt(max(0.0, R * R - (yl - p.y) * (yl - p.y))) / max(Rl, s) + dT;
        let off = select(0.0, 0.5, (j & 1) != 0);
        let m0 = i32(floor((phi - aspan) / dT - off));
        let m1 = i32(ceil((phi + aspan) / dT - off));
        for (var m = m0; m <= m1; m++) {
          let th = (f32(m) + off) * dT;
          glassPoint(&acc, p, vec3f(Rl * cos(th), yl, Rl * sin(th)), pi, ni, dt2);
        }
      }
    }
  }
  return acc;
}

// across and through a lit pot (turned with it), or from a cell's centre (the honeycombs)
fn elUV(el: Element, p: vec3f) -> vec2f {
  if (P.hex > 0.5) { return vec2f(p.x - el.x, p.z - el.z); }
  return potUV(u32(el.pot), p);
}
// A cell's glass (the honeycombs): its six walls and its end as the glass layer is, half a spacing
// behind each, but summed in closed form (an even layer of points 1 / s^2 to the area, the plane taken
// as endless): over the disc of points within the radius at distance D, with x = 1 - D / R,
//   sum g^2 = 2 pi R^2 / s^2 (x^3 / 3 - x^4 / 4), sum g^3 = 2 pi R^2 / s^2 (x^4 / 4 - x^5 / 5),
//   the push along the normal 2 pi D R / s^2 (pull x^2 / 2 + near x^3 / 3)
// (at the wall, x = 1 - s / 2R, the first is the header's pi R^2 / 6 s^2 less the half spacing). Without
// it the lava in a cell had no support at its walls, pulled itself together and packed to 1.7 to 1.9
// times the lattice (the pool's own 1.19), drawing the pool down into the cells: at lava time 20 the
// visible pool held 78k particles against the pots' 99k. The container's own glass as for the pool.
fn layerSum(acc: ptr<function, GS>, D: f32, n: vec3f, pi: f32, ni: f32, dt2: f32) {
  let R = P.radius;
  if (D >= R || D <= 0.0) { return; }
  let x = 1.0 - D / R;
  let k = 6.2831853 * R * R / (P.spacing * P.spacing);
  let x2 = x * x; let x3 = x2 * x; let x4 = x3 * x;
  (*acc).d += k * (x3 / 3.0 - x4 / 4.0);
  (*acc).dn += k * (x4 / 4.0 - x4 * x / 5.0);
  (*acc).s += n * (6.2831853 * D * R / (P.spacing * P.spacing) * (pi * P.wallPull * x2 / 2.0 + ni * P.wallNear * x3 / 3.0) * dt2);
}
fn cellGlass(i: u32, p: vec3f, pi: f32, ni: f32) -> GS {
  var acc = glass(p, pi, ni); // the side walls, where a cell is cut by them
  if (P.wallNear <= 0.0 && P.wallPull <= 0.0) { return acc; }
  let k = F[HOME(i)];
  let isFloor = k >= f32(P.nCeil);
  let dt2 = P.dt * P.dt;
  let half = 0.5 * P.spacing;
  let d = p.xz - hexCentre(hexQR(u32(k)));
  var nrm = array<vec2f, 3>(vec2f(1.0, 0.0), vec2f(0.5, SQ3 * 0.5), vec2f(-0.5, SQ3 * 0.5));
  for (var j = 0; j < 3; j++) {
    let a = dot(d, nrm[j]);
    layerSum(&acc, P.hexA - a + half, vec3f(nrm[j].x, 0.0, nrm[j].y), pi, ni, dt2);
    layerSum(&acc, P.hexA + a + half, vec3f(-nrm[j].x, 0.0, -nrm[j].y), pi, ni, dt2);
  }
  // the end: the floor's cells' bottom, the ceiling's top
  let past = select(p.y - ceilAt(p.z), floorAt(p.z) - p.y, isFloor);
  layerSum(&acc, P.hexDepth - past + half, vec3f(0.0, select(1.0, -1.0, isFloor), 0.0), pi, ni, dt2);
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
  let nc = f32(P.nCeil);
  for (var e = 0u; e < P.elements; e++) {
    let el = W.el[e];
    if (el.glow <= 0.0 || el.pot < nc) { continue; }
    let uv = elUV(el, vec3f(x, 0.0, z));
    let dx = uv.x / el.half;
    let dz = uv.y / el.halfZ;
    power += P.floorGlow * el.glow * exp(-dx * dx - dz * dz);
  }
  return min(power, 3.0);
}

// The heat a step moved, per workgroup, then one add a workgroup (see CNT).
var<workgroup> wsum: array<atomic<u32>, 4>;
@compute @workgroup_size(${WG})
fn drift(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lid: u32) {
  let i = id.x;
  if (i == 0u) { atomicStore(&A[MEAN()], 0u); }
  var moved = vec4f(0.0);
  if (i < P.n) { moved = driftOne(i); }
  for (var k = 0u; k < 4u; k++) { let q = u32(moved[k] * 4.0 + 0.5); if (q > 0u) { atomicAdd(&wsum[k], q); } }
  workgroupBarrier();
  if (lid < 4u) { let q = atomicLoad(&wsum[lid]); if (q > 0u) { atomicAdd(&A[CNT(lid)], q); } }
}
fn driftOne(i: u32) -> vec4f {
  var moved = vec4f(0.0); // heat in from the lit pots, from the floor; out by chilling, by cooling
  let mass = F[MASS(i)];
  if (mass <= 0.0) { return moved; }
  var p = V[POS(i)].xyz;
  V[PREV(i)] = vec4f(p, F[TEMP(i)]);
  var t = F[TEMP(i)];
  let home = F[HOME(i)];
  let fl = floorAt(p.z);
  // heat.js nextTemperature: cooling (slower in a floor pot, heat.js RESERVE_COOLING), then the
  // contact heat near the floor.
  if (t > 0.0) {
    let c = min(t, skewedNormal(i, 1u, 0.25, 2.75, 1.8) * P.cooling * select(1.0, P.reserveCool, p.y < fl));
    t -= c;
    moved.w += c;
  }
  let fromFloor = p.y - fl;
  if (fromFloor < P.refH * 0.2 && t < P.maxTemp) {
    let d = max(1.0, abs(fromFloor));
    let inc = skewedNormal(i, 3u, 0.0, 5.0, 1.0) / d * heaterPower(p.x, p.z) * P.heat;
    var add = inc;
    if (abs(fromFloor) < P.size) { add += inc * inc; }
    let t0 = t;
    t = min(P.maxTemp, t + add);
    moved.y += t - t0;
  }
  // The lit pots: their own lava in full, the lava above a Gaussian over the core and up the reach.
  // The chilled bottles (the grid's drops) the same turned over: their own lava cooled in full, the
  // lava under the mouth a Gaussian down from the ceiling.
  let nc = f32(P.nCeil);
  for (var e = 0u; e < P.elements; e++) {
    let el = W.el[e];
    let heat = el.heat * el.glow * P.heat;
    if (heat <= 0.0) { continue; }
    let chill = el.pot < nc;
    if (home >= 0.0) {
      if (home == el.pot) {
        let t0 = t;
        if (chill) { t = max(0.0, t - heat); moved.z += t0 - t; }
        else { t = max(t, min(P.maxTemp, t + heat)); moved.x += t - t0; }
      }
      continue;
    }
    // across and through its pot (turned with it; the core's half and halfZ are the pot's own axes)
    let uv = elUV(el, p);
    let dx = uv.x * el.radius / el.half;
    let dz = uv.y * el.radius / el.halfZ;
    let dy = select(fromFloor, ceilAt(p.z) - p.y, chill);
    let d2 = (dx * dx + dz * dz + dy * dy) / (el.radius * el.radius);
    if (d2 < 4.0) {
      let t0 = t;
      if (chill) { t = max(0.0, t - heat * exp(-d2)); moved.z += t0 - t; }
      else { t = min(P.maxTemp, t + heat * exp(-d2)); moved.x += max(0.0, t - t0); }
    }
  }
  // Fingers: the ray from the camera through the pointer; push (1) moves the lava with the pointer
  // and away from the ray, heat (2) as the 2D finger's. Not in the pots.
  var finger = vec3f(0.0);
  var stirred = 0.0;
  if (home < 0.0) {
    for (var k = 0u; k < P.touches; k++) {
      let tc = W.t[k];
      if (tc.mode == 0u) { continue; }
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
  let was = p;
  p = contain(i, p + (v + finger) * P.dt);
  let hi = ceilAt(p.z) - 0.15 * P.refH;
  let lo = fl + 0.3 * P.refH;
  if (was.y >= hi && p.y < hi) { atomicAdd(&A[CNT(8u)], 1u); }
  if (was.y < hi && p.y >= hi) { atomicAdd(&A[CNT(9u)], 1u); }
  if (was.y < lo && p.y >= lo) { atomicAdd(&A[CNT(10u)], 1u); }
  if (was.y >= lo && p.y < lo) { atomicAdd(&A[CNT(11u)], 1u); }
  V[PX(i)] = vec4f(p, 0.0);
  V[POS(i)] = vec4f(p, t);
  return moved * mass;
}

@compute @workgroup_size(256)
fn clearCells(@builtin(global_invocation_id) id: vec3u) {
  for (var j = 0u; j < 4u; j++) { let c = id.x * 4u + j; if (c < P.cells) { atomicStore(&A[c], 0u); } }
}
@compute @workgroup_size(${WG})
fn countCells(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= P.n || F[MASS(i)] <= 0.0) { return; }
  let c = cellIndex(cellOf3(V[POS(i)].xyz));
  U[CELLOF(i)] = c;
  atomicAdd(&A[c], 1u);
}
const SCAN_BLOCK = 1024u;
fn BLOCKSUM(b: u32) -> u32 { return 2u * P.capacity + P.cells + 1u + b; }
fn BAND_LIST(j: u32) -> u32 { return 2u * P.capacity + P.cells + 1u + (P.cells + SCAN_BLOCK - 1u) / SCAN_BLOCK + j; }
// The particle a band pass's thread takes: the sorted order's, or with the fast grid the band's list
// (BAND_COUNT, in the grid's atomics). NONE: nothing to do.
const NONE = 0xffffffffu;
fn pick(k: u32) -> u32 {
  if (P.listed == 1u) { if (k >= u32(atomicLoad(&GA[BAND_COUNT()]))) { return NONE; } return U[BAND_LIST(k)]; }
  if (k >= LIVE()) { return NONE; }
  return U[SORTED(k)];
}
fn pickPlain(k: u32) -> u32 {
  if (P.listed == 1u) { if (k >= u32(atomicLoad(&GA[BAND_COUNT()]))) { return NONE; } return U[BAND_LIST(k)]; }
  if (k >= P.n) { return NONE; }
  return k;
}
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
  if (i >= P.n || F[MASS(i)] <= 0.0) { return; }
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
  let i = pick(id.x);
  if (i == NONE) { return; }
  let slot = id.x;
  if (bulk(i)) { return; } // FLIP N RELAX: set by g2p
  let p = V[POS(i)].xyz;
  let c = cellOf3(p);
  var d = 0.0;
  var dn = 0.0;
  var nc = 0.0;
${neighbours(`
        let r = length(V[POS(j)].xyz - p);
        if (r >= P.radius) { continue; }
        let g = 1.0 - r / P.radius;
        let mj = mOf(j);
        d += mj * g * g;
        dn += mj * g * g * g;
        nc += mj;`)}
  densityEnd(i, p, d, dn, nc);
}
// the density's sums (the neighbours') to its pressures, the glass's share added
fn densityEnd(i: u32, p: vec3f, d0: f32, dn0: f32, nc: f32) {
  var d = d0;
  var dn = dn0;
  F[LDENS(i)] = d0;
  F[NCOUNT(i)] = nc;
  if (F[HOME(i)] < 0.0) { let gs = glass(p, 0.0, 0.0); d += gs.d; dn += gs.dn; }
  else if (P.hex > 0.5) { let gs = cellGlass(i, p, 0.0, 0.0); d += gs.d; dn += gs.dn; }
  F[DENS(i)] = d;
  F[PRESS(i)] = P.stiffness * (d - P.rest);
  F[NEAR(i)] = P.near * dn;
  atomicAdd(&A[MEAN()], u32(d * 64.0));
}
// The band's walks (the fast grid's switches, see the header): the first density summed by the list's
// build (fused), the kick and the viscosity in one walk
const WALK_FUSE = 1u;

@compute @workgroup_size(${WG})
fn relax(@builtin(global_invocation_id) id: vec3u) {
  let i = pick(id.x);
  if (i == NONE) { return; }
  let slot = id.x;
  if (bulk(i)) { V[POSOUT(i)] = V[POS(i)]; return; }
  let p = V[POS(i)].xyz;
  let c = cellOf3(p);
  let dt2 = P.dt * P.dt;
  let pi = F[PRESS(i)];
  let ni = F[NEAR(i)];
  var own = vec3f(0.0);
  var pushed = vec3f(0.0);
${neighbours(`
        let dv = V[POS(j)].xyz - p;
        let r = length(dv);
        if (r >= P.radius || r == 0.0) { continue; }
        let g = 1.0 - r / P.radius;
        let u = dv / r;
        let mj = mOf(j);
        own += u * ((pi * g + ni * g * g) * dt2 * mj);
        pushed -= u * ((F[PRESS(j)] * g + F[NEAR(j)] * g * g) * dt2 * mj) * P.share;`)}
  if (F[HOME(i)] < 0.0) { let gs = glass(p, pi, ni); own += gs.s; pushed -= gs.s * P.share; }
  else if (P.hex > 0.5) { let gs = cellGlass(i, p, pi, ni); own += gs.s; pushed -= gs.s * P.share; }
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
  let i = pickPlain(id.x);
  if (i != NONE) { V[POS(i)] = V[POSOUT(i)]; }
}

@compute @workgroup_size(${WG})
fn kick(@builtin(global_invocation_id) id: vec3u) {
  let i = pick(id.x);
  if (i == NONE) { return; }
  let slot = id.x;
  if (bulk(i)) { return; }
  let p = V[POS(i)].xyz;
  var v = V[VEL(i)].xyz;
  let inTank = F[HOME(i)] < 0.0;
  let wg = wallGap(p);
  let onWall = inTank && wg.w < 2.0;
  // Skin (main.js kickSkin): the Kick only where the lava is thinner than this share of the mean density, its
  // surface. MEAN sums every density pass of the step, so it is over P.passes
  let mean = f32(atomicLoad(&A[MEAN()])) / 64.0 / f32(P.n) / P.passes;
  let skin = F[DENS(i)] < P.kickBelow * mean;
  if (P.wobble > 0.0 && P.kick > 0.0 && skin && !onWall) {
    var sum = p - V[PX(i)].xyz;
    var weight = 1.0;
    let c = cellOf3(p);
${neighbours(`
          let pj = V[POS(j)].xyz;
          let r = length(pj - p);
          if (r >= P.radius) { continue; }
          let g = 1.0 - r / P.radius;
          let mj = mOf(j);
          sum += g * mj * (pj - V[PX(j)].xyz);
          weight += g * mj;`)}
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
  let i = pick(id.x);
  if (i == NONE) { return; }
  let slot = id.x;
  let p = V[POS(i)].xyz;
  let vi = V[VEL(i)].xyz;
  let t = F[TEMP(i)];
  let home = F[HOME(i)];
  // FLIP N RELAX: the bulk's viscosity is the PIC share, its conduction toward the cells' heat (the
  // grid's reach, a trilinear splat then a trilinear read, is about 2.5 times the walk's variance, so
  // gridConduct scales it back)
  if (bulk(i)) { V[VELOUT(i)] = vec4f(vi, 0.0); F[TEMPOUT(i)] = t + P.conduction * P.gridConduct * (sampleCells(p).y - t); return; }
  var v = vi;
  let visc = P.viscosity > 0.0 && P.wobble > 0.0;
  var impulse = vec3f(0.0);
  var total = 0.0;
  var weight = 0.0;
  var heat = 0.0;
  let c = cellOf3(p);
${neighbours(`
        let dv = V[POS(j)].xyz - p;
        let r = length(dv);
        if (r >= P.radius) { continue; }
        var g = 1.0 - r / P.radius;
        let mj = mOf(j);
        if (visc && r > 0.0) {
          let u = dv / r;
          let approach = dot(vi - V[VEL(j)].xyz, u);
          if (approach > 0.0) {
            let w = min(1.0, P.dt * g * P.viscosity) * 0.5 * mj;
            impulse += w * approach * u;
            total += w;
          }
        }
        let other = F[HOME(j)];
        if (home >= 0.0 && other >= 0.0 && other != home) { g *= P.glass; }
        weight += g * mj;
        heat += g * mj * F[TEMP(j)];`)}
  if (total > 0.0) { v -= impulse * ((1.0 - exp(-total)) / total); }
  V[VELOUT(i)] = vec4f(v, 0.0);
  let around = select(t, heat / weight, weight > 0.0);
  F[TEMPOUT(i)] = t + P.conduction * (around - t);
}
// One walk (kickVisc): the kick and the viscosity in one walk. Apart, the viscosity read every velocity after the
// kick; here both read them before it (the kick's own change and the viscosity's are added after), so it
// is not the same sum: a retune, measured against the two walks.
@compute @workgroup_size(${WG})
fn kickVisc(@builtin(global_invocation_id) id: vec3u) {
  let i = pick(id.x);
  if (i == NONE) { return; }
  let slot = id.x;
  let p = V[POS(i)].xyz;
  let vi = V[VEL(i)].xyz;
  let t = F[TEMP(i)];
  let home = F[HOME(i)];
  if (bulk(i)) { V[VELOUT(i)] = vec4f(vi, 0.0); F[TEMPOUT(i)] = t + P.conduction * P.gridConduct * (sampleCells(p).y - t); return; }
  let inTank = home < 0.0;
  let wg = wallGap(p);
  let onWall = inTank && wg.w < 2.0;
  let mean = f32(atomicLoad(&A[MEAN()])) / 64.0 / f32(P.n) / P.passes;
  let kicks = P.wobble > 0.0 && P.kick > 0.0 && F[DENS(i)] < P.kickBelow * mean && !onWall;
  let visc = P.viscosity > 0.0 && P.wobble > 0.0;
  var ksum = p - V[PX(i)].xyz;
  var kw = 1.0;
  var impulse = vec3f(0.0);
  var total = 0.0;
  var weight = 0.0;
  var heat = 0.0;
${neighbours(`
        let pj = V[POS(j)];
        let dv = pj.xyz - p;
        let r = length(dv);
        if (r >= P.radius) { continue; }
        var g = 1.0 - r / P.radius;
        let mj = mOf(j);
        if (kicks) { ksum += g * mj * (pj.xyz - V[PX(j)].xyz); kw += g * mj; }
        if (visc && r > 0.0) {
          let u = dv / r;
          let approach = dot(vi - V[VEL(j)].xyz, u);
          if (approach > 0.0) {
            let w = min(1.0, P.dt * g * P.viscosity) * 0.5 * mj;
            impulse += w * approach * u;
            total += w;
          }
        }
        let other = F[HOME(j)];
        if (home >= 0.0 && other >= 0.0 && other != home) { g *= P.glass; }
        weight += g * mj;
        heat += g * mj * pj.w;`)}
  var v = vi;
  if (kicks) {
    v += ksum / kw / P.dt * P.kick * P.jacobi;
    let speed = length(v);
    let limit = P.cap * P.gravity;
    if (speed > limit) { v *= limit / speed; }
  }
  if (inTank && wg.w < 1.0) {
    let into = dot(v, wg.xyz);
    if (into > 0.0) { v -= into * wg.xyz; }
  }
  if (total > 0.0) { v -= impulse * ((1.0 - exp(-total)) / total); }
  V[VELOUT(i)] = vec4f(v, 0.0);
  let around = select(t, heat / weight, weight > 0.0);
  F[TEMPOUT(i)] = t + P.conduction * (around - t);
}
@compute @workgroup_size(${WG})
fn copyBoth(@builtin(global_invocation_id) id: vec3u) {
  let i = pickPlain(id.x);
  if (i != NONE) { V[VEL(i)] = V[VELOUT(i)]; let t = F[TEMPOUT(i)]; F[TEMP(i)] = t; V[POS(i)].w = t; }
}
// The particles put in cell order (pilot two), HOME carried in the pressure's slot (rebuilt by every
// density pass before it is read).
@compute @workgroup_size(${WG})
fn gather1(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= LIVE()) { return; }
  let i = U[SORTED(k)];
  V[POSOUT(k)] = V[POS(i)]; V[VELOUT(k)] = V[VEL(i)]; F[TEMPOUT(k)] = F[TEMP(i)]; F[PRESS(k)] = F[HOME(i)]; F[NEAR(k)] = F[MASS(i)];
}
@compute @workgroup_size(${WG})
fn put1(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= LIVE()) { return; }
  V[POS(k)] = V[POSOUT(k)]; V[VEL(k)] = V[VELOUT(k)]; F[TEMP(k)] = F[TEMPOUT(k)]; F[HOME(k)] = F[PRESS(k)]; F[MASS(k)] = F[NEAR(k)];
}
@compute @workgroup_size(${WG})
fn gather2(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= LIVE()) { return; }
  let i = U[SORTED(k)];
  V[POSOUT(k)] = V[PX(i)]; V[VELOUT(k)] = V[DELTA(i)];
}
@compute @workgroup_size(${WG})
fn put2(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= LIVE()) { return; }
  V[PX(k)] = V[POSOUT(k)]; V[DELTA(k)] = V[VELOUT(k)];
}
@compute @workgroup_size(${WG})
fn gather3(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= LIVE()) { return; }
  V[POSOUT(k)] = V[PREV(U[SORTED(k)])];
}
@compute @workgroup_size(${WG})
fn put3(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= LIVE()) { return; }
  V[PREV(k)] = V[POSOUT(k)]; U[SORTED(k)] = k;
}
// After the reorder with Merge: the live particles are the first LIVE, so the free slots are the rest,
// and the stack is made again from them (its old entries named slots the reorder moved).
@compute @workgroup_size(${WG})
fn resetFree(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  let live = LIVE();
  if (k == 0u) { atomicStore(&A[FREE_TOP()], P.n - live); }
  if (k < live || k >= P.n) { return; }
  F[MASS(k)] = 0.0; V[POS(k)] = GRAVE; V[PREV(k)] = GRAVE;
  U[FREE(k - live)] = k;
}

// ---- FLIP N RELAX (see the header): a MAC grid on the neighbour grid's own cells (a radius, 2.45
// spacings), the bulk made divergence free on it, the surface band relaxed as above.
@group(0) @binding(8) var<storage, read_write> GA: array<atomic<i32>>;
@group(0) @binding(9) var<storage, read_write> GF: array<f32>;
@group(0) @binding(10) var<storage, read_write> NB: array<u32>; // MAXN rows of NB_CAP (a row is every list's m-th, so a workgroup reads one run), then the counts
fn NB_CAP() -> u32 { return P.nbCap; }
fn nbrList(slot: u32) -> vec2u {
  if (P.listed == 0u || slot >= P.nbCap) { return vec2u(0u, NONE); }
  return vec2u(slot, NB[P.nbCap * ${MAXN}u + slot]);
}
@compute @workgroup_size(${WG})
// With WALK_FUSE the first density is summed here too (the walk sees every neighbour the list will,
// in the same order, so the sums are the density pass's own), and a band particle past the list's
// room still walks here for its density.
fn nbrBuild(@builtin(global_invocation_id) id: vec3u) {
  let i = pick(id.x);
  let fuse = (P.walks & WALK_FUSE) != 0u;
  let listed = id.x < P.nbCap;
  if (i == NONE || (!listed && !fuse)) { return; }
  let p = V[POS(i)].xyz;
  let c = cellOf3(p);
  let reach = P.radius * P.skin;
  var m = 0u;
  var d = 0.0;
  var dn = 0.0;
  var nc = 0.0;
  for (var dz = -1; dz <= 1; dz++) {
    for (var dy = -1; dy <= 1; dy++) {
      let run = rowRun(c, dy, dz);
      for (var k = run.x; k < run.y; k++) {
        let j = U[SORTED(k)];
        if (j == i) { continue; }
        let r = length(V[POS(j)].xyz - p);
        if (r >= reach) { continue; }
        if (r < P.radius) { let g = 1.0 - r / P.radius; let mj = mOf(j); d += mj * g * g; dn += mj * g * g * g; nc += mj; }
        if (listed && m < ${MAXN}u) { NB[m * P.nbCap + id.x] = j; }
        m++;
      }
    }
  }
  if (listed) { NB[P.nbCap * ${MAXN}u + id.x] = select(NONE, m, m <= ${MAXN}u); }
  if (fuse) { densityEnd(i, p, d, dn, nc); }
}
// fixed point for the splat's integer atomics: velocity times weight, weight, temperature times weight
const VS = 256.0;
const WS = 65536.0;
const TS = 16.0;
fn NN() -> u32 { return (P.cols + 1u) * (P.rows + 1u) * (P.layers + 1u); }
fn dimsI() -> vec3i { return vec3i(i32(P.cols), i32(P.rows), i32(P.layers)); }
fn nid(q: vec3i) -> u32 { return u32(q.x) + (P.cols + 1u) * (u32(q.y) + (P.rows + 1u) * u32(q.z)); }
fn nodeOf(k: u32) -> vec3i { let a = P.cols + 1u; let b = P.rows + 1u; return vec3i(i32(k % a), i32((k / a) % b), i32(k / (a * b))); }
fn cellAt(k: u32) -> vec3i { return vec3i(i32(k % P.cols), i32((k / P.cols) % P.rows), i32(k / (P.cols * P.rows))); }
fn axisOf(c: u32) -> vec3i { return vec3i(i32(c == 0u), i32(c == 1u), i32(c == 2u)); }
fn offsOf(c: u32) -> vec3f { return vec3f(0.5) - 0.5 * vec3f(axisOf(c)); }
fn cornerOf(o: u32) -> vec3i { return vec3i(i32(o & 1u), i32((o >> 1u) & 1u), i32(o >> 2u)); }
fn tri3(fr: vec3f, d: vec3i) -> f32 { let a = select(1.0 - fr, fr, d == vec3i(1)); return a.x * a.y * a.z; }
fn faceValid(c: u32, q: vec3i) -> bool { return all(q >= vec3i(0)) && all(q <= dimsI() - vec3i(1) + axisOf(c)); }
fn cellValid(q: vec3i) -> bool { return all(q >= vec3i(0)) && all(q < dimsI()); }
fn GA_SUM(c: u32, k: u32) -> u32 { return c * NN() + k; }
fn GA_W(c: u32, k: u32) -> u32 { return (3u + c) * NN() + k; }
fn GA_CW(k: u32) -> u32 { return 6u * NN() + k; }
fn GA_CT(k: u32) -> u32 { return 7u * NN() + k; }
fn BAND_COUNT() -> u32 { return 8u * NN(); }
fn GF_V(sec: u32, c: u32, k: u32) -> u32 { return (sec + c) * NN() + k; } // sec 0: the solved velocity, 3: before the solve
fn GF_TYPE(k: u32) -> u32 { return 6u * NN() + k; } // 0 empty, 1 lava, 2 solid
fn GF_Q(k: u32) -> u32 { return 7u * NN() + k; }
fn GF_DIV(k: u32) -> u32 { return 8u * NN() + k; }
fn GF_OK(k: u32) -> u32 { return 9u * NN() + k; } // full enough, or solid
fn GF_FULL(k: u32) -> u32 { return 10u * NN() + k; } // every cell within Band of it ok: its particles are bulk
fn GF_STATIC(k: u32) -> u32 { return 11u * NN() + k; }
fn GF_W(k: u32) -> u32 { return 12u * NN() + k; }
fn GF_T(k: u32) -> u32 { return 13u * NN() + k; }
fn GF_FLAG(i: u32) -> u32 { return 14u * NN() + i; }
// the cells' support for Band by reach: of the rest packing, at most 1, in the open tank; 2 solid; 3 plus it in a pot
fn GF_SUP(k: u32) -> u32 { return 14u * NN() + P.capacity + 1u + k; }
fn GF_DIST(k: u32) -> u32 { return 15u * NN() + P.capacity + 1u + k; } // Merge: cells (6 neighbour steps) from the band, at most DEEP
fn GF_MOVE(k: u32) -> u32 { return 17u * NN() + P.capacity + 1u + 3u * k; } // Calm merge: the cell's mean move this step, xyz
fn GF_CALM(k: u32) -> u32 { return 16u * NN() + P.capacity + 1u + k; } // Calm merge: 2 calm enough to merge in, 1 to stay merged, 0 neither
const DEEP = 15.0;
// the bulk's packing in a cell: in the honeycombs' cells only their open share (hex.js) of a grid cell
// can hold lava (the walls take the rest), so the target is that share of it; held to the full
// packing, the cells' bulk packed 1.34 times the lattice in FLIP N RELAX against 1.19 in Relax
fn restAt(k: u32) -> f32 { return select(P.restCell, P.restCell * P.hexOpen, P.hex > 0.5 && GF[GF_STATIC(k)] == 2.0); }
fn bulk(i: u32) -> bool { return P.hyb == 1u && GF[GF_FLAG(i)] > 0.5; }

@compute @workgroup_size(${WG})
fn clearGrid(@builtin(global_invocation_id) id: vec3u) {
  for (var j = 0u; j < 4u; j++) { let k = id.x * 4u + j; if (k < 8u * NN() + 2u) { atomicStore(&GA[k], 0); } }
}
// Solid cells, once (1): outside the side walls, or past the floor (the ceiling) and in no pot (bottle)
// at any of the cell's corners or its middle, so a neck under a cell wide still opens the floor. A
// cell in a pot is 2: lava for the pressure, never full for the band, so the lava round a mouth relaxes
// as in Relax (measured first with pot cells as full: the pool over the mouths went bulk and fewer
// blobs rose, free pieces 0.95 against Relax's 1.33).
@compute @workgroup_size(${WG})
fn staticCells(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k >= P.cells) { return; }
  let x = P.origin.xyz + (vec3f(cellAt(k)) + 0.5) * P.origin.w;
  var solid = false;
  if (P.kind > 0.5) { solid = length(x.xz) > cylRAt(x.y); } else {
    for (var s = 0u; s < 6u; s++) { if (s == 2u || s == 3u) { continue; } if (dot(G.n[s].xyz, x) - G.n[s].w > 0.0) { solid = true; } }
  }
  var pot = false;
  let below = x.y < floorAt(x.z);
  if (!solid && (below || x.y > ceilAt(x.z))) {
    let first = select(0u, P.nCeil, below);
    let count = select(P.nCeil, P.nFloor, below);
    for (var o = 0u; o < 9u && !pot; o++) {
      let y = select(x + (vec3f(cornerOf(o)) - 0.5) * P.origin.w, x, o == 8u);
      if (P.hex > 0.5) { if (hexCellAt(y, below) >= 0) { pot = true; } continue; }
      for (var j = first; j < first + count; j++) { if (inPot(j, y)) { pot = true; break; } }
    }
    solid = !pot;
  }
  GF[GF_STATIC(k)] = select(select(0.0, 2.0, pot), 1.0, solid);
}
// Particles to grid: velocity to the faces, weight and heat to the cells, trilinear.
@compute @workgroup_size(${WG})
fn p2g(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= P.n) { return; }
  let mass = F[MASS(i)];
  if (mass <= 0.0) { return; }
  let p = V[POS(i)].xyz;
  let v = V[VEL(i)].xyz;
  let t = F[TEMP(i)];
  let g = (p - P.origin.xyz) / P.origin.w;
  for (var c = 0u; c < 3u; c++) {
    let f = g - offsOf(c);
    let b = vec3i(floor(f));
    let fr = f - floor(f);
    for (var o = 0u; o < 8u; o++) {
      let d = cornerOf(o);
      let q = b + d;
      if (!faceValid(c, q)) { continue; }
      let w = tri3(fr, d);
      let k = nid(q);
      atomicAdd(&GA[GA_SUM(c, k)], i32(round(w * mass * v[c] * VS)));
      atomicAdd(&GA[GA_W(c, k)], i32(round(w * mass * WS)));
    }
  }
  let f = g - vec3f(0.5);
  let b = vec3i(floor(f));
  let fr = f - floor(f);
  for (var o = 0u; o < 8u; o++) {
    let d = cornerOf(o);
    let q = b + d;
    if (!cellValid(q)) { continue; }
    let w = tri3(fr, d) * mass;
    let k = cellIndex(q);
    atomicAdd(&GA[GA_CW(k)], i32(round(w * WS)));
    atomicAdd(&GA[GA_CT(k)], i32(round(w * t * TS)));
  }
}
@compute @workgroup_size(${WG})
fn gridCells(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k >= P.cells) { return; }
  let w = f32(atomicLoad(&GA[GA_CW(k)])) / WS;
  GF[GF_W(k)] = w;
  GF[GF_T(k)] = select(0.0, f32(atomicLoad(&GA[GA_CT(k)])) / TS / w, w > 1e-3);
  let rho = P.restCell;
  let solid = GF[GF_STATIC(k)] == 1.0;
  let pot = GF[GF_STATIC(k)] == 2.0;
  var ty = 0.0;
  if (solid) { ty = 2.0; } else if (w >= P.liquid * rho) { ty = 1.0; }
  GF[GF_TYPE(k)] = ty;
  GF[GF_OK(k)] = select(0.0, 1.0, solid || (!pot && w >= P.fullFrac * rho));
  let su = min(w / restAt(k), 1.0); // a honeycomb cell full at its open share (restAt)
  GF[GF_SUP(k)] = select(select(su, 3.0 + su, pot), 2.0, solid);
  if (ty != 1.0) { GF[GF_Q(k)] = 0.0; }
}
fn solidSide(q: vec3i) -> bool { return !cellValid(q) || GF[GF_TYPE(cellIndex(q))] > 1.5; }
@compute @workgroup_size(${WG})
fn gridFaces(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k >= NN()) { return; }
  let q = nodeOf(k);
  for (var c = 0u; c < 3u; c++) {
    if (!faceValid(c, q)) { continue; }
    let w = f32(atomicLoad(&GA[GA_W(c, k)])) / WS;
    var v = select(0.0, f32(atomicLoad(&GA[GA_SUM(c, k)])) / VS / w, w > 1e-3);
    if (solidSide(q - axisOf(c)) || solidSide(q)) { v = 0.0; }
    GF[GF_V(0u, c, k)] = v;
    GF[GF_V(3u, c, k)] = v;
  }
}
// Bulk cells: every cell within Band cells ok (full, or solid; past the grid counts as solid).
@compute @workgroup_size(${WG})
fn classify(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k >= P.cells) { return; }
  let q = cellAt(k);
  let r = i32(P.band);
  var full = GF[GF_TYPE(k)] == 1.0;
  for (var dz = -r; dz <= r && full; dz++) {
    for (var dy = -r; dy <= r && full; dy++) {
      for (var dx = -r; dx <= r; dx++) {
        let n = q + vec3i(dx, dy, dz);
        if (cellValid(n) && GF[GF_OK(cellIndex(n))] < 0.5) { full = false; break; }
      }
    }
  }
  GF[GF_FULL(k)] = select(0.0, 1.0, full);
}
// The divergence, less Packing's share of the density error a step (pilot one's correction: both ways
// in the bulk, only out of an over full cell at the edge, where one sided it held and two sided it
// would suck the band in).
@compute @workgroup_size(${WG})
fn divergence(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k >= P.cells) { return; }
  if (GF[GF_TYPE(k)] != 1.0) { GF[GF_DIV(k)] = 0.0; return; }
  let q = cellAt(k);
  var d = 0.0;
  for (var c = 0u; c < 3u; c++) { d += GF[GF_V(0u, c, nid(q + axisOf(c)))] - GF[GF_V(0u, c, nid(q))]; }
  d /= P.origin.w;
  let e = GF[GF_W(k)] / restAt(k) - 1.0;
  GF[GF_DIV(k)] = d - P.packing * select(max(e, 0.0), e, P.suck > 0.5 && GF[GF_FULL(k)] > 0.5) / P.dt;
}
// Red black Gauss Seidel, over relaxed: q such that the lava's faces lose the divergence; empty cells
// q = 0 (the free surface), solid cells closed.
fn solveCell(k: u32, parity: i32) {
  if (k >= P.cells) { return; }
  let q = cellAt(k);
  if (((q.x + q.y + q.z) & 1) != parity || GF[GF_TYPE(k)] != 1.0) { return; }
  var sum = 0.0;
  var cnt = 0.0;
  for (var c = 0u; c < 3u; c++) {
    for (var s = -1; s <= 1; s += 2) {
      let n = q + axisOf(c) * s;
      if (!cellValid(n)) { continue; }
      let ty = GF[GF_TYPE(cellIndex(n))];
      if (ty > 1.5) { continue; }
      cnt += 1.0;
      if (ty > 0.5) { sum += GF[GF_Q(cellIndex(n))]; }
    }
  }
  if (cnt == 0.0) { return; }
  let h = P.origin.w;
  let next = (sum - GF[GF_DIV(k)] * h * h) / cnt;
  GF[GF_Q(k)] = mix(GF[GF_Q(k)], next, P.omega);
}
@compute @workgroup_size(${WG})
fn solveRed(@builtin(global_invocation_id) id: vec3u) { solveCell(id.x, 0); }
@compute @workgroup_size(${WG})
fn solveBlack(@builtin(global_invocation_id) id: vec3u) { solveCell(id.x, 1); }

// ---- The fast grid (Fast grid on, the default): the cells and the faces in one pass that also
// clears the splat's atomics as it reads them (no clearing pass), the band's cells and the divergence
// in one. The sweeps stay the pilot's, every cell, red then black: by the timestamps the whole solve
// is 0.1 to 0.2 ms of a 7 ms step, and sweeps in tiles of workgroup memory (8 by 8 by 4 cells, a cell
// of halo, four sweeps a pass) were tried first and rejected: the halo is frozen for a pass, and the
// lava is only 14 cells deep, so after one pass the residual was 2.9 of the divergence where four
// global sweeps leave 0.12 (8 sweeps: 0.69 to 0.82 against 0.025 to 0.035), a different, squashier
// lava for Robert's Iterations 8.
@compute @workgroup_size(${WG})
fn gridNodes(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k == 0u) { atomicStore(&GA[BAND_COUNT()], 0); }
  if (k < P.cells) {
    let w = f32(atomicExchange(&GA[GA_CW(k)], 0)) / WS;
    let tw = f32(atomicExchange(&GA[GA_CT(k)], 0));
    GF[GF_W(k)] = w;
    GF[GF_T(k)] = select(0.0, tw / TS / w, w > 1e-3);
    let st = GF[GF_STATIC(k)];
    let solid = st == 1.0;
    let pot = st == 2.0;
    var ty = 0.0;
    if (solid) { ty = 2.0; } else if (w >= P.liquid * P.restCell) { ty = 1.0; }
    GF[GF_TYPE(k)] = ty;
    GF[GF_OK(k)] = select(0.0, 1.0, solid || (!pot && w >= P.fullFrac * P.restCell));
    let su = min(w / restAt(k), 1.0); // a honeycomb cell full at its open share (restAt)
    GF[GF_SUP(k)] = select(select(su, 3.0 + su, pot), 2.0, solid);
    if (ty != 1.0) { GF[GF_Q(k)] = 0.0; }
  }
  if (k >= NN()) { return; }
  let q = nodeOf(k);
  for (var c = 0u; c < 3u; c++) {
    if (!faceValid(c, q)) { continue; }
    let w = f32(atomicExchange(&GA[GA_W(c, k)], 0)) / WS;
    let sum = f32(atomicExchange(&GA[GA_SUM(c, k)], 0));
    var v = select(0.0, sum / VS / w, w > 1e-3);
    if (staticSolid(q - axisOf(c)) || staticSolid(q)) { v = 0.0; }
    GF[GF_V(0u, c, k)] = v;
    GF[GF_V(3u, c, k)] = v;
  }
}
fn staticSolid(q: vec3i) -> bool { return !cellValid(q) || GF[GF_STATIC(cellIndex(q))] == 1.0; }
// classify and divergence in one pass (the divergence reads only its own cell's band)
@compute @workgroup_size(${WG})
fn cellPrep(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k >= P.cells) { return; }
  let q = cellAt(k);
  let lava = GF[GF_TYPE(k)] == 1.0;
  var full = lava;
  let r = i32(P.band);
  for (var dz = -r; dz <= r && full; dz++) {
    for (var dy = -r; dy <= r && full; dy++) {
      for (var dx = -r; dx <= r; dx++) {
        let n = q + vec3i(dx, dy, dz);
        if (cellValid(n) && GF[GF_OK(cellIndex(n))] < 0.5) { full = false; break; }
      }
    }
  }
  GF[GF_FULL(k)] = select(0.0, 1.0, full);
  // Merge's depth from the band (erode): deep where full or behind the side glass, 0 elsewhere (the
  // band, the pots' cells, the empty, and past the floor and the ceiling: the floor's contact heat
  // falls as one over the height, so a merged particle at its lava's middle took less of it than its
  // lava did, and the merged lamp ran cold, mean temperature 193 against 256)
  let x = P.origin.xyz + (vec3f(q) + 0.5) * P.origin.w;
  let side = GF[GF_STATIC(k)] == 1.0 && x.y > floorAt(x.z) && x.y < ceilAt(x.z);
  GF[GF_DIST(k)] = select(0.0, DEEP, full || side);
  if (!lava) { GF[GF_DIV(k)] = 0.0; return; }
  var d = 0.0;
  for (var c = 0u; c < 3u; c++) { d += GF[GF_V(0u, c, nid(q + axisOf(c)))] - GF[GF_V(0u, c, nid(q))]; }
  d /= P.origin.w;
  let e = GF[GF_W(k)] / restAt(k) - 1.0;
  GF[GF_DIV(k)] = d - P.packing * select(max(e, 0.0), e, P.suck > 0.5 && full) / P.dt;
}
@compute @workgroup_size(${WG})
fn project(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k >= NN()) { return; }
  let q = nodeOf(k);
  for (var c = 0u; c < 3u; c++) {
    if (!faceValid(c, q)) { continue; }
    let a = q - axisOf(c);
    if (solidSide(a) || solidSide(q)) { continue; }
    let ta = GF[GF_TYPE(cellIndex(a))];
    let tb = GF[GF_TYPE(cellIndex(q))];
    if (ta != 1.0 && tb != 1.0) { continue; }
    let qa = select(0.0, GF[GF_Q(cellIndex(a))], ta == 1.0);
    let qb = select(0.0, GF[GF_Q(cellIndex(q))], tb == 1.0);
    GF[GF_V(0u, c, k)] -= (qb - qa) / P.origin.w;
  }
}
fn sampleFace(sec: u32, c: u32, g: vec3f) -> f32 {
  let f = g - offsOf(c);
  let b = vec3i(floor(f));
  let fr = f - floor(f);
  var s = 0.0;
  var ws = 0.0;
  for (var o = 0u; o < 8u; o++) {
    let d = cornerOf(o);
    let q = b + d;
    if (!faceValid(c, q)) { continue; }
    let w = tri3(fr, d);
    s += w * GF[GF_V(sec, c, nid(q))];
    ws += w;
  }
  return select(0.0, s / ws, ws > 0.0);
}
fn sampleGrid(sec: u32, p: vec3f) -> vec3f {
  let g = (p - P.origin.xyz) / P.origin.w;
  return vec3f(sampleFace(sec, 0u, g), sampleFace(sec, 1u, g), sampleFace(sec, 2u, g));
}
// the cells' weight and their weighted temperature at p
fn sampleCells(p: vec3f) -> vec2f {
  let f = (p - P.origin.xyz) / P.origin.w - vec3f(0.5);
  let b = vec3i(floor(f));
  let fr = f - floor(f);
  var w = 0.0;
  var t = 0.0;
  for (var o = 0u; o < 8u; o++) {
    let d = cornerOf(o);
    let q = b + d;
    if (!cellValid(q)) { continue; }
    let k = cellIndex(q);
    let a = tri3(fr, d) * GF[GF_W(k)];
    w += a;
    t += a * GF[GF_T(k)];
  }
  return vec2f(w, select(0.0, t / w, w > 0.0));
}
// ---- Merge (Robert: "big blobs get fewer particles inside? Big particles would have to shrink back to
// normal size as they moved toward the edge of the big blob... Variable size particles"). In a cell at
// least Merge depth + 2 cells (GF_DIST) from the band, the unit bulk particles merge Ratio at a time
// (the sort's order in the cell) into one carrying their lava: mass the sum, the position and the
// velocity mass weighted (momentum kept), the temperature mass weighted (heat kept), the rest freed.
// A merged particle at Merge depth or less from the band, out of the bulk, or with Merge off, splits
// back into unit particles round it (a cube of corners half a spacing out, each pair opposite so the
// middle stays put) with its velocity and temperature. The cell between is the hysteresis: neither
// merges nor splits, so a particle does not flicker. The band never meets a merged particle (it is
// two cells or more away), so the relaxation is untouched; the grid takes mass per particle (p2g),
// as does the draw (render.js splat: the footprint grows with the cube root of the mass).
@compute @workgroup_size(${WG})
fn erode(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k >= P.cells) { return; }
  let d = GF[GF_DIST(k)];
  if (d == 0.0) { return; }
  let q = cellAt(k);
  var m = d;
  for (var c = 0u; c < 3u; c++) {
    for (var s = -1; s <= 1; s += 2) {
      let n = q + axisOf(c) * s;
      if (cellValid(n)) { m = min(m, GF[GF_DIST(cellIndex(n))] + 1.0); }
    }
  }
  GF[GF_DIST(k)] = m; // in place: a neighbour read early or late is never under the true distance
}
const CUBE = array<vec3f, 8>(vec3f(1.0, 1.0, 1.0), vec3f(-1.0, -1.0, -1.0), vec3f(1.0, -1.0, -1.0), vec3f(-1.0, 1.0, 1.0),
  vec3f(-1.0, 1.0, -1.0), vec3f(1.0, -1.0, 1.0), vec3f(-1.0, -1.0, 1.0), vec3f(1.0, 1.0, -1.0));
fn lattice(k: u32, n: u32) -> vec3f {
  let n3 = n * n * n;
  let q = (k * 7u) % n3; // 7 is prime to 27, 64 and 125
  return vec3f(f32(q % n), f32((q / n) % n), f32(q / (n * n))) - 0.5 * f32(n - 1u);
}
@compute @workgroup_size(${WG})
fn split(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= P.n) { return; }
  let mass = F[MASS(i)];
  if (mass <= 1.0) { return; }
  let pos = V[POS(i)];
  let home = F[HOME(i)];
  var go = P.merge == 0u || GF[GF_FLAG(i)] < 0.5 || (home >= 0.0 && P.calm == 0u) || litPot(home);
  if (!go) {
    let c = cellIndex(cellOf3(pos.xyz));
    let deep = P.deep == 1u && home < 0.0 && GF[GF_DIST(c)] > P.mergeDepth;
    let calm = P.calm == 1u && GF[GF_CALM(c)] > 0.5;
    // Deep tier's (a cell's lava as one) stay a cell inside where they merge; the rest, up to Calm
    // merge's 2 Ratio - 1, as before
    let whole = P.tier == 1u && home < 0.0 && GF[GF_DIST(c)] >= P.tierDepth - 1.0;
    let small = mass < f32(2u * P.ratio) - 0.5;
    let pointer = P.calm == 1u && GF[GF_CALM(c)] < -0.5; // within the pointer's reach and half again: all split
    let low = (P.calm == 1u || P.tier == 1u) && byFloor(c);
    go = pointer || low || !(whole || (small && (deep || calm)));
  }
  if (!go) { return; }
  let need = u32(mass + 0.5) - 1u;
  let top = atomicSub(&A[FREE_TOP()], need);
  if (top < need || top > P.n) { atomicAdd(&A[FREE_TOP()], need); return; } // never (the stack holds what merging freed)
  let a = 0.5 * P.spacing;
  let v = V[VEL(i)];
  let prev = V[PREV(i)];
  let t = F[TEMP(i)];
  // more than 8: a lattice of n by n by n a spacing apart, its first need + 1 points taken in a stride
  // that spreads them, less their mean, so the middle stays put
  let nl = u32(ceil(pow(mass - 0.5, 1.0 / 3.0)));
  // (a group under 8, Calm merge's least, takes the cube's first corners, also less their mean)
  var mid = vec3f(0.0);
  for (var k = 0u; k <= need; k++) { mid += select(CUBE[k & 7u] * a, lattice(k, nl) * P.spacing, need >= 8u); }
  mid /= f32(need + 1u);
  for (var k = 0u; k <= need; k++) {
    let j = select(U[FREE(top - need + k - 1u)], i, k == 0u);
    let off = select(CUBE[k & 7u] * a, lattice(k, nl) * P.spacing, need >= 8u) - mid;
    V[POS(j)] = vec4f(pos.xyz + off, t);
    V[PX(j)] = vec4f(pos.xyz + off, 0.0);
    V[PREV(j)] = vec4f(prev.xyz + off, prev.w);
    V[VEL(j)] = v;
    V[DELTA(j)] = vec4f(0.0);
    F[TEMP(j)] = t;
    F[HOME(j)] = home; // the merged particle's pot (Calm merge), or -1
    F[MASS(j)] = 1.0;
    F[DENS(j)] = F[DENS(i)]; F[LDENS(j)] = F[LDENS(i)]; F[PRESS(j)] = F[PRESS(i)]; F[NEAR(j)] = F[NEAR(i)]; F[NCOUNT(j)] = F[NCOUNT(i)];
    GF[GF_FLAG(j)] = 1.0;
  }
}
@compute @workgroup_size(${WG})
fn mergeCells(@builtin(global_invocation_id) id: vec3u) {
  let c = id.x;
  if (c >= P.cells || P.merge == 0u) { return; }
  let deep = P.deep == 1u && GF[GF_DIST(c)] >= P.mergeDepth + 2.0;
  let calm = P.calm == 1u && GF[GF_CALM(c)] > 1.5;
  if (!deep && !calm) { return; }
  let a = U[CELLSTART(c)];
  let b = U[CELLSTART(c + 1u)];
  var group: array<u32, 8>;
  var g = 0u;
  for (var k = a; k < b; k++) {
    let i = U[SORTED(k)];
    let home = F[HOME(i)];
    // a calm cell's band merges too, and its lava in a pot (a group in one pot, the pot not lit)
    if (F[MASS(i)] != 1.0 || (!calm && (GF[GF_FLAG(i)] < 0.5 || home >= 0.0)) || litPot(home)) { continue; }
    if (g > 0u && home != F[HOME(group[0])]) { continue; }
    // only lava near the group's first one's temperature (Merge heat, of gravity): a hot thread
    // rising through the pool merged with the cold round it lost its lift, and the merged lamp's
    // plumes stalled (free pieces 0.5 against 1.2, falls 11k against 35k a minute)
    if (g > 0u && abs(F[TEMP(i)] - F[TEMP(group[0])]) > P.mergeHeat * P.gravity) { continue; }
    group[g] = i;
    g++;
    if (g < P.ratio) { continue; }
    g = 0u;
    var pos = vec3f(0.0); var prev = vec4f(0.0); var vel = vec3f(0.0); var t = 0.0;
    for (var m = 0u; m < P.ratio; m++) {
      let j = group[m];
      pos += V[POS(j)].xyz; prev += V[PREV(j)]; vel += V[VEL(j)].xyz; t += F[TEMP(j)];
    }
    let r = f32(P.ratio);
    pos /= r; prev /= r; vel /= r; t /= r;
    let head = group[0];
    V[POS(head)] = vec4f(pos, t); V[PX(head)] = vec4f(pos, 0.0); V[PREV(head)] = prev; V[VEL(head)] = vec4f(vel, 0.0);
    F[TEMP(head)] = t; F[MASS(head)] = r; GF[GF_FLAG(head)] = 1.0;
    for (var m = 1u; m < P.ratio; m++) {
      let j = group[m];
      F[MASS(j)] = 0.0; V[POS(j)] = GRAVE; V[PREV(j)] = GRAVE; GF[GF_FLAG(j)] = 0.0;
      U[FREE(atomicAdd(&A[FREE_TOP()], 1u))] = j;
    }
  }
}

// Calm merge's and Deep tier's merging (mergeCells is Merge's, kept as it was): in a cell deep in the
// bulk (Merge), calm (Calm merge) or Deep tier deep (Deep tier), the cell's units that may merge (the
// bulk's, or any but a lit pot's in a calm cell; one pot or none; within Merge heat of the first's
// temperature) are fused Ratio at a time, and those left over (under Ratio) into the last one made or
// a merged particle already there, up to 2 Ratio - 1, or with none there (a calm cell) two or more
// into one of their own, so a cell does not keep a few units for want of a group. Deep tier: everything in the cell (merged particles too) fused into one, up to TIER_MAX.
const TIER_MAX = 64.0;
fn fuse(h: u32, js: ptr<function, array<u32, 48>>, k0: u32, k1: u32) {
  var M = F[MASS(h)];
  var pos = V[POS(h)].xyz * M; var prev = V[PREV(h)] * M; var vel = V[VEL(h)].xyz * M; var t = F[TEMP(h)] * M;
  for (var k = k0; k < k1; k++) {
    let j = (*js)[k];
    let m = F[MASS(j)];
    pos += V[POS(j)].xyz * m; prev += V[PREV(j)] * m; vel += V[VEL(j)].xyz * m; t += F[TEMP(j)] * m;
    M += m;
    F[MASS(j)] = 0.0; V[POS(j)] = GRAVE; V[PREV(j)] = GRAVE; GF[GF_FLAG(j)] = 0.0;
    U[FREE(atomicAdd(&A[FREE_TOP()], 1u))] = j;
  }
  pos /= M; prev /= M; vel /= M; t /= M;
  V[POS(h)] = vec4f(pos, t); V[PX(h)] = vec4f(pos, 0.0); V[PREV(h)] = prev; V[VEL(h)] = vec4f(vel, 0.0);
  F[TEMP(h)] = t; F[MASS(h)] = M; GF[GF_FLAG(h)] = 1.0;
}
@compute @workgroup_size(${WG})
fn mergeCalm(@builtin(global_invocation_id) id: vec3u) {
  let c = id.x;
  if (c >= P.cells || P.merge == 0u) { return; }
  let dist = GF[GF_DIST(c)];
  let whole = P.tier == 1u && P.deep == 1u && dist >= P.tierDepth;
  let deep = P.deep == 1u && dist >= P.mergeDepth + 2.0;
  let calm = P.calm == 1u && GF[GF_CALM(c)] > 1.5;
  if ((!deep && !calm && !whole) || (P.calm == 1u && GF[GF_CALM(c)] < -0.5) || byFloor(c)) { return; }
  var us: array<u32, 48>; // units
  var ms: array<u32, 48>; // merged
  var nu = 0u;
  var nm = 0u;
  var h0 = 0.0;
  var t0 = 0.0;
  var first = true;
  for (var k = U[CELLSTART(c)]; k < U[CELLSTART(c + 1u)]; k++) {
    let i = U[SORTED(k)];
    let m = F[MASS(i)];
    if (m <= 0.0) { continue; }
    let home = F[HOME(i)];
    if ((!calm && (GF[GF_FLAG(i)] < 0.5 || home >= 0.0)) || litPot(home)) { continue; }
    if (!first && (home != h0 || abs(F[TEMP(i)] - t0) > P.mergeHeat * P.gravity)) { continue; }
    if (first) { first = false; h0 = home; t0 = F[TEMP(i)]; }
    if (m == 1.0) { if (nu < 48u) { us[nu] = i; nu++; } } else if (nm < 48u) { ms[nm] = i; nm++; }
  }
  if (whole && h0 < 0.0) {
    // one a cell: into the heaviest... the first merged one, or the first unit
    var all: array<u32, 48>;
    var n = 0u;
    var M = 0.0;
    var h = 0xffffffffu;
    if (nm > 0u) { h = ms[0]; M = F[MASS(h)]; }
    for (var k = select(0u, 1u, nm > 0u); k < nm; k++) { let m = F[MASS(ms[k])]; if (M + m <= TIER_MAX && n < 48u) { all[n] = ms[k]; n++; M += m; } }
    for (var k = 0u; k < nu; k++) {
      if (h == 0xffffffffu) { h = us[k]; M = 1.0; continue; }
      if (M + 1.0 <= TIER_MAX && n < 48u) { all[n] = us[k]; n++; M += 1.0; }
    }
    if (h != 0xffffffffu && n > 0u) { fuse(h, &all, 0u, n); }
    return;
  }
  let R = P.ratio;
  let groups = nu / R;
  var last = 0xffffffffu;
  for (var g = 0u; g < groups; g++) { last = us[g * R]; fuse(last, &us, g * R + 1u, g * R + R); }
  let left = nu - groups * R;
  if (left == 0u) { return; }
  let cap = f32(2u * R - 1u);
  if (last == 0xffffffffu) {
    for (var k = 0u; k < nm; k++) { if (F[MASS(ms[k])] + f32(left) <= cap) { last = ms[k]; break; } }
  }
  if (last != 0xffffffffu && F[MASS(last)] + f32(left) <= cap) { fuse(last, &us, groups * R, nu); return; }
  // none to join: two or more left over make one of their own (Calm merge, where the surface's cells
  // hold a few)
  if (calm && left >= 2u) { fuse(us[groups * R], &us, groups * R + 1u, nu); }
}

// Calm merge (Robert: "big blobs get fewer particles inside? Big particles would have to shrink back to
// normal size as they moved toward the edge"; then 90% fewer): the band merged too where the lava is
// calm, so the surface itself is coarse where nothing happens to it. A cell is calm (GF_CALM 2) when
// its lava is slow (the mass weighted mean of how fast its particles moved this step under Calm speed),
// not sheared (no next cell's mean off it by Calm shear or more: a velocity gradient over a cell; a
// particle's own move is mostly the relaxation's jitter), thick (the cells round it, 3 by 3 by 3,
// full by Calm thickness on average, so a flat pool top reads about a half and a thread, a neck or a
// droplet near nothing: they stay fine; a pot's cells count by their fill), and the pointer's reach (each touch's, the
// pointer hovering too: main.js touches, its velocity times Calm lead ahead of it) at least half again
// away; within that (GF_CALM -1) every merged particle splits, the deep bulk's and Deep tier's too, and
// nothing merges. It stays merged at 1: twice the speed and the shear, three quarters of the thickness. A merged particle beside the band is bulk (moved by the grid), and the band's walks
// count it as the units it carries (mOf), so the relaxation round it sees the same lava. The pots'
// lava merges too (a group within one pot, its home kept through the split), but never in a lit pot.
// how fast a particle moved this step (VEL is not it: in the band it is the buoyancy's pull, a cold
// particle's a steady sink the relaxation holds up)
fn moved(i: u32) -> vec3f { return (V[POS(i)].xyz - V[PREV(i)].xyz) / P.dt; }
// a cell within 1.5 cells of the floor's line, either side: Calm merge and Deep tier leave its lava
// fine, since the floor's heat goes to the lava nearest it (falling as one over the height, and more within
// a particle size), and a merged particle's middle sits higher than its lowest units. Added when the merged
// lamp ran colder (mean temperature 128 against 150, seed 1); it did not explain it (125 with it)
fn byFloor(k: u32) -> bool { let x = P.origin.xyz + (vec3f(cellAt(k)) + 0.5) * P.origin.w; return abs(x.y - floorAt(x.z)) < 1.5 * P.origin.w; }
fn cellMove(k: u32) -> vec3f { let b = GF_MOVE(k); return vec3f(GF[b], GF[b + 1u], GF[b + 2u]); }
// The cells' mean move this step (mass weighted), for Calm merge: one particle's move is mostly the
// relaxation's jitter (about 2 spacings a second in the band), a cell's mean of 17 is the flow
@compute @workgroup_size(${WG})
fn cellMotion(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k >= P.cells) { return; }
  var vm = vec3f(0.0);
  var mt = 0.0;
  for (var j = U[CELLSTART(k)]; j < U[CELLSTART(k + 1u)]; j++) { let i = U[SORTED(j)]; let m = F[MASS(i)]; vm += m * moved(i); mt += m; }
  vm /= max(mt, 1e-6);
  let b = GF_MOVE(k);
  GF[b] = vm.x; GF[b + 1u] = vm.y; GF[b + 2u] = vm.z;
}
// a particle in a pot that is lit (its lava about to rise): never merged, split if merged
fn litPot(home: f32) -> bool {
  if (home < 0.0) { return false; }
  for (var e = 0u; e < P.elements; e++) { if (W.el[e].pot == home && W.el[e].glow > 0.0) { return true; } }
  return false;
}
@compute @workgroup_size(${WG})
fn calmCells(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x;
  if (k >= P.cells) { return; }
  var score = 0.0;
  let a = U[CELLSTART(k)];
  let b = U[CELLSTART(k + 1u)];
  if (P.calm == 1u && GF[GF_STATIC(k)] != 1.0 && b > a && !byFloor(k)) {
    let q = cellAt(k);
    var th = 0.0;
    for (var o = 0u; o < 27u; o++) {
      let n = q + vec3i(i32(o % 3u), i32((o / 3u) % 3u), i32(o / 9u)) - vec3i(1);
      var e = 1.0;
      if (cellValid(n)) { let su = GF[GF_SUP(cellIndex(n))]; e = select(select(su, 1.0, su > 1.5), su - 3.0, su > 2.5); }
      th += e;
    }
    th /= 27.0;
    let vm = cellMove(k);
    var spread = 0.0;
    for (var c = 0u; c < 6u; c++) {
      let n = q + axisOf(c / 2u) * select(-1, 1, (c & 1u) == 1u);
      if (!cellValid(n)) { continue; }
      let kn = cellIndex(n);
      if (U[CELLSTART(kn + 1u)] > U[CELLSTART(kn)]) { spread = max(spread, length(cellMove(kn) - vm)); }
    }
    let x = P.origin.xyz + (vec3f(q) + 0.5) * P.origin.w;
    var near = 1e9;
    for (var t = 0u; t < P.touches; t++) {
      let tc = W.t[t];
      let rel = x - tc.o.xyz;
      let along = dot(rel, tc.d.xyz);
      if (along <= 0.0) { continue; }
      near = min(near, length(rel - tc.d.xyz * along) / max(tc.reach, 1e-3));
    }
    let speed = length(vm);
    let strict = speed < P.calmSpeed && spread < P.calmShear && th >= P.calmThick;
    let loose = speed < 2.0 * P.calmSpeed && spread < 2.0 * P.calmShear && th >= 0.75 * P.calmThick;
    score = select(select(select(0.0, 1.0, loose), 2.0, strict), -1.0, near <= 1.5);
  }
  GF[GF_CALM(k)] = score;
}

// Band by reach: the cells' support (GF_SUP) read trilinearly at Band cells from the particle itself,
// along the axes and the diagonals; bulk when every reading is full. Band by cell asked it of every
// cell within Band of the particle's cell, which put the band's inner edge one and a half to two cells
// under the surface; here it sits Band under it, and Band can be a fraction. A sample sees cells on its
// own side of the floor's (the ceiling's) line only: in the tank a pot's cells read empty, so the lava
// over a mouth stays band as it was (with pot cells full the pool over the mouths went bulk and fewer
// blobs rose: the grid's cell, 2.45 spacings, cannot hold a hot thread rising past cold lava sinking
// in a neck a cell or two wide, PIC averages the two to nothing); in a pot the tank's read empty, and
// only lava deeper than Pot bulk cells under the line may be bulk.
const DIAG = 0.57735027;
fn supportAt(x: vec3f, potSide: bool, open: bool) -> f32 {
  let f = (x - P.origin.xyz) / P.origin.w - vec3f(0.5);
  let b = vec3i(floor(f));
  let fr = f - floor(f);
  var s = 0.0;
  for (var o = 0u; o < 8u; o++) {
    let d = cornerOf(o);
    let q = b + d;
    var v = 1.0; // past the grid: closed
    if (cellValid(q)) {
      let e = GF[GF_SUP(cellIndex(q))];
      if (e > 2.5) { v = select(select(0.0, e - 3.0, potSide), e - 3.0, open); }
      else if (e < 1.5) { v = select(select(e, 0.0, potSide), e, open); }
    }
    s += tri3(fr, d) * v;
  }
  return s;
}
// The honeycombs: the line is open where no cell is lit near. A pot's mouth is a spot on the floor; the
// honeycomb is every spot, so reading every cell as empty from the pool (and the pool from a cell) put
// the pool's bottom layer and every cell's top layer in the band: 152k band particles against the pots'
// 68k at Robert's link (546k, FLIP N RELAX), the step 12.5 ms against 7.5. Now the pool over a cell and
// the cell's lava read across the line as it is (both may be bulk) unless a lit cell of that honeycomb
// is within two cells, where the hot thread needs the band as the pots' mouths do.
fn litNear(p: vec3f, isFloor: bool) -> bool {
  let nc = f32(P.nCeil);
  for (var e = 0u; e < P.elements; e++) {
    let el = W.el[e];
    if (el.glow <= 0.0 || (el.pot >= nc) != isFloor) { continue; }
    if (length(p.xz - vec2f(el.x, el.z)) < 2.0 * el.radius) { return true; }
  }
  return false;
}
fn reachBulk(p: vec3f, home: f32) -> bool {
  let inPot = home >= 0.0;
  var open = false;
  if (P.hex > 0.5) {
    let reach = (P.bandR + 1.0) * P.origin.w;
    let toFloor = abs(p.y - floorAt(p.z));
    let toCeil = abs(ceilAt(p.z) - p.y);
    open = (toFloor > reach && toCeil > reach) || !litNear(p, toFloor < toCeil);
  }
  if (inPot && P.potBulk <= 0.0) { return false; }
  if (inPot && !open) {
    let depth = select(p.y - ceilAt(p.z), floorAt(p.z) - p.y, home >= f32(P.nCeil));
    if (depth < P.potBulk * P.origin.w) { return false; }
  }
  let r = P.bandR * P.origin.w;
  for (var k = 0u; k < 14u; k++) {
    var d: vec3f;
    if (k < 6u) { d = vec3f(axisOf(k / 2u)) * select(-1.0, 1.0, (k & 1u) == 1u); }
    else { let o = cornerOf(k - 6u); d = (vec3f(o) * 2.0 - 1.0) * DIAG; }
    if (supportAt(p + d * r, inPot, open) < P.fullFrac) { return false; }
  }
  return true;
}
// Grid to the bulk's particles: the FLIP / PIC blend, the move redone at the solved velocity (the
// fingers' push kept), the density and pressures the band reads from them taken from the cells'
// weight (a uniform packing of w particles a cell has sum (1 - r/R)^2 = 4 pi w / 30, and the near
// sum 4 pi w / 60, as the cell is a radius).
// The fast grid also lists the band (BAND_LIST, in each workgroup's sorted order, a workgroup's run
// placed by one atomic), so the band's walks run packed: a workgroup of the sorted particles at the
// surface held a few band particles among many bulk ones and cost as much as a full band one, so a
// thinner band had saved nothing (measured: bulk 47% to 64% of the particles, step 7.4 to 7.6 ms).
// The bulk's conduction is done here then, and the band's passes visit the list only.
var<workgroup> wband: array<u32, ${WG}>;
var<workgroup> wbase: u32;
@compute @workgroup_size(${WG})
fn g2p(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lid: u32) {
  var band = 0u;
  var i = 0u;
  if (id.x < LIVE()) {
    i = U[SORTED(id.x)];
    band = select(1u, 0u, g2pOne(i));
  }
  if (P.listed == 0u) { return; }
  wband[lid] = band;
  workgroupBarrier();
  for (var off = 1u; off < ${WG}u; off = off << 1u) {
    var v = 0u;
    if (lid >= off) { v = wband[lid - off]; }
    workgroupBarrier();
    wband[lid] += v;
    workgroupBarrier();
  }
  if (lid == ${WG}u - 1u) { wbase = u32(atomicAdd(&GA[BAND_COUNT()], i32(wband[lid]))); }
  let base = workgroupUniformLoad(&wbase);
  if (band == 1u) { U[BAND_LIST(base + wband[lid] - 1u)] = i; }
}
fn g2pOne(i: u32) -> bool {
  let p = V[POS(i)].xyz;
  var inside = false;
  let home = F[HOME(i)];
  // the pots' lava (Pot bulk) by reach either way
  if (F[MASS(i)] > 1.0) { inside = true; } // a merged particle: split at the step's end if it should not be
  else if (P.byReach == 0u && home < 0.0) { inside = GF[GF_FULL(cellIndex(cellOf3(p)))] > 0.5; }
  else { inside = reachBulk(p, home); }
  GF[GF_FLAG(i)] = select(0.0, 1.0, inside);
  if (!inside) { return false; }
  let vel = V[VEL(i)].xyz;
  let vg = sampleGrid(0u, p);
  var v = mix(vg, vel + vg - sampleGrid(3u, p), P.flip);
  let speed = length(v);
  let limit = P.cap * P.gravity;
  if (speed > limit) { v *= limit / speed; }
  let q = contain(i, p + (v - vel) * P.dt);
  var t = F[TEMP(i)];
  let cs = sampleCells(p);
  if (P.listed == 1u) { t += P.conduction * P.gridConduct * (cs.y - t); F[TEMP(i)] = t; }
  V[POS(i)] = vec4f(q, t);
  V[VEL(i)] = vec4f(v, 0.0);
  V[DELTA(i)] = vec4f(0.0);
  let w = cs.x;
  let d = w * 0.41888;
  F[DENS(i)] = d;
  F[LDENS(i)] = d;
  F[NCOUNT(i)] = 99.0; // the bulk: never a neck
  F[PRESS(i)] = P.stiffness * (d - P.rest);
  F[NEAR(i)] = P.near * w * 0.20944;
  atomicAdd(&A[MEAN()], u32(d * 64.0 * F[MASS(i)] * P.passes)); // as often as the band adds itself, once a density pass
  return true;
}
`

// The profiler's names for the dispatches (profile.js; a phase's own name is step's)
const LABELS = {
  drift: 'heat and move',
  clearCells: 'count', countCells: 'count', scanBlocks: 'scan', scanSums: 'scan', scanAdd: 'scan', scatter: 'scatter',
  gather1: 'reorder', put1: 'reorder', gather2: 'reorder', put2: 'reorder', gather3: 'reorder', put3: 'reorder', resetFree: 'free slots',
  staticCells: 'solid cells', clearGrid: 'clear', p2g: 'splat', gridNodes: 'cells and faces', gridCells: 'cells', gridFaces: 'faces', classify: 'band cells',
  cellPrep: 'band and divergence', divergence: 'divergence', solveRed: 'sweeps', solveBlack: 'sweeps', project: 'project',
  g2p: 'velocity and band list',
  nbrBuild: 'neighbour list', density: 'density', relax: 'relax', copyPos: 'copy',
  kick: 'kick', viscConduct: 'viscosity and heat', copyBoth: 'copy',
  erode: 'depth', split: 'split', mergeCells: 'merge', kickVisc: 'kick and viscosity', calmCells: 'calm', cellMotion: 'calm', mergeCalm: 'merge'
}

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
// The firing's knobs (see createSim's firing): heatSpots the Period, elementLife the Duration,
// elementRate the clocks' lightings a Period; groups and drops the grid's events a Period at the
// floor and the ceiling, spread (cells) and cap their size, chill the bottles' cooling over the heat.
export const FIRE_DEFAULTS = {
  heatSpots: SIM_DEFAULTS.heatSpots, elementLife: SIM_DEFAULTS.elementLife, elementHeat: SIM_DEFAULTS.elementHeat, elementRate: SIM_DEFAULTS.elementRate,
  groups: 1.25, drops: 2, spread: 1.5, cap: 12, chill: 1,
  // the honeycombs: firings and chillings a minute (Groups and Drops over Period, the pots' rates, as they were)
  rate: 5, chillRate: 8
}
// FLIP N RELAX's knobs (see the header). on: the hybrid, else Relax; band: the surface band, in grid
// cells (a radius each) that must all be full round a particle's cell for it to be bulk; flip: the
// bulk's FLIP share (the rest PIC, which is its viscosity); iters: red black sweeps of the pressure;
// packing: the share of a cell's density error the solve pushes out a step; bandNear: the band's near
// pressure, times Near. liquid and fullFrac: a cell's weight, of the rest density, to be lava and to
// count as full; omega the sweeps' over relaxation; gridConduct the bulk's conduction, of Conduct.
// restCell: the bulk's packing, particles a cell (a radius cubed), Relax's own pool's: measured 17.05,
// 17.39, 17.56, 17.65, 17.93 at lava time 10 to 51 (the lattice it starts from is 14.7). Tried first,
// the bulk's own running mean as the target (pilot one's mean taken out): it crept 14.6 to 16.3 in 60
// s two sided, and fell to 11.8 one sided as the pool swelled.
// Robert's first tune ("this is what's looking good so far, for FLIP N RELAX. Let's start here"): FLIP 0 (pure
// PIC, a thick calm bulk), 8 sweeps, Packing 0.5; the pilot's were FLIP 0.5, 20 sweeps, Packing 0.1.
export const HYBRID_DEFAULTS = { tier: false, tierDepth: 3, calm: false, calmSpeed: 6, calmShear: 6, calmThick: 0.4, skin: 1.0, walkFuse: true, walkKV: false, bandIters: 2, restCell: 17.5, on: false, band: 1, flip: 0, iters: 8, packing: 0.5, suck: true, bandNear: 1, fast: true, bandBy: 'reach', potBulk: 1, merge: false, ratio: 8, mergeDepth: 1, mergeHeat: 0.05, liquid: 0.3, fullFrac: 0.5, omega: 1.5, gridConduct: 0.4 }
const MERGE_RATIOS = [2, 4, 8]
const ELEMENT_HEAT = [3, 8]
const ELEMENT_LIFE = [5, 15]
const WARMUP = 0.5
const FIRST_BOOST = 1.5
const HEAT_REF_H = 100 * SPACING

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
  const nodes = (cols + 1) * (rows + 1) * (layers + 1) // FLIP N RELAX's faces

  // The lava: a slab pool deep on the floor at the rest spacing, jittered, and every floor pot full
  // (simulation.js fill: the floor bottles' worth inside them, the rest as a slab).
  const rnd = (() => { let s = (seed * 2654435761) >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } })()
  const pts = []
  const homes = []
  const jit = () => (rnd() - 0.5) * 0.2 * spacing
  const insideTank = p => {
    if (geo.kind === 'cylinder') { if (Math.hypot(p[0], p[2]) > (geo.radiusAt ? geo.radiusAt(p[1]) : geo.radius) - 0.3 * spacing) return false } else {
      for (const k of [0, 1, 4, 5]) { const pl = geo.planes[k]; if (pl.n[0] * p[0] + pl.n[1] * p[1] + pl.n[2] * p[2] > pl.d - 0.3 * spacing) return false }
    }
    return p[1] > geo.floorAt(p[2]) + 0.3 * spacing && p[1] < geo.ceilAt(p[2])
  }
  const poolTop = pool * geo.refH + (geo.hidden || 0) // the floor hidden under the screen (geometry.js under): as deep as that more, so the visible pool is the same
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
  const honey = layout.kind === 'honeycomb'
  // the heating honeycomb's cells full (hex.js), as the floor's pots, the cooling honeycomb's empty
  if (honey) {
    const h = layout.honey
    const m = 0.3 * spacing
    for (const c of layout.floor) {
      const line = geo.floorAt(c.z)
      for (let y = line - h.depth + 0.5 * spacing; y < line; y += spacing) {
        for (let z = c.z - 2 * h.a / Math.sqrt(3) + 0.5 * spacing; z < c.z + 2 * h.a / Math.sqrt(3); z += spacing) {
          for (let x = c.x - h.a + 0.5 * spacing; x < c.x + h.a; x += spacing) {
            const p = [x + jit(), y + jit(), z + jit()]
            if (!inCell(layout, c, p, geo, m)) continue
            pts.push(p); homes.push(c.id)
          }
        }
      }
    }
  }
  layout.pots.forEach((b, k) => {
    if (!b.row) return
    const [xr, zr] = potExtent(b, round)
    const reachY = Math.max(b.cy + b.reach, b.neckEnd)
    for (let y = geo.floorMin - reachY; y < geo.floorAt(b.z); y += spacing) {
      for (let z = b.z - zr + 0.5 * spacing; z < b.z + zr; z += spacing) {
        for (let x = b.x - xr + 0.5 * spacing; x < b.x + xr; x += spacing) {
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
  // The heat in a step (the lit cells', the floor's, a finger's) in the temperature's own units, which
  // scale with the height in spacings as gravity (what floats), Max temp and the cooling do. Before
  // 2026-11-20 it did not: one 7 cluster fired at Heat 1 brought its lava to 2.11, 1.53 and 1.28 of what
  // floats at Grain 60, 100 and 160 (Relax), and sent 57%, 14% and 3% of the lamp's lava up past a
  // third of the height (at 160 the cells kept 88% of theirs). HEAT_REF_H the height the 2D lamp's
  // constants were tuned at here (Grain 100's), so Grain 100 is as it was
  const heatUnit = geo.refH / HEAT_REF_H
  const nbCap = Math.ceil(n * NB_SHARE / WG) * WG

  const module = device.createShaderModule({ code: SHADER, label: 'tank3d sim' })
  module.getCompilationInfo().then(info => { for (const m of info.messages) if (m.type === 'error') console.error(`sim ${m.lineNum}:${m.linePos} ${m.message}`) })
  const entries = ['kickVisc', 'drift', 'clearCells', 'countCells', 'scanBlocks', 'scanSums', 'scanAdd', 'scatter', 'density', 'relax', 'copyPos', 'kick', 'viscConduct', 'copyBoth', 'gather1', 'put1', 'gather2', 'put2', 'gather3', 'put3', 'clearGrid', 'staticCells', 'p2g', 'gridCells', 'gridFaces', 'classify', 'divergence', 'solveRed', 'solveBlack', 'project', 'g2p', 'gridNodes', 'cellPrep', 'nbrBuild', 'resetFree', 'erode', 'split', 'mergeCells', 'calmCells', 'cellMotion', 'mergeCalm']
  const layout0 = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ...[2, 3, 4, 5].map(binding => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } })),
      { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ...[8, 9, 10].map(binding => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } }))
    ]
  })
  const pl = device.createPipelineLayout({ bindGroupLayouts: [layout0] })
  const pipes = {}
  for (const name of entries) pipes[name] = device.createComputePipeline({ layout: pl, compute: { module, entryPoint: name } })
  const storage = size => device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST })
  const vec4Bytes = capacity * 16
  const WORLD_BYTES = MAX_ELEMENTS * 32 + MAX_TOUCHES * 64
  const buffers = {
    params: device.createBuffer({ size: 384, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    world: device.createBuffer({ size: WORLD_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    V: storage(7 * vec4Bytes),
    F: storage(9 * capacity * 4),
    U: storage((4 * capacity + cells + 1 + Math.ceil(cells / 1024)) * 4),
    A: storage((cells + 1 + COUNTERS + 1) * 4),
    BOT: storage(Math.max(MAX_POTS * POT_FLOATS, honey ? hexTable(layout).length : 0) * 4),
    G: device.createBuffer({ size: 20 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    GA: storage((8 * nodes + 2) * 4),
    GF: storage((20 * nodes + capacity + 1) * 4),
    NB: storage(nbCap * (MAXN + 1) * 4)
  }
  const order = ['params', 'world', 'V', 'F', 'U', 'A', 'BOT', 'G', 'GA', 'GF', 'NB']
  const bindGroup = device.createBindGroup({ layout: layout0, entries: order.map((name, binding) => ({ binding, resource: { buffer: buffers[name] } })) })
  {
    const pos = new Float32Array(capacity * 4)
    pts.forEach((p, k) => pos.set([p[0], p[1], p[2], 0.8 * gravity], 4 * k))
    device.queue.writeBuffer(buffers.V, 0, pos)
    device.queue.writeBuffer(buffers.V, 4 * vec4Bytes, pos)
    device.queue.writeBuffer(buffers.V, 6 * vec4Bytes, pos)
    const f = new Float32Array(7 * capacity)
    f.fill(0.8 * gravity, 0, capacity)
    f.fill(1, 6 * capacity, 6 * capacity + n) // every particle a unit of lava
    homes.forEach((h, k) => { f[5 * capacity + k] = h })
    device.queue.writeBuffer(buffers.F, 0, f)
    device.queue.writeBuffer(buffers.BOT, 0, honey ? hexTable(layout) : potTable(layout.pots))
    const g = new Float32Array(20 * 4)
    geo.planes.forEach((q, k) => { g.set([...q.n, q.d], 4 * k); g.set([...q.t1, 0], 24 + 4 * k); g.set([...q.t2, 0], 48 + 4 * k) })
    g.set(geo.lines, 72)
    g.set(geo.lamp || [0, 0, 0, 0], 76)
    device.queue.writeBuffer(buffers.G, 0, g)
  }

  // The firing. Two ways:
  //   clocks (the random layout's): simulation.js step with ELEMENTS_ARE_CUPS, each floor pot on its
  //     own clock, elementRate lightings per heatSpots seconds shared out by weight.
  //   groups (the grid's; Robert: "then we also need the firing strategy to pick one plus some
  //     neighbors on a normal distribution to trigger lava blobs to fire"): an event picks one unlit
  //     pot at random, every other unlit pot joins it with a chance exp(-d^2 / (2 Spread^2)), d its
  //     distance from the first in grid cells (x in cells across, z in rows; the noise: real distance
//     in its unit, pots.js layoutNoise), the nearest Cap of them
  //     kept, and all light together at one heat and for one life, so their lava rises as one blob from
  //     wherever the first pot was. Events come every Period / Groups seconds (Period the 2D lamp's
  //     Heat, 15 s), each wait 0.5 to 1.5 of that as the 2D clocks draw theirs; a life is the 2D
  //     lamp's Burn draw (a third of Duration to Duration) and the heat its Element draw (3/8 of it to
  //     it), the first event at the end of the warm up and 1.5 times hotter, as the 2D kick off. The
  //     ceiling's bottles the same on their own clock (Drops per Period): a chilled bottle's lava cools
  //     by the heat's draw times Chill a step (the same sine over its life), and the lava under its
  //     mouth by a Gaussian, so a group's lava goes cold and heavy together and drops as one.
  const elements = layout.elements
  const chillers = layout.chillers || []
  const grid = layout.grid
  let heaterTime = 0
  let kicked = false
  let chillKicked = false
  const randomRange = (a, b) => a + (b - a) * rnd()
  const fired = [] // the groups' log, for measuring: { t, chill, pots, x, z, heat, life }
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
  function tickClocks (o) {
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
    }
  }
  function pickGroup (list, o) {
    const free = list.filter(el => !(el.heat > 0))
    if (!free.length) return []
    const first = free[Math.floor(rnd() * free.length)]
    const sd = Math.max(1e-3, o.spread)
    // the grid's cells; the noise's real distance in its unit (pots.js layoutNoise); the random
    // layout has none, so a cell is taken as 150 units (about a pot)
    const cx = grid ? grid.unit || grid.cx : 150
    const cz = grid ? grid.unit || grid.cz : 150
    const out = [{ el: first, d: 0 }]
    for (const el of free) {
      if (el === first) continue
      const d = Math.hypot((el.x - first.x) / cx, (el.z - first.z) / cz)
      if (rnd() < Math.exp(-d * d / (2 * sd * sd))) out.push({ el, d })
    }
    out.sort((a, b) => a.d - b.d)
    return out.slice(0, Math.max(1, Math.round(o.cap))).map(g => g.el)
  }
  function fireGroup (list, o, chill) {
    const group = pickGroup(list, o)
    if (!group.length) return
    const boost = chill || kicked ? 1 : FIRST_BOOST
    const heat = randomRange(o.elementHeat * ELEMENT_HEAT[0] / ELEMENT_HEAT[1], o.elementHeat) * boost * (chill ? o.chill : 1)
    const life = randomRange(o.elementLife * ELEMENT_LIFE[0] / ELEMENT_LIFE[1], o.elementLife)
    for (const el of group) {
      el.heat = heat; el.start = heaterTime; el.life = life
      el.half = el.coreMax; el.halfZ = round ? el.coreMax : el.halfT
    }
    const mean = k => group.reduce((s, el) => s + el[k], 0) / group.length
    fired.push({ t: +heaterTime.toFixed(2), chill, pots: group.length, x: Math.round(mean('x')), z: Math.round(mean('z')), heat: +heat.toFixed(2), life: +life.toFixed(2) })
    if (fired.length > 500) fired.shift()
  }
  const clocks = { heat: 0, chill: 0 }
  function tickGroups (o) {
    const wait = rate => o.heatSpots / Math.max(1e-3, rate) * randomRange(0.5, 1.5)
    for (const el of [...elements, ...chillers]) if (el.heat > 0 && heaterTime - el.start > el.life) el.heat = 0
    if (!kicked) { fireGroup(elements, o, false); kicked = true; clocks.heat = heaterTime + wait(o.groups) }
    if (!chillKicked) { chillKicked = true; clocks.chill = heaterTime + wait(o.drops) * rnd() }
    if (o.groups > 0 && heaterTime >= clocks.heat) { fireGroup(elements, o, false); clocks.heat = heaterTime + wait(o.groups) }
    if (o.drops > 0 && chillers.length && heaterTime >= clocks.chill) { fireGroup(chillers, o, true); clocks.chill = heaterTime + wait(o.drops) }
  }
  // The honeycombs (hex.js, patterns.js). The floor's firings come from the Pattern (a cell and its
  // cluster, or a ring or a column of cells) and from anything that calls fire (music mode, a
  // measurement), each a { t, cells, heat, life } (patterns.js); the ceiling's: a cell at random and
  // its cluster, Chill rate a minute, chilled at Chill times the heat (the grid's drops). A firing's heat
  // and life are the 2D lamp's draws (Element heat from 3/8 of it to it, Duration from a third of it to
  // it) at Vary 1, their means at Vary 0 (the default: the same glob every time); the first firing 1.5
  // times hotter, as the 2D kick off.
  const queue = [] // fire()'s firings, waiting for their time
  const honeyClock = { k: 0, next: -1, chill: -1, pattern: null }
  const litCell = id => { const el = id < layout.nCeil ? chillers[id] : elements[id - layout.nCeil]; return !!(el && el.heat > 0) }
  function fireCells (ids, o, chill, heatScale = 1, life0 = null, given = false) {
    if (!ids.length) return
    const vary = Math.max(0, Math.min(1, o.vary ?? 0))
    const lo = ELEMENT_HEAT[0] / ELEMENT_HEAT[1]
    const heatDraw = o.elementHeat * ((1 - vary) * (1 + lo) / 2 + vary * randomRange(lo, 1))
    const lifeLo = ELEMENT_LIFE[0] / ELEMENT_LIFE[1]
    const lifeDraw = o.elementLife * ((1 - vary) * (1 + lifeLo) / 2 + vary * randomRange(lifeLo, 1))
    const boost = chill || kicked || given ? 1 : FIRST_BOOST
    if (!chill) kicked = true
    const heat = heatDraw * heatScale * boost * (chill ? o.chill : 1)
    const life = life0 ?? lifeDraw
    let x = 0; let z = 0; let n = 0
    for (const id of ids) {
      const el = chill ? chillers[id] : elements[id - layout.nCeil]
      if (!el) continue
      el.heat = heat; el.start = heaterTime; el.life = life
      x += el.x; z += el.z; n++
    }
    if (!n) return
    fired.push({ t: +heaterTime.toFixed(2), chill, pots: n, cells: ids.slice(0, 40), x: Math.round(x / n), z: Math.round(z / n), heat: +heat.toFixed(2), life: +life.toFixed(2) })
    if (fired.length > 500) fired.shift()
  }
  function tickHoney (o) {
    // Heat reach: how far up into the pool a lit cell's heat goes (the Gaussian's radius, of a cell)
    const reach = Math.max(0.05, o.reach ?? 1) * layout.honey.f
    for (const el of elements) el.radius = reach
    for (const el of chillers) el.radius = reach
    for (const el of elements) if (el.heat > 0 && heaterTime - el.start > el.life) el.heat = 0
    for (const el of chillers) if (el.heat > 0 && heaterTime - el.start > el.life) el.heat = 0
    const name = o.pattern || 'random'
    if (honeyClock.pattern !== name) { honeyClock.pattern = name; honeyClock.k = 0; honeyClock.next = heaterTime }
    // Fire rate and Chill rate, a minute. A pattern's firing leaves a cell that is still lit alone: lit
    // again, its heat started over from nothing (the glow a sine from its start); at 15 firings a minute
    // (Grain 100) 9 of the 105 cells lit were still lit from the firing before
    const rate = Math.max(0, o.rate ?? 5)
    if (name !== 'off' && rate > 0 && heaterTime >= honeyClock.next) {
      fireCells(patternCells(layout, name, honeyClock.k++, o.cluster ?? 7, rnd, litCell).filter(id => !litCell(id)), o, false)
      honeyClock.next = heaterTime + patternWait(name, { rate }, rnd)
    }
    const chillWait = () => 60 / Math.max(0.01, o.chillRate ?? 8) * randomRange(0.5, 1.5)
    if (honeyClock.chill < 0) honeyClock.chill = heaterTime + chillWait() * rnd()
    if (o.chillRate > 0 && chillers.length && heaterTime >= honeyClock.chill) {
      const free = layout.ceiling.filter(c => !litCell(c.id))
      const from = free.length ? free : layout.ceiling
      fireCells(clusterOf(layout, from[Math.floor(rnd() * from.length)].id, o.chillCluster ?? o.cluster ?? 7).filter(id => !litCell(id)), o, true)
      honeyClock.chill = heaterTime + chillWait()
    }
    while (queue.length && queue[0].t <= heaterTime) {
      const f = queue.shift()
      const ids = f.cells || []
      fireCells(ids.filter(id => id >= layout.nCeil), o, false, f.heat ?? 1, f.life ?? null, true)
      fireCells(ids.filter(id => id < layout.nCeil), o, true, f.heat ?? 1, f.life ?? null, true)
    }
  }
  function tickElements (dt, o) {
    heaterTime += dt
    if (heaterTime < WARMUP || !(o.heatSpots > 0)) { for (const el of elements) el.glow = 0; return }
    if (honey) tickHoney(o); else if (o.mode === 'groups') tickGroups(o); else tickClocks(o)
    for (const el of elements) el.glow = el.heat > 0 ? Math.sin(Math.PI * (heaterTime - el.start) / el.life) : 0
    for (const el of chillers) el.glow = el.heat > 0 ? Math.sin(Math.PI * (heaterTime - el.start) / el.life) : 0
  }
  let lit = []
  let staticDone = false
  let lastFast = false
  let merged = false // something may be merged: split it all back before anything else when Merge goes off
  const mergeOn = h => h.on && h.fast && (h.merge || h.calm) // Merge (the deep bulk) or Calm merge (the calm band too)

  const pdata = new ArrayBuffer(384)
  const pu = new Uint32Array(pdata)
  const pf = new Float32Array(pdata)
  const wdata = new ArrayBuffer(WORLD_BYTES)
  const wf = new Float32Array(wdata)
  const wu = new Uint32Array(wdata)
  let frame = 0
  const carry = [] // (pass, groups) => more dispatches in the reorder, SORTED still set (dots.js Origin)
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
    pu[28] = frame; pu[29] = lit.length; pu[30] = Math.min(MAX_TOUCHES, touches.length); pu[31] = cells
    pf[32] = Math.min(1, heaterTime / 2); pf[33] = d.floorHeat; pf[34] = d.floorGlow; pf[35] = o.heat * heatUnit
    pf[36] = o.kickSkin == null || o.kickSkin >= 3 ? d.kickBelow : o.kickSkin; pf[37] = d.fingerOverride; pu[38] = capacity; pu[39] = layout.nCeil
    pu[40] = layout.nFloor; pf[41] = round ? 1 : 0; pf[42] = geo.kindId; pf[43] = geo.radius || 0
    pf[44] = o.glass; pf[45] = d.wallPull; pf[46] = spacing; pf[47] = geo.span
    pf[48] = d.reserveCooling; pf[49] = d.glassConduction
    const h = { ...HYBRID_DEFAULTS, ...(o.hybrid || {}) }
    pu[52] = h.on ? 1 : 0; pu[53] = Math.round(h.band); pf[54] = h.flip; pf[55] = h.packing
    // the density passes a step (each adds every band particle to MEAN; g2p adds the bulk as often), for the kick's mean
    pf[60] = h.on && h.fast ? Math.max(1, Math.min(2, Math.round(h.bandIters))) : 2
    pf[50] = h.suck ? 1 : 0; pf[51] = h.restCell; pf[56] = h.liquid; pf[57] = h.fullFrac; pf[58] = h.omega; pf[59] = h.gridConduct
    if (h.on) pf[11] *= h.bandNear
    pu[53] = Math.max(1, Math.round(h.band)) // by cell (and the divergence's band) in whole cells
    pu[61] = h.bandBy === 'reach' ? 1 : 0; pf[62] = h.band; pf[63] = h.potBulk
    pu[67] = h.on && h.fast ? 1 : 0 // the band's list (the fast grid)
    pu[64] = mergeOn(h) ? 1 : 0; pu[65] = MERGE_RATIOS.includes(+h.ratio) ? +h.ratio : 8; pf[66] = Math.max(0, Math.round(h.mergeDepth)); pf[69] = h.mergeHeat
    pu[68] = nbCap
    pf[71] = h.skin // the list's reach, radii (HYBRID_DEFAULTS skin)
    pu[72] = mergeOn(h) && h.calm ? 1 : 0; pf[73] = h.calmSpeed * spacing; pf[74] = h.calmShear * spacing; pf[75] = h.calmThick
    pu[76] = mergeOn(h) && h.merge ? 1 : 0; pu[77] = mergeOn(h) && h.merge && h.tier ? 1 : 0; pf[78] = h.tierDepth
    pu[70] = h.on && h.fast && h.walkFuse ? 1 : 0 // WALK_FUSE
    if (honey) { const x = layout.honey; pf.set([1, x.f, x.a, x.depth, x.x0, x.z0, x.q0, x.r0, x.W, x.H, (2 * x.a / x.f) ** 2, 0], 80) } else pf.fill(0, 80, 92)
    device.queue.writeBuffer(buffers.params, 0, pdata)
    wf.fill(0)
    lit.forEach((el, k) => wf.set([el.x, el.z, el.radius, el.half, el.heat, el.glow, el.halfZ, el.pot], k * 8))
    touches.slice(0, MAX_TOUCHES).forEach((t, k) => {
      const b = MAX_ELEMENTS * 8 + k * 16
      wf.set([...t.o, 0, ...t.d, 0, ...t.v, t.radius], b)
      wu[b + 12] = t.mode
      wf[b + 13] = t.strength ?? 1
      wf[b + 14] = d.touchHeat * heatUnit
      wf[b + 15] = t.reach || 0
    })
    device.queue.writeBuffer(buffers.world, 0, wdata)
  }

  // prof: profile.js's profiler while it times this frame (each phase a pass, or a pass a dispatch), else null
  function step (encoder, dt, o, touches, prof = null) {
    tickElements(dt, { ...FIRE_DEFAULTS, mode: layout.grid ? 'groups' : 'clocks', ...(o.fire || {}) })
    lit = []
    for (const el of elements) if (el.heat > 0 && el.glow > 0 && lit.length < MAX_ELEMENTS) lit.push(el)
    for (const el of chillers) if (el.heat > 0 && el.glow > 0 && lit.length < MAX_ELEMENTS) lit.push(el)
    frame++
    writeParams(dt, o, touches)
    time += dt
    const groups = Math.ceil(n / WG)
    const cg = Math.ceil(cells / 1024)
    const phase = (name, fn) => { const ph = computePhase(encoder, prof, 'sim/' + name); fn(ph); ph.end() }
    const run = (ph, name, count) => ph.run(pipes[name], bindGroup, LABELS[name] || name, count)
    const hy0 = { ...HYBRID_DEFAULTS, ...(o.hybrid || {}) }
    if (merged && !mergeOn(hy0)) { phase('merge', p => run(p, 'split', groups)); merged = false } // Merge 0 in the params: split every one
    phase('drift', p => run(p, 'drift', groups))
    phase('sort', p => { run(p, 'clearCells', cg); run(p, 'countCells', groups); run(p, 'scanBlocks', cg); run(p, 'scanSums', 1); run(p, 'scanAdd', cg); run(p, 'scatter', groups); if (frame % 30 === 1) { for (const f of carry) f(p, groups); for (const g of ['gather1', 'put1', 'gather2', 'put2', 'gather3', 'put3']) run(p, g, groups); if (merged) run(p, 'resetFree', groups) } })
    const hy = { ...HYBRID_DEFAULTS, ...(o.hybrid || {}) }
    // FLIP N RELAX's three phases (in Relax empty: no pass at all)
    const nc = Math.ceil(cells / WG)
    const nn = Math.ceil(nodes / WG)
    // The fast grid (2 passes to the grid, 1 + 2 a sweep + 1 to solve, the band's neighbours listed)
    // or the pilot's (5, 2 + 2 a sweep, the band walking the cells). The fast grid's pass clears the
    // splat's atomics as it reads them, so a change to it clears them once.
    const tiled = hy.fast
    phase('grid splat', p => {
      if (!hy.on) return
      if (!staticDone) { run(p, 'staticCells', nc); staticDone = true }
      if (!tiled || !lastFast) run(p, 'clearGrid', Math.ceil((8 * nodes + 2) / (4 * WG)))
      lastFast = tiled
      run(p, 'p2g', groups)
      if (tiled) { run(p, 'gridNodes', nn); return }
      run(p, 'gridCells', nc)
      run(p, 'gridFaces', nn)
      run(p, 'classify', nc)
    })
    phase('pressure', p => {
      if (!hy.on) return
      run(p, tiled ? 'cellPrep' : 'divergence', nc)
      for (let k = 0; k < hy.iters; k++) { run(p, 'solveRed', nc); run(p, 'solveBlack', nc) }
      run(p, 'project', nn)
    })
    // The band's walks with the fast grid: the first density in the list's build (Fused), the kick and
    // the viscosity in one walk (One walk), Band iterations of the relaxation; else as before
    const listed = hy.on && tiled
    const fuse = listed && hy.walkFuse
    const kv = listed && hy.walkKV
    const iters = listed ? Math.max(1, Math.min(2, Math.round(hy.bandIters))) : 2
    phase('read back', p => { if (hy.on) run(p, 'g2p', groups) })
    phase('relax', p => { if (listed) run(p, 'nbrBuild', groups); for (let k = 0; k < iters; k++) { if (!(k === 0 && fuse)) run(p, 'density', groups); run(p, 'relax', groups); run(p, 'copyPos', groups) } })
    if (!kv) phase('kick', p => run(p, 'kick', groups))
    phase('viscosity', p => { run(p, kv ? 'kickVisc' : 'viscConduct', groups); run(p, 'copyBoth', groups) })
    phase('merge', p => {
      if (!mergeOn(hy)) return
      if (!merged) { run(p, 'resetFree', groups); merged = true } // the stack, empty (nothing merged yet)
      for (let k = 0; k < Math.round(hy.mergeDepth) + 2; k++) run(p, 'erode', nc)
      if (hy.calm) { run(p, 'cellMotion', nc); run(p, 'calmCells', nc) }
      run(p, 'split', groups)
      run(p, hy.calm || hy.tier ? 'mergeCalm' : 'mergeCells', nc)
    })
  }

  async function read (offset = 0) { // offset: 6 * capacity * 16 reads PREV, where each particle was before the last step
    const bytes = n * 16
    const buf = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(buffers.V, offset, buf, 0, bytes)
    device.queue.submit([enc.finish()])
    await buf.mapAsync(GPUMapMode.READ)
    const out = new Float32Array(buf.getMappedRange().slice(0))
    buf.unmap(); buf.destroy()
    return out
  }

  // the counters (see CNT): heat in by the pots, by the floor, out by chilling, by cooling (each times
  // 4), particles out of and into the bottles, out of and into the pots; cumulative, u32, wrapping
  async function readCounters () {
    const buf = device.createBuffer({ size: COUNTERS * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(buffers.A, (cells + 1) * 4, buf, 0, COUNTERS * 4)
    device.queue.submit([enc.finish()])
    await buf.mapAsync(GPUMapMode.READ)
    const out = Array.from(new Uint32Array(buf.getMappedRange()))
    buf.unmap(); buf.destroy()
    return { time, heaterTime, raw: out }
  }
  // FLIP N RELAX, for measuring: the bulk's share of the particles, the cells by type
  async function readHybrid () {
    const bytes = (15 * nodes + capacity + 1) * 4
    const buf = device.createBuffer({ size: bytes - 6 * nodes * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(buffers.GF, 6 * nodes * 4, buf, 0, bytes - 6 * nodes * 4 - 4 * nodes)
    device.queue.submit([enc.finish()])
    await buf.mapAsync(GPUMapMode.READ)
    const g = new Float32Array(buf.getMappedRange().slice(0))
    buf.unmap(); buf.destroy()
    const at = k => g.subarray((k - 6) * nodes, (k - 6) * nodes + cells)
    const type = at(6); const full = at(10)
    const types = [0, 0, 0]; let fullCells = 0
    for (let k = 0; k < cells; k++) { types[type[k]]++; if (full[k] > 0.5) fullCells++ }
    const flags = g.subarray(8 * nodes, 8 * nodes + n)
    let bulk = 0; for (let i = 0; i < n; i++) if (flags[i] > 0.5) bulk++
    return { bulk, share: +(bulk / n).toFixed(3), types, fullCells, cells, flags: flags.slice() }
  }
  // For measuring: bytes of one of the buffers, as a typed array of type
  async function readBuffer (name, offset, bytes, type = Uint32Array) {
    const buf = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(buffers[name], offset, buf, 0, bytes)
    device.queue.submit([enc.finish()])
    await buf.mapAsync(GPUMapMode.READ)
    const out = new type(buf.getMappedRange().slice(0))
    buf.unmap(); buf.destroy()
    return out
  }
  // what each pot was filled with at the start
  const potFill = new Array(layout.pots.length).fill(0)
  for (const h of homes) if (h >= 0) potFill[h]++
  layout.pots.forEach((b, k) => { b.fill = potFill[k] })

  return {
    n, capacity, cells, gravity, elements, chillers, fired, geo, layout, potParticles: homes.filter(h => h >= 0).length, readCounters,
    grid: { lo, hi },
    posBuf: buffers.V, prevOffset: 6 * vec4Bytes,
    // each particle's density from the lava alone (LDENS: the density pass's sum of (1 - r / radius)^2 over
    // its neighbours, the glass left out), for render.js to tell a droplet from a blob
    densBuf: buffers.F, densOffset: 7 * capacity * 4,
    countOffset: 8 * capacity * 4, // each particle's lava within the radius (NCOUNT), for render.js's neck weight
    massOffset: 6 * capacity * 4, // each particle's lava (Merge), for render.js to draw a merged one as its mass
    readMass: () => readBuffer('F', 6 * capacity * 4, n * 4, Float32Array),
    step, read, readHybrid, readBuffer, carry,
    // the honeycombs: firings to come (patterns.js: { t, cells, heat, life }, t in lava seconds; a cell
    // under the ceiling's count is chilled), and the cells lit now (for the renderer's glow)
    fire (list) { for (const f of [].concat(list)) queue.push({ ...f, t: f.t ?? heaterTime }); queue.sort((a, b) => a.t - b.t) },
    get heaterTime () { return heaterTime },
    litCells: () => lit.map(el => ({ x: el.x, z: el.z, glow: el.glow, row: el.pot < layout.nCeil ? 0 : 1 })), nbCap, maxNeighbours: MAXN, buffers, nodes, dims: [cols, rows, layers], cell,
    get time () { return time },
    destroy () { for (const b of Object.values(buffers)) b.destroy() }
  }
}
