// The second 3D lava pilot's simulation: the 2D lamp's own particle liquid (src/sim/gpuSimulation.js)
// ported to three dimensions, pass for pass. Pilot one put the water on a FLIP grid and the wax in
// particles, and the 32 x 64 x 32 grid was too coarse for the wax to pinch: 0.94 to 0.98 of it stayed
// one piece in every setting. Here there is no grid fluid at all, only the lamp's wax as it is in
// 2D: double density relaxation (Clavet), overdamped buoyancy from each particle's own heat, heat
// conducted between neighbours, a hot floor with heating elements, the same tuned oddities.
//
// What carried over unchanged, by name (gpuSimulation.js):
//   drift      heat.js nextTemperature (the skewed normal cooling, truncated as there, the contact
//              heat 1/d near the floor, the squared bonus within a particle size), the elements'
//              Gaussian heat, the drift max(gravity - temp, -liftCap * gravity), velocity eased
//              toward it over Inertia seconds (0 is the overdamped wax: velocity is the drift)
//   density    the quadratic and cubic kernel sums, pressure stiffness (d - rest), near pressure
//   relax      the Jacobi relaxation: own move plus Share (0.1) of the neighbours' moves, scaled by
//              the Jacobi factor 0.5 (Settle 1 is two half moves), a move that reverses the last one
//              taken at Damp (0.25), the whole move capped at Reach (0.5 radius) times Jacobi
//   kick       the relaxation's move carried as velocity, averaged over the neighbourhood (Smooth
//              kick), times Kick and the Jacobi factor, capped at Cap gravities, none on a wall
//   viscosity  approaching neighbours' impulses, summed from one snapshot and scaled by
//              (1 - exp(-sum w)) / sum w as the 2D GPU lamp does
//   conduct    temperature eased toward the neighbours' weighted mean by Conduct
// What had to change for 3D:
//   - positions and velocities are vec4 (xyz, w spare: pos.w carries the heat for the renderer)
//   - the grid is 3D, cells one radius wide; a neighbour search walks 9 rows of 3 cells, each a
//     contiguous run of the sorted list, as crowdAt walks rows in 2D
//   - the scan is 256 threads (chunks, then a prefix over the chunk sums): a 20 x 30 x 20 grid
//     is 12000 cells, past what one thread should walk
//   - y is up: the drift's lift is a speed up, v.y = min(temp - gravity, liftCap * gravity)
//   - Near is scaled for the 3D kernel sums. In 2D the liquid sits about 6.9 spacings to a
//     radius (kernel density 25, the lattice 3.6 px apart); in 3D that would be 1400 neighbours
//     a particle, so the 3D liquid is made coarser against its radius, about 3 spacings, 110
//     neighbours. At 3 spacings the near density (sum of g cubed) is 5.7 against 2D's 15 and
//     the pull's mean over the near term's changes from 2 to 2.5, so Near goes from 1101 to
//     about 1.44 Pull to keep the same balance. Measured (lava3d2.stats), it settles looser than
//     aimed: mean kernel density 5.6 to 6.0, 2.42 to 2.46 spacings to a radius (10.2 units), about
//     60 neighbours; the renderer and the container are sized from that (spacingRatio).
//   - the container is a box or a sphere; contain() clamps into it as 2D clamps into the box
//   - the elements are discs on the floor (x, z), their heat a Gaussian over the disc and up,
//     as the 2D lamp's footballs; the floor's contact power is floorHeat plus floorGlow under
//     a lit element, capped at 3, as simulation.js powerAt. No pots, bottles, cups or eddies.
//   - Top cool, a knob the 2D lamp does not have: extra cooling in the top tenth (0 is off).
//   - fingers are rays: a touch is the camera ray under the pointer, its weight by the distance
//     from the ray.

import { SHAPE_WGSL, sd as shapeSd } from './shapes.js'

const WG = 64
const MAX_ELEMENTS = 32
const MAX_TOUCHES = 4

const SHADER = CELL_DIV => /* wgsl */`
struct Params {
  n: u32, cols: u32, rows: u32, layers: u32,
  origin: vec4f,      // xyz grid origin, w cell size
  box: vec4f,         // half width, height, half depth, kind (shapes.js: 0 box, 1 sphere, 2 cylinder ...)
  radius: f32, dt: f32, stiffness: f32, near: f32,
  rest: f32, maxTemp: f32, gravity: f32, size: f32,
  conduction: f32, wobble: f32, kick: f32, cap: f32,
  viscosity: f32, reach: f32, share: f32, jacobi: f32,
  damp: f32, liftCap: f32, cooling: f32, topCool: f32,
  frame: u32, elements: u32, touches: u32, cells: u32,
  progress: f32, floorHeat: f32, floorGlow: f32, heat: f32,
  kickBelow: f32, fingerOverride: f32, capacity: u32, pad1: u32,
  shape2: vec4f,      // radius, 0, 0, the physics height (gravity, heat and cooling scale with it)
}
struct Element { x: f32, z: f32, radius: f32, half: f32, heat: f32, glow: f32, pad0: f32, pad1: f32 }
struct Touch { o: vec4f, d: vec4f, v: vec4f, mode: u32, strength: f32, heat: f32, pad: f32 }
// The player (Robert: "if we can make the character interact with the lava, like jumping through it
// breaks the lava up"): a capsule from a to b of radius a.w, moving at v; lava inside it is put on
// its skin (in contain, so every relaxation pass keeps it out too) and the lava it moves through
// takes its velocity, b.w of it (Shove). The lava never pushes the player.
struct Player { a: vec4f, b: vec4f, v: vec4f }
struct World { el: array<Element, ${MAX_ELEMENTS}>, t: array<Touch, ${MAX_TOUCHES}>, player: Player }

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<uniform> W: World;
@group(0) @binding(2) var<storage, read_write> V: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> F: array<f32>;
@group(0) @binding(4) var<storage, read_write> U: array<u32>;
@group(0) @binding(5) var<storage, read_write> A: array<atomic<u32>>;

${SHAPE_WGSL}
fn POS(i: u32) -> u32 { return i; }
fn POSOUT(i: u32) -> u32 { return P.capacity + i; }
fn VEL(i: u32) -> u32 { return 2u * P.capacity + i; }
fn VELOUT(i: u32) -> u32 { return 3u * P.capacity + i; }
fn PX(i: u32) -> u32 { return 4u * P.capacity + i; }
fn DELTA(i: u32) -> u32 { return 5u * P.capacity + i; }
fn PREV(i: u32) -> u32 { return 6u * P.capacity + i; } // the position before this step, for the renderer's interpolation
fn TEMP(i: u32) -> u32 { return i; }
fn TEMPOUT(i: u32) -> u32 { return P.capacity + i; }
fn PRESS(i: u32) -> u32 { return 2u * P.capacity + i; }
fn NEAR(i: u32) -> u32 { return 3u * P.capacity + i; }
fn DENS(i: u32) -> u32 { return 4u * P.capacity + i; }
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
// random.js randomNormalDistribution, as gpuSimulation.js skewedNormal (truncated, as there).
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

// The container: a box from y 0 to height, or the sphere inside it (centre at half height).
fn sphereC() -> vec3f { return vec3f(0.0, P.box.y * 0.5, 0.0); }
// The nearest point of the player's axis to p, and how far p is from it.
fn playerAxis(p: vec3f) -> vec3f {
  let a = W.player.a.xyz;
  let ab = W.player.b.xyz - a;
  let t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  return a + ab * t;
}
fn contain(pIn: vec3f) -> vec3f {
  var p = pIn;
  if (W.player.v.w > 0.5) {
    let c = playerAxis(p);
    let d = p - c;
    let l = length(d);
    let r = W.player.a.w;
    if (l < r) {
      // out along the nearest way; a particle on the axis itself goes out sideways
      let dir = select(normalize(vec3f(d.x + 1e-3, 0.0, d.z)), d / l, l > 1e-4);
      p = c + dir * r;
    }
  }
  if (P.box.w < 0.5) {
    p = clamp(p, vec3f(-P.box.x, 0.0, -P.box.z), vec3f(P.box.x, P.box.y, P.box.z));
  } else if (P.box.w < 1.5) {
    let c = sphereC();
    let r = P.box.y * 0.5;
    let d = p - c;
    let l = length(d);
    if (l > r) { p = c + d * (r / l); }
  } else {
    p = shContain(p, P.box, P.shape2);
  }
  return p;
}
// Height of the floor under (x, z): the box's flat floor, the sphere's bowl.
fn floorY(x: f32, z: f32) -> f32 {
  if (P.box.w < 0.5) { return 0.0; }
  return shFloorY(x, z, P.box, P.shape2);
}
// The outward normal of the wall p is on, and how far it is from it (for the kick's wall rule).
fn wallGap(p: vec3f) -> f32 {
  if (P.box.w < 0.5) { return min(P.box.x - abs(p.x), P.box.z - abs(p.z)); } // the side walls, as 2D's
  return shWall(p, P.box, P.shape2).w;
}
fn wallNormal(p: vec3f) -> vec3f {
  if (P.box.w < 0.5) {
    if (P.box.x - abs(p.x) < P.box.z - abs(p.z)) { return vec3f(sign(p.x), 0.0, 0.0); }
    return vec3f(0.0, 0.0, sign(p.z));
  }
  return shWall(p, P.box, P.shape2).xyz;
}

// simulation.js powerAt: the floor's contact heat under (x, z), warming up as a front from the
// middle, then floorHeat with floorGlow under each lit element, capped at SPOT_CAP 3.
fn heaterPower(x: f32, z: f32) -> f32 {
  if (P.progress < 1.0) {
    let r = length(vec2f(x / P.box.x, z / P.box.z)) / 1.4142;
    return clamp((P.progress * 1.2 - r) / 0.2, 0.6, 1.0);
  }
  var power = P.floorHeat;
  for (var e = 0u; e < P.elements; e++) {
    let el = W.el[e];
    if (el.glow <= 0.0) { continue; }
    let d = length(vec2f(x - el.x, z - el.z)) / el.half;
    power += P.floorGlow * el.glow * exp(-d * d);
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
  // heat.js nextTemperature: cooling, then contact heating near the floor.
  if (t > 0.0) { t -= skewedNormal(i, 1u, 0.25, 2.75, 1.8) * P.cooling; }
  // Top cool (not in the 2D lamp, 0 off): extra cooling in the top tenth, rising to the ceiling.
  if (P.topCool > 0.0 && t > 0.0) { t -= P.topCool * P.cooling * 1.5 * smoothstep(0.9, 1.0, p.y / P.box.y); }
  let fromFloor = p.y - floorY(p.x, p.z);
  if (fromFloor < P.shape2.w * 0.2 && t < P.maxTemp) {
    let d = max(1.0, abs(fromFloor));
    let inc = skewedNormal(i, 3u, 0.0, 5.0, 1.0) / d * heaterPower(p.x, p.z) * P.heat;
    t += inc;
    if (abs(fromFloor) < P.size) { t += inc * inc; }
  }
  // The lit elements' heat in depth (gpuSimulation.js drift, an element without a pot): a
  // Gaussian over the element's radius up and its half width across, here a disc.
  for (var e = 0u; e < P.elements; e++) {
    let el = W.el[e];
    let heat = el.heat * el.glow * P.heat;
    if (heat <= 0.0) { continue; }
    let dx = length(vec2f(p.x - el.x, p.z - el.z)) * el.radius / el.half;
    let d2 = (dx * dx + fromFloor * fromFloor) / (el.radius * el.radius);
    if (d2 < 4.0) { t = min(P.maxTemp, t + heat * exp(-d2)); }
  }
  // Fingers: a ray from the camera; push (mode 1) moves the lava with the pointer and away from
  // the ray, heat (2) and cool (3) as the 2D finger's.
  var finger = vec3f(0.0);
  var stirred = 0.0;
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
    else if (tc.mode == 3u) { t -= tc.heat * tc.strength * w; }
    else {
      stirred = max(stirred, min(1.0, P.fingerOverride * w));
      let u = select(vec3f(0.0), off / r, r > 0.0);
      finger += (250.0 * tc.strength * u + tc.v.xyz) * w;
    }
  }
  // The player's wake: lava within half a radius of its skin takes the player's velocity, by Shove
  // and by how near it is; through the inertia it carries on after the player has gone.
  var wake = vec3f(0.0);
  if (W.player.v.w > 0.5) {
    let q = length(p - playerAxis(p)) / W.player.a.w;
    if (q < 1.5) {
      let w = W.player.b.w * select(1.0, (1.5 - q) * 2.0, q > 1.0);
      stirred = max(stirred, min(1.0, w));
      wake = W.player.v.xyz * w;
    }
  }
  t = clamp(t, 0.0, P.maxTemp);
  F[TEMP(i)] = t;
  // The drift, y up: the 2D lamp's max(gravity - temp, -liftCap * gravity) is a speed down.
  let lift = max(P.gravity - t, -P.liftCap * P.gravity);
  let driftV = vec3f(0.0, -lift, 0.0);
  var v = V[VEL(i)].xyz;
  if (P.wobble > 0.0) { v += (driftV - v) * max(min(1.0, P.dt / P.wobble), stirred); } else { v = driftV; }
  // the wake is velocity: with Inertia it carries on after the player has gone
  v += wake;
  V[VEL(i)] = vec4f(v, 0.0);
  p = contain(p + (v + finger) * P.dt);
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

// The cell starts, a prefix sum in three levels (it was one workgroup of 256 threads, each
// walking a run of cells: at Robert's 1.2 million particles, 1.27 million cells, 5000 cells a
// thread, in series): each workgroup scans a block of 1024 cells (4 a thread, then a
// Hillis-Steele scan of the 256 thread sums in shared memory) and leaves the block's sum; one
// workgroup scans the block sums; then every cell adds its block's offset and zeroes its count
// for the scatter's cursors.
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
    if (c < P.cells) {
      U[CELLSTART(c)] += U[BLOCKSUM(c / SCAN_BLOCK)];
      atomicStore(&A[c], 0u);
    }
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

// The candidates around cell c: 9 rows (dy, dz), each the run of cells x - 1 to x + 1.
const REACH = ${CELL_DIV};
fn rowRun(c: vec3i, dy: i32, dz: i32) -> vec2u {
  let y = c.y + dy;
  let z = c.z + dz;
  if (y < 0 || z < 0 || y >= i32(P.rows) || z >= i32(P.layers)) { return vec2u(0u, 0u); }
  let x0 = max(c.x - REACH, 0);
  let x1 = min(c.x + REACH, i32(P.cols) - 1);
  let a = cellIndex(vec3i(x0, y, z));
  let b = cellIndex(vec3i(x1, y, z)) + 1u;
  return vec2u(U[CELLSTART(a)], U[CELLSTART(b)]);
}

@compute @workgroup_size(${WG})
fn density(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.n) { return; }
  let i = U[SORTED(id.x)]; // cell order, as gpuSimulation.js CELL_ORDER
  let p = V[POS(i)].xyz;
  let c = cellOf3(p);
  var d = 0.0;
  var dn = 0.0;
  for (var dz = -REACH; dz <= REACH; dz++) {
    for (var dy = -REACH; dy <= REACH; dy++) {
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
  for (var dz = -REACH; dz <= REACH; dz++) {
    for (var dy = -REACH; dy <= REACH; dy++) {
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
  var delta = (pushed - own) * P.jacobi;
  let prev = V[DELTA(i)].xyz;
  if (P.damp < 1.0 && dot(delta, prev) < 0.0) { delta *= P.damp; }
  let cap = P.reach * P.radius * P.jacobi;
  let shift = length(delta);
  if (shift > cap) { delta *= cap / shift; }
  V[DELTA(i)] = vec4f(delta, 0.0);
  V[POSOUT(i)] = vec4f(contain(p + delta), F[TEMP(i)]);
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
  let gap = wallGap(p);
  let onWall = gap < 2.0;
  let mean = f32(atomicLoad(&A[MEAN()])) / 64.0 / f32(P.n);
  let skin = F[DENS(i)] < P.kickBelow * mean;
  if (P.wobble > 0.0 && P.kick > 0.0 && skin && !onWall) {
    var sum = p - V[PX(i)].xyz;
    var weight = 1.0;
    let c = cellOf3(p);
    for (var dz = -REACH; dz <= REACH; dz++) {
      for (var dy = -REACH; dy <= REACH; dy++) {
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
  // Walls take the momentum carried into them (the 2D side walls' rule; the sphere is all wall).
  if (gap < 1.0) {
    let nrm = wallNormal(p);
    let into = dot(v, nrm);
    if (into > 0.0) { v -= into * nrm; }
  }
  V[VEL(i)] = vec4f(v, 0.0);
}

@compute @workgroup_size(${WG})
fn viscosity(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.n) { return; }
  let i = U[SORTED(id.x)];
  let p = V[POS(i)].xyz;
  let vi = V[VEL(i)].xyz;
  var v = vi;
  if (P.viscosity > 0.0 && P.wobble > 0.0) {
    var impulse = vec3f(0.0);
    var total = 0.0;
    let c = cellOf3(p);
    for (var dz = -REACH; dz <= REACH; dz++) {
      for (var dy = -REACH; dy <= REACH; dy++) {
        let run = rowRun(c, dy, dz);
        for (var k = run.x; k < run.y; k++) {
          let j = U[SORTED(k)];
          if (j == i) { continue; }
          let dv = V[POS(j)].xyz - p;
          let r = length(dv);
          if (r >= P.radius || r == 0.0) { continue; }
          let g = 1.0 - r / P.radius;
          let u = dv / r;
          let approach = dot(vi - V[VEL(j)].xyz, u);
          if (approach <= 0.0) { continue; }
          let w = min(1.0, P.dt * g * P.viscosity) * 0.5;
          impulse += w * approach * u;
          total += w;
        }
      }
    }
    if (total > 0.0) { v -= impulse * ((1.0 - exp(-total)) / total); }
  }
  V[VELOUT(i)] = vec4f(v, 0.0);
}

// Viscosity and conduction in one walk of the neighbours: each reads only what neither writes
// (positions, the kicked velocities, the temperatures) and writes its own out buffer, so the sums
// are exactly the two passes' (they were two walks, a sixth of a step's neighbour work).
@compute @workgroup_size(${WG})
fn viscConduct(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.n) { return; }
  let i = U[SORTED(id.x)];
  let p = V[POS(i)].xyz;
  let vi = V[VEL(i)].xyz;
  let t = F[TEMP(i)];
  var v = vi;
  let visc = P.viscosity > 0.0 && P.wobble > 0.0;
  var impulse = vec3f(0.0);
  var total = 0.0;
  var weight = 0.0;
  var heat = 0.0;
  let c = cellOf3(p);
  for (var dz = -REACH; dz <= REACH; dz++) {
    for (var dy = -REACH; dy <= REACH; dy++) {
      let run = rowRun(c, dy, dz);
      for (var k = run.x; k < run.y; k++) {
        let j = U[SORTED(k)];
        if (j == i) { continue; }
        let dv = V[POS(j)].xyz - p;
        let r = length(dv);
        if (r >= P.radius) { continue; }
        let g = 1.0 - r / P.radius;
        weight += g;
        heat += g * F[TEMP(j)];
        if (visc && r > 0.0) {
          let u = dv / r;
          let approach = dot(vi - V[VEL(j)].xyz, u);
          if (approach > 0.0) {
            let w = min(1.0, P.dt * g * P.viscosity) * 0.5;
            impulse += w * approach * u;
            total += w;
          }
        }
      }
    }
  }
  if (total > 0.0) { v -= impulse * ((1.0 - exp(-total)) / total); }
  V[VELOUT(i)] = vec4f(v, 0.0);
  let around = select(t, heat / weight, weight > 0.0);
  F[TEMPOUT(i)] = t + P.conduction * (around - t);
}

@compute @workgroup_size(${WG})
fn copyVel(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < P.n) { V[VEL(id.x)] = V[VELOUT(id.x)]; }
}
// The particles put in cell order, every step after the scatter: each array is gathered through
// the sorted list into a spare section and copied back, and the list becomes the identity, so a
// neighbour walk reads its neighbours from one run of memory instead of all over the buffers.
// The sums are the same; only the order of the particles in the buffers changes.
@compute @workgroup_size(${WG})
fn gather1(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= P.n) { return; }
  let i = U[SORTED(k)];
  V[POSOUT(k)] = V[POS(i)]; V[VELOUT(k)] = V[VEL(i)]; F[TEMPOUT(k)] = F[TEMP(i)];
}
@compute @workgroup_size(${WG})
fn put1(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x; if (k >= P.n) { return; }
  V[POS(k)] = V[POSOUT(k)]; V[VEL(k)] = V[VELOUT(k)]; F[TEMP(k)] = F[TEMPOUT(k)];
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
@compute @workgroup_size(${WG})
fn copyBoth(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i < P.n) { V[VEL(i)] = V[VELOUT(i)]; let t = F[TEMPOUT(i)]; F[TEMP(i)] = t; V[POS(i)].w = t; }
}

@compute @workgroup_size(${WG})
fn conduct(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= P.n) { return; }
  let i = U[SORTED(id.x)];
  let p = V[POS(i)].xyz;
  let t = F[TEMP(i)];
  var weight = 0.0;
  var heat = 0.0;
  let c = cellOf3(p);
  for (var dz = -REACH; dz <= REACH; dz++) {
    for (var dy = -REACH; dy <= REACH; dy++) {
      let run = rowRun(c, dy, dz);
      for (var k = run.x; k < run.y; k++) {
        let j = U[SORTED(k)];
        if (j == i) { continue; }
        let r = length(V[POS(j)].xyz - p);
        if (r >= P.radius) { continue; }
        let g = 1.0 - r / P.radius;
        weight += g;
        heat += g * F[TEMP(j)];
      }
    }
  }
  let around = select(t, heat / weight, weight > 0.0);
  F[TEMPOUT(i)] = t + P.conduction * (around - t);
}

@compute @workgroup_size(${WG})
fn copyTemp(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i < P.n) { let t = F[TEMPOUT(i)]; F[TEMP(i)] = t; V[POS(i)].w = t; }
}
`

export const PHASES = ['drift', 'grid', 'relax', 'kick', 'viscosity', 'conduct'] // conduct: in viscosity's walk now (0 unless split)

// The 2D GPU lamp's defaults (src/ui/settings.js, scale 1) and their 3D counterparts. Gravity,
// max heat and cooling scale with the container's height as the 2D lamp's do with the window's
// (500 and 5030 at 900 px, cooling by height over 1000), so a blob's rise takes the same number of
// steps at any size.
export const SIM_DEFAULTS = {
  radius: 25,
  pull: 2700, // stiffness times REST_DENSITY 400
  rest: 400,
  nearScale: 1.44, // Near over Pull for the 3D kernel sums; 2D's Near is 1101 (see the header)
  maxTempPer900: 5030,
  gravityPer900: 500,
  size: 4,
  conduction: 0.07,
  wobble: 0.87, // Inertia, seconds; 0 is the overdamped wax with velocity zeroed every step
  kick: 6,
  cap: 3.4,
  viscosity: 32,
  reach: 0.5,
  share: 0.1,
  jacobi: 0.5,
  damp: 0.25,
  liftCap: 10,
  settle: 1,
  kickBelow: 300, // Skin 300: every particle takes the kick
  heatSpots: 15,
  elementHeat: 8,
  elementLife: 15,
  elementRate: 4,
  floorHeat: 0.2,
  floorGlow: 2,
  touchHeat: 12,
  fingerOverride: 4,
  // radius over the spacing the liquid settles to, measured: mean kernel density 5.6 to 6.0, 2.42 to 2.46
  // (aimed at 3 with Near 1.44 Pull; it settles looser, which is cheaper: 62 neighbours, not 113)
  spacingRatio: 2.45
}

// The elements as simulation.js lays them when they are not pots: about ELEMENT_GAP apart
// (jittered), a radius in ELEMENT_RADIUS of the shorter side skewed small, ELEMENT_ASPECT times as
// wide, weighted toward the middle and toward the small ones; here on a grid across the floor.
const ELEMENT_GAP = 200
const ELEMENT_RADIUS = [0.08, 0.2]
const ELEMENT_ASPECT = 3
const ELEMENT_SIZE_SKEW = 1.6
const ELEMENT_HEAT = [3, 8]
const ELEMENT_LIFE = [5, 15]
const SPOT_SPREAD = 0.2
const WARMUP = 0.5
const FIRST_BOOST = 1.5

// heaters (the room): { count, size } in sim units, a few round hot spots spread over the floor
// instead of the 2D lamp's grid of elements, each lit on its own clock; floorHeat: the floor's idle
// contact heat, 0.2 as tuned in 2D, 0 in the room so the heat is only where the heaters are.
// shape: { kind, width, height, depth, radius } (shapes.js containerOf); refHeight: the height
// gravity, max heat and cooling scale with (as the 2D lamp's scale with the window's). It was the
// container's own height; a 32 m room then needed Heat 3 to 5 to lift anything where the 24 m one
// lifted blobs at Heat 1 (the floor's heat per step does not scale), so now every shape and size
// shares one, 12 m (main.js), and the heat balance is the same in all of them.
// cellDiv: grid cells a radius across. 1 walks 3 x 3 x 3 cells of a radius (27 radius cubed
// searched for a ball of 4.19); 2 walks 5 x 5 x 5 half radius cells (15.6), 42% fewer candidates,
// but eight times the cells: measured at 1.2 million particles a step was no faster (148 and 143 ms
// against 136 for radius cells, both with the merged walk), so 1.
// reorder: every this many steps the particles are put in cell order (gather1 to put3), 0 never.
// shuffle: spawn in a random order (a bench of the lava after it has mixed).
export function createSim (device, { n, shape, heaters = null, floorHeat = SIM_DEFAULTS.floorHeat, refHeight = shape.height, cellDiv = 1, merged = true, reorder = 30, shuffle = false, random = Math.random }) {
  const { width, height, depth } = shape
  const kind = shape.kind
  const capacity = Math.ceil(n / WG) * WG
  const cell = SIM_DEFAULTS.radius / cellDiv
  const hx = width / 2
  const hz = depth / 2
  const origin = [-hx - 0.5 * cell, -0.5 * cell, -hz - 0.5 * cell]
  const cols = Math.ceil(width / cell) + 2
  const rows = Math.ceil(height / cell) + 2
  const layers = Math.ceil(depth / cell) + 2
  const cells = cols * rows * layers

  const module = device.createShaderModule({ code: SHADER(cellDiv), label: 'lava3d2 sim' })
  module.getCompilationInfo().then(info => { for (const m of info.messages) if (m.type === 'error') console.error(`sim ${m.lineNum}:${m.linePos} ${m.message}`) })
  const entries = ['drift', 'clearCells', 'countCells', 'scanBlocks', 'scanSums', 'scanAdd', 'scatter', 'density', 'relax', 'copyPos', 'kick', 'viscosity', 'copyVel', 'conduct', 'copyTemp', 'viscConduct', 'copyBoth', 'gather1', 'put1', 'gather2', 'put2', 'gather3', 'put3']
  const layout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ...[2, 3, 4, 5].map(binding => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } }))
    ]
  })
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] })
  const pipes = {}
  for (const name of entries) pipes[name] = device.createComputePipeline({ layout: pipelineLayout, compute: { module, entryPoint: name } })

  const storage = size => device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST })
  const vec4Bytes = capacity * 16
  const buffers = {
    params: device.createBuffer({ size: 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    world: device.createBuffer({ size: MAX_ELEMENTS * 32 + MAX_TOUCHES * 64 + 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
    V: storage(7 * vec4Bytes),
    F: storage(5 * capacity * 4),
    U: storage((2 * capacity + cells + 1 + Math.ceil(cells / 1024)) * 4),
    A: storage((cells + 1) * 4)
  }
  const order = ['params', 'world', 'V', 'F', 'U', 'A']
  const bindGroup = device.createBindGroup({ layout, entries: order.map((name, binding) => ({ binding, resource: { buffer: buffers[name] } })) })

  // The lava arrives as a warm slab on the floor, at 0.8 gravity, as the 2D lamp spawns it: a
  // jittered cubic lattice at the spacing the liquid settles to, filling up from the floor.
  const spacing0 = SIM_DEFAULTS.radius / SIM_DEFAULTS.spacingRatio
  const gravity = SIM_DEFAULTS.gravityPer900 * refHeight / 900
  {
    const pos = new Float32Array(capacity * 4)
    const per = Math.floor(width / spacing0)
    const perZ = Math.floor(depth / spacing0)
    let k = 0
    // filling up from the lowest point, the lattice points inside the container
    const layersMax = Math.floor(height / spacing0)
    for (let y = 0; k < n && y < layersMax; y++) {
      for (let z = 0; z < perZ && k < n; z++) {
        for (let x = 0; x < per && k < n; x++) {
          const px = -hx + (x + 0.5) * spacing0 + (random() - 0.5) * 0.2 * spacing0
          const pz = -hz + (z + 0.5) * spacing0 + (random() - 0.5) * 0.2 * spacing0
          const py = (y + 0.5) * spacing0 + (random() - 0.5) * 0.2 * spacing0
          if (kind !== 0 && shapeSd(shape, px, py, pz) > -0.3 * spacing0) continue
          pos.set([px, py, pz, 0.8 * gravity], 4 * k)
          k++
        }
      }
    }
    if (shuffle) {
      for (let a = n - 1; a > 0; a--) {
        const b = Math.floor(random() * (a + 1))
        for (let c = 0; c < 4; c++) { const t = pos[4 * a + c]; pos[4 * a + c] = pos[4 * b + c]; pos[4 * b + c] = t }
      }
    }
    device.queue.writeBuffer(buffers.V, 0, pos)
    device.queue.writeBuffer(buffers.V, 4 * vec4Bytes, pos) // px
    device.queue.writeBuffer(buffers.V, 6 * vec4Bytes, pos) // prev
    const temps = new Float32Array(capacity).fill(0.8 * gravity)
    device.queue.writeBuffer(buffers.F, 0, temps)
  }

  // The elements, laid once, lit on their own clocks (simulation.js step).
  const shorter = Math.min(width, height)
  const elements = []
  if (heaters) {
    // Robert: "the heat probably needs to be a lot more concentrated so it doesn't heat and glob the
    // whole thing all at once". Spread by dart throwing: the best of 30 candidates, the one farthest
    // from the heaters already placed, kept a heater's size off the walls.
    const half = heaters.size / 2
    for (let k = 0; k < heaters.count; k++) {
      let best = null
      // round floors: a disc of heaters.ground of the radius, the heater inside it
      const disc = Math.max(0.1 * shape.radius, (heaters.ground ?? 1) * shape.radius - half)
      for (let t = 0; t < 30; t++) {
        let x = (random() - 0.5) * (width - 2 * half)
        let z = (random() - 0.5) * (depth - 2 * half)
        if (kind !== 0) { const a = random() * 2 * Math.PI; const r = disc * Math.sqrt(random()); x = r * Math.cos(a); z = r * Math.sin(a) }
        const dmin = elements.reduce((m, e) => Math.min(m, Math.hypot(e.x - x, e.z - z)), Infinity)
        if (!best || dmin > best.d) best = { x, z, d: dmin }
      }
      // the 2D football's proportions: as high as a third of its half width
      elements.push({ x: best.x, z: best.z, radius: half / ELEMENT_ASPECT, half, weight: 1, heat: 0, start: 0, life: 0, next: 0, fresh: true, glow: 0 })
    }
  } else {
    const nx = Math.max(2, Math.round(width / ELEMENT_GAP))
    const nz = Math.max(2, Math.round(depth / ELEMENT_GAP))
    for (let a = 0; a < nx; a++) {
      for (let b = 0; b < nz; b++) {
        const fx = (a + 0.5 + (random() - 0.5) * 0.8) / nx
        const fz = (b + 0.5 + (random() - 0.5) * 0.8) / nz
        const x = (fx - 0.5) * width
        const z = (fz - 0.5) * depth
        if (kind === 1 && Math.hypot(x, z) > height * 0.4) continue
        const fr = ELEMENT_RADIUS[0] + (ELEMENT_RADIUS[1] - ELEMENT_RADIUS[0]) * Math.pow(random(), ELEMENT_SIZE_SKEW)
        const d = Math.hypot(fx - 0.5, fz - 0.5) / SPOT_SPREAD
        const weight = (0.25 + 0.75 * Math.exp(-d * d / 2)) * ELEMENT_RADIUS[0] / fr
        const radius = fr * shorter
        elements.push({ x, z, radius, half: radius * ELEMENT_ASPECT, weight, heat: 0, start: 0, life: 0, next: 0, fresh: true, glow: 0 })
      }
    }
  }
  let heaterTime = 0
  let kicked = false
  const randomRange = (a, b) => a + (b - a) * random()
  function tickElements (dt, o) {
    heaterTime += dt
    if (heaterTime < WARMUP || !(o.heatSpots > 0)) { for (const el of elements) el.glow = 0; return }
    let weight = 0
    for (const el of elements) weight += el.weight
    if (!kicked) {
      kicked = true
      let best = elements[0]
      for (const el of elements) if (el.weight > best.weight) best = el
      best.next = heaterTime; best.fresh = false; best.kickOff = true
    }
    for (const el of elements) {
      if (el.heat > 0) {
        if (heaterTime - el.start > el.life) el.heat = 0
      } else {
        if (el.next === 0) {
          // ELEMENT_RATE lightings per heatSpots seconds over the whole floor, as in 2D, times spotRate.
          // Tried first: scaled by the element count over 2D's six (36 in a 20 m room, six times the
          // lightings): the whole floor heated together and the lava lifted as one sheet, one piece in
          // all 12 samples of 60 lava seconds at 25% lava; unscaled, up to 3 pieces, the largest 0.87
          // the room's heaters each keep their own rhythm: lit about every heatSpots seconds
          const wait = heaters ? o.heatSpots : o.heatSpots / (o.elementRate * (o.spotRate ?? 1)) * weight / el.weight
          el.next = heaterTime + wait * (el.fresh ? randomRange(0, 1) : randomRange(0.5, 1.5))
          el.fresh = false
        }
        if (heaterTime >= el.next) {
          el.heat = randomRange(o.elementHeat * ELEMENT_HEAT[0] / ELEMENT_HEAT[1], o.elementHeat) * (el.kickOff ? FIRST_BOOST : 1)
          el.kickOff = false
          el.start = heaterTime
          el.life = randomRange(o.elementLife * ELEMENT_LIFE[0] / ELEMENT_LIFE[1], o.elementLife)
          el.next = 0
        }
      }
      el.glow = el.heat > 0 ? Math.sin(Math.PI * (heaterTime - el.start) / el.life) : 0
    }
  }

  const pdata = new ArrayBuffer(256)
  const pu = new Uint32Array(pdata)
  const pf = new Float32Array(pdata)
  const wdata = new ArrayBuffer(MAX_ELEMENTS * 32 + MAX_TOUCHES * 64 + 48)
  const wf = new Float32Array(wdata)
  const wu = new Uint32Array(wdata)
  let frame = 0
  let time = 0

  // o: the knobs (main.js), touches: [{ o, d, v, radius, mode, strength }] in sim units
  let player = null // { a, b, radius, v, shove } in sim units, or null
  function writeParams (dt, o, touches) {
    const d = SIM_DEFAULTS
    const g = d.gravityPer900 * refHeight / 900 * o.gravity
    pu[0] = n; pu[1] = cols; pu[2] = rows; pu[3] = layers
    pf.set([...origin, cell], 4)
    pf.set([hx, height, hz, kind], 8)
    pf[12] = d.radius; pf[13] = dt; pf[14] = d.pull / d.rest; pf[15] = d.pull * d.nearScale * o.near
    pf[16] = d.rest; pf[17] = d.maxTempPer900 * refHeight / 900 * o.gravity; pf[18] = g; pf[19] = d.size
    pf[20] = o.conduction; pf[21] = o.wobble; pf[22] = o.kick * Math.min(1, time); pf[23] = d.cap
    pf[24] = o.viscosity; pf[25] = d.reach; pf[26] = d.share; pf[27] = d.jacobi
    pf[28] = d.damp; pf[29] = d.liftCap; pf[30] = refHeight / 1000 * o.cooling; pf[31] = o.topCool
    pu[32] = frame; pu[33] = elements.length; pu[34] = Math.min(MAX_TOUCHES, touches.length); pu[35] = cells
    pf[36] = Math.min(1, heaterTime / 2); pf[37] = floorHeat; pf[38] = d.floorGlow; pf[39] = o.heat
    pf[40] = d.kickBelow; pf[41] = d.fingerOverride; pu[42] = capacity; pu[43] = 0
    pf.set([shape.radius, 0, 0, refHeight], 44)
    device.queue.writeBuffer(buffers.params, 0, pdata)
    elements.slice(0, MAX_ELEMENTS).forEach((el, k) => wf.set([el.x, el.z, el.radius, el.half, el.heat, el.glow, 0, 0], k * 8))
    touches.slice(0, MAX_TOUCHES).forEach((t, k) => {
      const b = MAX_ELEMENTS * 8 + k * 16
      wf.set([...t.o, 0, ...t.d, 0, ...t.v, t.radius], b)
      wu[b + 12] = t.mode
      wf[b + 13] = t.strength ?? 1
      wf[b + 14] = d.touchHeat
    })
    const pb = MAX_ELEMENTS * 8 + MAX_TOUCHES * 16
    if (player) wf.set([...player.a, player.radius, ...player.b, player.shove, ...player.v, 1], pb)
    else wf.fill(0, pb, pb + 12)
    device.queue.writeBuffer(buffers.world, 0, wdata)
  }

  // One step of the lamp's FRAME (1/60 s) of lava time. passes(name) gives the timestamp writes.
  function step (encoder, dt, o, touches, passes = () => ({})) {
    tickElements(dt, { heatSpots: SIM_DEFAULTS.heatSpots, elementRate: SIM_DEFAULTS.elementRate, elementHeat: SIM_DEFAULTS.elementHeat, elementLife: SIM_DEFAULTS.elementLife, spotRate: o.spots })
    frame++
    writeParams(dt, o, touches)
    time += dt
    const groups = Math.ceil(n / WG)
    const phase = (name, fn) => { const pass = encoder.beginComputePass(passes(name)); pass.setBindGroup(0, bindGroup); fn(pass); pass.end() }
    const run = (pass, name, count) => { pass.setPipeline(pipes[name]); pass.dispatchWorkgroups(count) }
    phase('drift', p => run(p, 'drift', groups))
    phase('grid', p => { run(p, 'clearCells', Math.ceil(cells / 1024)); run(p, 'countCells', groups); run(p, 'scanBlocks', Math.ceil(cells / 1024)); run(p, 'scanSums', 1); run(p, 'scanAdd', Math.ceil(cells / 1024)); run(p, 'scatter', groups); if (reorder > 0 && frame % reorder === 1) for (const g of ['gather1', 'put1', 'gather2', 'put2', 'gather3', 'put3']) run(p, g, groups) })
    const settle = 2 * Math.max(1, Math.round(o.settle || SIM_DEFAULTS.settle))
    phase('relax', p => { for (let k = 0; k < settle; k++) { run(p, 'density', groups); run(p, 'relax', groups); run(p, 'copyPos', groups) } })
    phase('kick', p => run(p, 'kick', groups))
    if (merged) phase('viscosity', p => { run(p, 'viscConduct', groups); run(p, 'copyBoth', groups) })
    else {
      phase('viscosity', p => { run(p, 'viscosity', groups); run(p, 'copyVel', groups) })
      phase('conduct', p => { run(p, 'conduct', groups); run(p, 'copyTemp', groups) })
    }
  }

  async function read (section = 0, floats = 4) {
    const bytes = n * 16
    const buf = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(buffers.V, section * vec4Bytes, buf, 0, bytes)
    device.queue.submit([enc.finish()])
    await buf.mapAsync(GPUMapMode.READ)
    const out = new Float32Array(buf.getMappedRange().slice(0))
    buf.unmap(); buf.destroy()
    return out
  }
  async function readDensity () {
    const bytes = n * 4
    const buf = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(buffers.F, 4 * capacity * 4, buf, 0, bytes)
    device.queue.submit([enc.finish()])
    await buf.mapAsync(GPUMapMode.READ)
    const out = new Float32Array(buf.getMappedRange().slice(0))
    buf.unmap(); buf.destroy()
    return out
  }

  return {
    n, capacity, cells, cellDiv, merged, reorder, shape: shape.id, kind, radius: shape.radius, refHeight, width, height, depth, gravity, elements,
    posBuf: buffers.V,
    posOffset: 0,
    prevOffset: 6 * vec4Bytes,
    vec4Bytes,
    step,
    setPlayer (p) { player = p },
    read,
    readDensity,
    get time () { return time },
    destroy () { for (const b of Object.values(buffers)) b.destroy() }
  }
}
