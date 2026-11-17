// The 3D lava pilot's simulation, all WebGPU compute. Robert, after David Li's Fluid Particles
// (david.li/fluid): "I thiunk, we should be able to make a 3d lava lamp using the same methods."
//
// The method is his (FLIP on a staggered MAC grid, Jacobi pressure, FLIP/PIC blend back to the
// particles, RK2 advection), changed for a lamp, where the glass is full of liquid and only the
// wax is particles:
//   - The grid is the water. The whole lamp is liquid, so there is no free surface and no air
//     marker: every cell inside the glass takes part in the pressure solve, and a cell outside it
//     is solid (Neumann). Where no wax is, the grid keeps its own velocity from frame to frame,
//     moved semi-Lagrangian (stable fluids); where wax is, the particles' splatted velocity
//     replaces it by how much wax is there.
//   - The wax is the particles. Each carries velocity and heat. Buoyancy is Boussinesq: a face
//     is pushed up by its wax fraction times (heat - neutral), so hot wax rises, cold wax sinks
//     and the water around it is moved by the pressure solve (the return flow a rising blob drags).
//   - FLIP has no surface tension, so it is added on the grid as a force (CSF): sigma times the
//     curvature of the blurred wax fraction times its gradient (the panel's Cohesion). It rounds
//     blobs and survives the projection, where a plain pull toward the wax is a gradient that the
//     pressure solve cancels. Tried first and measured out (see the comments where they were):
//     moving particles up the wax fraction's gradient, which packed the wax to 2.5 times rest
//     density, and with Li's correction made a ratchet that lifted cold wax.
//   - Li's density correction (divergence less the excess over rest density) is made two sided
//     inside the wax, so wax stretched thin is drawn back together by the flow, and its mean is
//     taken out, because a closed lamp full of liquid has no air cells to absorb it.
//   - The drain: a thread of wax a cell thick is below the grid's resolution and never pinches, so
//     particles in thin wax walk toward the thicker wax near them.
//   - Viscosity: wax is thick and the water thin, so the velocity is smoothed on the grid by an
//     amount that grows with the wax fraction, a few Jacobi passes. Drag damps everything a little.
//   - Heat: a hot spot on the floor (strongest at the middle, like the bulb under a lamp), cooling
//     at the top and a little at the glass and everywhere, and conduction through the grid (each
//     particle eased toward the wax weighted mean heat around it).
// Everything is O(particles + cells) with atomics; no neighbour search. Particle to grid uses
// integer atomics in fixed point (WGSL has no float atomics).
//
// Units are grid cells: the lamp is nx by ny by nz cells, x and z across, y up.

export const SIM_WGSL = /* wgsl */`
struct Params {
  nx: u32, ny: u32, nz: u32, n: u32,
  dt: f32, flip: f32, buoy: f32, neutral: f32,
  heat: f32, cool: f32, ambient: f32, conduct: f32,
  cohesion: f32, visc: f32, drag: f32, rest: f32,
  r0: f32, r1: f32, frame: u32, correction: f32,
  pack: f32, drain: f32, thin: f32, pad2: f32,
  rayO: vec4f, // the pointer's ray origin in cells; w the mode: 0 none, 1 push, 2 heat, 3 cool
  rayD: vec4f, // its unit direction; w its radius in cells
  mouseV: vec4f, // the push's velocity in cells/s; w its strength
}
@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read_write> pos: array<vec4f>; // xyz, heat
@group(0) @binding(2) var<storage, read_write> vel: array<vec4f>;
// Particle to grid sums, fixed point: per face node the weight and weighted velocity of u, v, w
// (6 sections of the node count), then per cell the weight and weighted heat.
@group(0) @binding(3) var<storage, read_write> acc: array<atomic<i32>>;
// The face velocities, 4 sections (CUR, OLD, SAVED, TMP) of 3 components of the node count.
@group(0) @binding(4) var<storage, read_write> gv: array<f32>;
// Per cell: wax fraction, wax fraction times heat, divergence, pressure A, pressure B, the wax
// fraction blurred (a 3³ tent), and the curvature of its level sets.
@group(0) @binding(5) var<storage, read_write> cell: array<f32>;

const WS = 4096.0;
const CUR = 0u; const OLD = 1u; const SAVED = 2u; const TMP = 3u;
const PHI = 0u; const TC = 1u; const DIV = 2u; const PA = 3u; const PB = 4u; const PHIS = 5u; const KAP = 6u;

fn dims() -> vec3i { return vec3i(i32(P.nx), i32(P.ny), i32(P.nz)); }
fn nodeCount() -> u32 { return (P.nx + 1u) * (P.ny + 1u) * (P.nz + 1u); }
fn cellCount() -> u32 { return P.nx * P.ny * P.nz; }
fn nidx(q: vec3i) -> u32 { return u32(q.x) + (P.nx + 1u) * (u32(q.y) + (P.ny + 1u) * u32(q.z)); }
fn cidx(q: vec3i) -> u32 { return u32(q.x) + P.nx * (u32(q.y) + P.ny * u32(q.z)); }
fn decodeNode(i: u32) -> vec3i { let a = P.nx + 1u; let b = P.ny + 1u; return vec3i(i32(i % a), i32((i / a) % b), i32(i / (a * b))); }
fn decodeCell(i: u32) -> vec3i { return vec3i(i32(i % P.nx), i32((i / P.nx) % P.ny), i32(i / (P.nx * P.ny))); }
fn G(sec: u32, c: u32, i: u32) -> u32 { return (sec * 3u + c) * nodeCount() + i; }
fn CL(sec: u32, i: u32) -> u32 { return sec * cellCount() + i; }
fn SUMAT() -> u32 { return 6u * nodeCount() + 2u * cellCount(); } // the correction's sum and the liquid cells' count
fn axis(c: u32) -> vec3i { return select(select(vec3i(0, 0, 1), vec3i(0, 1, 0), c == 1u), vec3i(1, 0, 0), c == 0u); }
// Where component c lives in its node: u at (i, j+.5, k+.5) and so on (MAC).
fn offs(c: u32) -> vec3f { return vec3f(0.5) - 0.5 * vec3f(axis(c)); }
fn validNode(c: u32, q: vec3i) -> bool { return all(q >= vec3i(0)) && all(q <= dims() - vec3i(1) + axis(c)); }
fn corner(o: u32) -> vec3i { return vec3i(i32(o & 1u), i32((o >> 1u) & 1u), i32(o >> 2u)); }
fn tri(f: vec3f, d: vec3i) -> f32 {
  let s = select(vec3f(1.0) - f, f, d == vec3i(1));
  return s.x * s.y * s.z;
}
// The glass: a tapered cylinder, radius r0 at the floor to r1 at the top, in cells.
fn lampR(y: f32) -> f32 { return mix(P.r0, P.r1, clamp(y / f32(P.ny), 0.0, 1.0)); }
fn center() -> vec2f { return vec2f(f32(P.nx), f32(P.nz)) * 0.5; }
fn solidCell(q: vec3i) -> bool {
  if (any(q < vec3i(0)) || any(q >= dims())) { return true; }
  let p = vec3f(q) + 0.5;
  return length(p.xz - center()) > lampR(p.y);
}
fn solidFace(c: u32, q: vec3i) -> bool { return solidCell(q) || solidCell(q - axis(c)); }

fn sampleComp(sec: u32, c: u32, p: vec3f) -> f32 {
  let hiI = dims() - vec3i(1) + axis(c);
  let q = clamp(p - offs(c), vec3f(0.0), vec3f(hiI));
  let b = min(vec3i(floor(q)), hiI - vec3i(1));
  let f = q - vec3f(b);
  var s = 0.0;
  for (var o = 0u; o < 8u; o++) {
    let d = corner(o);
    s += tri(f, d) * gv[G(sec, c, nidx(b + d))];
  }
  return s;
}
fn sampleVel(sec: u32, p: vec3f) -> vec3f { return vec3f(sampleComp(sec, 0u, p), sampleComp(sec, 1u, p), sampleComp(sec, 2u, p)); }
fn sampleCell(sec: u32, p: vec3f) -> f32 {
  let hiI = dims() - vec3i(1);
  let q = clamp(p - 0.5, vec3f(0.0), vec3f(hiI));
  let b = min(vec3i(floor(q)), hiI - vec3i(1));
  let f = q - vec3f(b);
  var s = 0.0;
  for (var o = 0u; o < 8u; o++) {
    let d = corner(o);
    s += tri(f, d) * cell[CL(sec, cidx(b + d))];
  }
  return s;
}
// Li's mouse: the distance from the ray as a line, a soft edge at its radius; only in front.
fn rayKernel(x: vec3f) -> f32 {
  let v = x - P.rayO.xyz;
  let d = length(cross(P.rayD.xyz, v));
  let r = P.rayD.w;
  return select(0.0, 1.0 - smoothstep(0.55 * r, r, d), dot(v, P.rayD.xyz) > 0.0);
}

@compute @workgroup_size(64) fn p2g(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= P.n) { return; }
  let p = pos[i].xyz;
  let T = pos[i].w;
  let v = vel[i].xyz;
  let M = nodeCount();
  for (var c = 0u; c < 3u; c++) {
    let q = p - offs(c);
    let b = vec3i(floor(q));
    let f = q - vec3f(b);
    for (var o = 0u; o < 8u; o++) {
      let d = corner(o);
      let n = b + d;
      if (!validNode(c, n)) { continue; }
      let w = tri(f, d);
      let k = nidx(n);
      atomicAdd(&acc[2u * c * M + k], i32(w * WS));
      atomicAdd(&acc[(2u * c + 1u) * M + k], i32(w * v[c] * WS));
    }
  }
  let q = p - 0.5;
  let b = vec3i(floor(q));
  let f = q - vec3f(b);
  let C = cellCount();
  for (var o = 0u; o < 8u; o++) {
    let d = corner(o);
    let n = b + d;
    if (any(n < vec3i(0)) || any(n >= dims())) { continue; }
    let w = tri(f, d);
    let k = cidx(n);
    atomicAdd(&acc[6u * M + k], i32(w * WS));
    atomicAdd(&acc[6u * M + C + k], i32(w * T * WS));
  }
}

@compute @workgroup_size(64) fn cells(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let C = cellCount();
  if (i >= C) { return; }
  let M = nodeCount();
  cell[CL(PHI, i)] = f32(atomicLoad(&acc[6u * M + i])) / WS / P.rest;
  cell[CL(TC, i)] = f32(atomicLoad(&acc[6u * M + C + i])) / WS / P.rest;
}

@compute @workgroup_size(64) fn blurPhi(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellCount()) { return; }
  let q = decodeCell(i);
  // over the liquid only: the glass and floor are not thin wax, or the wax would be pulled off them
  var s = 0.0;
  var ws = 0.0;
  for (var dz = -1; dz <= 1; dz++) {
    for (var dy = -1; dy <= 1; dy++) {
      for (var dx = -1; dx <= 1; dx++) {
        let n = q + vec3i(dx, dy, dz);
        if (solidCell(n)) { continue; }
        let w = f32((2 - abs(dx)) * (2 - abs(dy)) * (2 - abs(dz)));
        s += w * cell[CL(PHI, cidx(n))];
        ws += w;
      }
    }
  }
  cell[CL(PHIS, i)] = s / max(ws, 1.0);
}

fn phiS(q: vec3i) -> f32 {
  let c = clamp(q, vec3i(0), dims() - vec3i(1));
  return cell[CL(PHIS, cidx(c))];
}
// The curvature of the blurred wax fraction, minus the divergence of its unit gradient, from the
// unit gradient on the cell's six faces (central differences across each face).
fn faceNormal(q: vec3i, a: u32) -> f32 {
  let e = axis(a);
  let b = axis((a + 1u) % 3u);
  let c = axis((a + 2u) % 3u);
  let ga = phiS(q + e) - phiS(q);
  let gb = 0.25 * (phiS(q + b) + phiS(q + e + b) - phiS(q - b) - phiS(q + e - b));
  let gc = 0.25 * (phiS(q + c) + phiS(q + e + c) - phiS(q - c) - phiS(q + e - c));
  return ga / max(sqrt(ga * ga + gb * gb + gc * gc), 0.02);
}
@compute @workgroup_size(64) fn curvature(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellCount()) { return; }
  let q = decodeCell(i);
  var k = 0.0;
  for (var a = 0u; a < 3u; a++) { k -= faceNormal(q, a) - faceNormal(q - axis(a), a); }
  cell[CL(KAP, i)] = clamp(k, -2.0, 2.0);
}

fn cellPhiT(q: vec3i) -> vec2f {
  if (any(q < vec3i(0)) || any(q >= dims())) { return vec2f(0.0); }
  let k = cidx(q);
  return vec2f(cell[CL(PHI, k)], cell[CL(TC, k)]);
}

// Advect the water, take the wax's velocity where there is wax, save it (FLIP's baseline), then
// the forces: drag, buoyancy, the pointer's push.
@compute @workgroup_size(64) fn grid(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  let M = nodeCount();
  if (i >= M) { return; }
  let q = decodeNode(i);
  for (var c = 0u; c < 3u; c++) {
    if (!validNode(c, q) || solidFace(c, q)) {
      gv[G(CUR, c, i)] = 0.0;
      gv[G(SAVED, c, i)] = 0.0;
      continue;
    }
    let x = vec3f(q) + offs(c);
    let u0 = sampleVel(OLD, x);
    var v = sampleComp(OLD, c, x - P.dt * u0);
    let w = f32(atomicLoad(&acc[2u * c * M + i])) / WS;
    if (w > 0.0) {
      let avg = f32(atomicLoad(&acc[(2u * c + 1u) * M + i])) / WS / w;
      v = mix(v, avg, min(w, 1.0));
    }
    gv[G(SAVED, c, i)] = v;
    v = v / (1.0 + P.drag * P.dt);
    if (c == 1u) {
      let a = cellPhiT(q);
      let b = cellPhiT(q - vec3i(0, 1, 0));
      let wsum = a.x + b.x;
      if (wsum > 1e-4) {
        let T = (a.y + b.y) / wsum;
        v += P.dt * P.buoy * min(0.5 * wsum, 1.0) * (T - P.neutral);
      }
    }
    // surface tension (CSF): sigma times curvature times the wax fraction's gradient across the face
    let kf = 0.5 * (cell[CL(KAP, cidx(q))] + cell[CL(KAP, cidx(q - axis(c)))]);
    v += P.dt * P.cohesion * kf * (phiS(q) - phiS(q - axis(c)));
    if (P.rayO.w == 1.0) {
      v += P.mouseV[c] * P.mouseV.w * rayKernel(x);
    }
    gv[G(CUR, c, i)] = v;
  }
}

fn viscStep(src: u32, dst: u32, i: u32) {
  let q = decodeNode(i);
  for (var c = 0u; c < 3u; c++) {
    if (!validNode(c, q) || solidFace(c, q)) { gv[G(dst, c, i)] = 0.0; continue; }
    let v = gv[G(src, c, i)];
    var s = 0.0;
    for (var a = 0u; a < 6u; a++) {
      let e = axis(a % 3u) * select(1, -1, a >= 3u);
      let nb = q + e;
      // free slip at the glass: a missing neighbour counts as this face
      s += select(v, gv[G(src, c, nidx(nb))], validNode(c, nb) && !solidFace(c, nb));
    }
    let ph = 0.5 * (cellPhiT(q).x + cellPhiT(q - axis(c)).x);
    let k = clamp(P.visc * (0.08 + min(ph, 1.0)), 0.0, 0.95);
    gv[G(dst, c, i)] = mix(v, s / 6.0, k);
  }
}
@compute @workgroup_size(64) fn viscA(@builtin(global_invocation_id) id: vec3u) { if (id.x < nodeCount()) { viscStep(CUR, TMP, id.x); } }
@compute @workgroup_size(64) fn viscB(@builtin(global_invocation_id) id: vec3u) { if (id.x < nodeCount()) { viscStep(TMP, CUR, id.x); } }

@compute @workgroup_size(64) fn divergence(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= cellCount()) { return; }
  let q = decodeCell(i);
  if (solidCell(q)) { cell[CL(DIV, i)] = 0.0; return; }
  let n0 = nidx(q);
  let d = gv[G(CUR, 0u, nidx(q + vec3i(1, 0, 0)))] - gv[G(CUR, 0u, n0)]
        + gv[G(CUR, 1u, nidx(q + vec3i(0, 1, 0)))] - gv[G(CUR, 1u, n0)]
        + gv[G(CUR, 2u, nidx(q + vec3i(0, 0, 1)))] - gv[G(CUR, 2u, n0)];
  // Li's density correction: wax packed past its rest density is pushed apart. His air cells
  // (pressure 0) absorb the source; a closed lamp full of liquid cannot, so the source's mean
  // over the liquid is taken out in the Jacobi (the sum and count gathered here).
  // Two sided inside the wax: thinned wax (under rest density where the blurred fraction says it
  // is inside a blob) is drawn back together the same way. One sided, the wax spread into sheets:
  // the median particle's cell fell from 0.78 to 0.45 of rest density in 24 s of cycling.
  let phi = cell[CL(PHI, i)];
  let inside = smoothstep(0.3, 0.7, cell[CL(PHIS, i)]);
  let src = P.correction * (max(phi - 1.0, 0.0) + P.pack * inside * min(phi - 1.0, 0.0));
  cell[CL(DIV, i)] = d - src;
  atomicAdd(&acc[SUMAT()], i32(src * WS));
  atomicAdd(&acc[SUMAT() + 1u], 1);
}

fn jacobi(src: u32, dst: u32, i: u32) {
  let mean = f32(atomicLoad(&acc[SUMAT()])) / WS / max(f32(atomicLoad(&acc[SUMAT() + 1u])), 1.0);
  let q = decodeCell(i);
  if (solidCell(q)) { cell[CL(dst, i)] = 0.0; return; }
  var s = 0.0;
  var n = 0.0;
  for (var a = 0u; a < 6u; a++) {
    let nb = q + axis(a % 3u) * select(1, -1, a >= 3u);
    if (!solidCell(nb)) { s += cell[CL(src, cidx(nb))]; n += 1.0; }
  }
  cell[CL(dst, i)] = select(0.0, (s - cell[CL(DIV, i)] - mean) / n, n > 0.0);
}
@compute @workgroup_size(64) fn jacobiA(@builtin(global_invocation_id) id: vec3u) { if (id.x < cellCount()) { jacobi(PA, PB, id.x); } }
@compute @workgroup_size(64) fn jacobiB(@builtin(global_invocation_id) id: vec3u) { if (id.x < cellCount()) { jacobi(PB, PA, id.x); } }

@compute @workgroup_size(64) fn project(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= nodeCount()) { return; }
  let q = decodeNode(i);
  for (var c = 0u; c < 3u; c++) {
    var v = 0.0;
    if (validNode(c, q) && !solidFace(c, q)) {
      v = gv[G(CUR, c, i)] - (cell[CL(PA, cidx(q))] - cell[CL(PA, cidx(q - axis(c)))]);
    }
    gv[G(CUR, c, i)] = v;
    gv[G(OLD, c, i)] = v;
  }
}

fn hash(a: u32, b: u32) -> f32 {
  var h = a * 747796405u + b * 2891336453u + 277803737u;
  h = (h ^ (h >> 17u)) * 0xed5ad4bbu;
  h = h ^ (h >> 11u);
  return f32(h & 0xffffffu) / 16777216.0;
}

@compute @workgroup_size(64) fn g2p(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= P.n) { return; }
  let p = pos[i].xyz;
  var T = pos[i].w;
  let un = sampleVel(CUR, p);
  let us = sampleVel(SAVED, p);
  var v = mix(un, vel[i].xyz + (un - us), P.flip);
  // RK2 through the grid, as Li does
  let mid = p + 0.5 * P.dt * un;
  let um = sampleVel(CUR, mid);
  var np = p + P.dt * um;
  // Li's jitter, 5% of the speed, keeps particles off a lattice
  let rnd = vec3f(hash(i, P.frame * 3u), hash(i, P.frame * 3u + 1u), hash(i, P.frame * 3u + 2u)) - 0.5;
  np += 0.1 * rnd * length(um) * P.dt;
  // The drain: a thread of wax a cell or so thick is below what the grid's surface tension can
  // resolve, so it never pinches (a blob rose on a thread from the pool and the wax stayed one
  // piece, 0.94 to 0.98 of it joined, in every setting tried). Particles in thin wax walk toward
  // the thicker wax near them, so a thread empties into the blobs at its ends and parts between.
  let fs = sampleCell(PHIS, p);
  if (P.drain > 0.0 && fs < P.thin && fs > 0.0) {
    let gs = vec3f(
      sampleCell(PHIS, p + vec3f(0.7, 0.0, 0.0)) - sampleCell(PHIS, p - vec3f(0.7, 0.0, 0.0)),
      sampleCell(PHIS, p + vec3f(0.0, 0.7, 0.0)) - sampleCell(PHIS, p - vec3f(0.0, 0.7, 0.0)),
      sampleCell(PHIS, p + vec3f(0.0, 0.0, 0.7)) - sampleCell(PHIS, p - vec3f(0.0, 0.0, 0.7)));
    let gl = length(gs);
    if (gl > 1e-4) { np += P.dt * P.drain * (1.0 - fs / P.thin) * gs / gl; }
  }
  // heat
  let cxz = center();
  let r = length(p.xz - cxz);
  let R = lampR(p.y);
  let floorF = (1.0 - smoothstep(0.0, 3.5, p.y)) * exp(-pow(r / (0.55 * R), 2.0));
  let topF = smoothstep(f32(P.ny) - 12.0, f32(P.ny) - 1.0, p.y);
  let wallF = smoothstep(R - 3.0, R, r);
  let phiHere = sampleCell(PHI, p);
  if (phiHere > 1e-3) {
    let Tn = sampleCell(TC, p) / phiHere;
    T += min(P.conduct * P.dt, 1.0) * (Tn - T);
  }
  // cooling grows with height (the top of a lamp is the coolest), strongest under the cap
  let hy = p.y / f32(P.ny);
  T += P.dt * (P.heat * floorF * (1.0 - T) - P.cool * (topF + 0.15 * wallF) * T - P.ambient * (1.0 + 3.0 * hy) * (T - 0.2));
  if (P.rayO.w == 2.0) { T += 2.5 * P.dt * rayKernel(p) * (1.0 - T); }
  if (P.rayO.w == 3.0) { T -= 2.5 * P.dt * rayKernel(p) * T; }
  T = clamp(T, 0.0, 1.0);
  // the glass
  np.y = clamp(np.y, 0.6, f32(P.ny) - 0.6);
  if ((np.y <= 0.6 && v.y < 0.0) || (np.y >= f32(P.ny) - 0.6 && v.y > 0.0)) { v.y = 0.0; }
  let off = np.xz - cxz;
  let rn = length(off);
  let Rm = lampR(np.y) - 0.8;
  if (rn > Rm) {
    let nrm = off / rn;
    np = vec3f(cxz.x + nrm.x * Rm, np.y, cxz.y + nrm.y * Rm);
    let vr = dot(v.xz, nrm);
    if (vr > 0.0) { v = vec3f(v.x - vr * nrm.x, v.y, v.z - vr * nrm.y); }
  }
  pos[i] = vec4f(np, T);
  vel[i] = vec4f(v, 0.0);
}
`

const WG = 64
export const PARAM_FLOATS = 36

// The lamp's shape in cells for a grid of nx across: radius at the floor and at the top.
export function lampShape (nx) {
  return { r0: 0.46 * nx, r1: 0.31 * nx }
}

// Wax filling the bottom of the lamp up to a fraction of its volume, cold.
function seed (n, nx, ny, nz, fill) {
  const { r0, r1 } = lampShape(nx)
  const rAt = y => r0 + (r1 - r0) * (y / ny) - 0.8
  // the height that holds `fill` of the volume
  let total = 0
  const slices = 2000
  for (let s = 0; s < slices; s++) total += Math.PI * rAt((s + 0.5) / slices * ny) ** 2
  let accum = 0
  let yFill = ny
  for (let s = 0; s < slices; s++) {
    accum += Math.PI * rAt((s + 0.5) / slices * ny) ** 2
    if (accum >= fill * total) { yFill = (s + 1) / slices * ny; break }
  }
  const volumeCells = fill * total * ny / slices
  const pos = new Float32Array(n * 4)
  const cx = nx / 2
  const cz = nz / 2
  for (let i = 0; i < n; i++) {
    let x, y, z
    for (;;) {
      y = 0.6 + Math.random() * (yFill - 0.6)
      const R = rAt(y)
      x = (Math.random() * 2 - 1) * R
      z = (Math.random() * 2 - 1) * R
      if (x * x + z * z <= R * R) break
    }
    pos[i * 4] = cx + x
    pos[i * 4 + 1] = y
    pos[i * 4 + 2] = cz + z
    pos[i * 4 + 3] = 0.25 + Math.random() * 0.05
  }
  return { pos, rest: n / volumeCells, yFill }
}

export function createSim (device, { n, nx, ny, nz, fill = 0.22 }) {
  const M = (nx + 1) * (ny + 1) * (nz + 1)
  const C = nx * ny * nz
  const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
  const seeded = seed(n, nx, ny, nz, fill)
  const posBuf = device.createBuffer({ size: n * 16, usage, mappedAtCreation: true })
  new Float32Array(posBuf.getMappedRange()).set(seeded.pos)
  posBuf.unmap()
  const velBuf = device.createBuffer({ size: n * 16, usage })
  const accBuf = device.createBuffer({ size: (6 * M + 2 * C + 2) * 4, usage })
  const gvBuf = device.createBuffer({ size: 12 * M * 4, usage })
  const cellBuf = device.createBuffer({ size: 7 * C * 4, usage })
  const paramBuf = device.createBuffer({ size: PARAM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })

  const module = device.createShaderModule({ code: SIM_WGSL, label: 'lava3d sim' })
  module.getCompilationInfo().then(info => { for (const m of info.messages) console.error('lava3d sim wgsl', m.lineNum, m.message) })
  const storage = { type: 'storage' }
  const layout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ...[1, 2, 3, 4, 5].map(binding => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: storage }))
    ]
  })
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] })
  const pipe = entryPoint => device.createComputePipeline({ layout: pipelineLayout, compute: { module, entryPoint } })
  const P = Object.fromEntries(['p2g', 'cells', 'blurPhi', 'curvature', 'grid', 'viscA', 'viscB', 'divergence', 'jacobiA', 'jacobiB', 'project', 'g2p'].map(e => [e, pipe(e)]))
  const bindGroup = device.createBindGroup({
    layout,
    entries: [paramBuf, posBuf, velBuf, accBuf, gvBuf, cellBuf].map((buffer, binding) => ({ binding, resource: { buffer } }))
  })

  const params = new ArrayBuffer(PARAM_FLOATS * 4)
  const f32 = new Float32Array(params)
  const u32 = new Uint32Array(params)
  const shape = lampShape(nx)
  let frame = 0
  const groups = count => Math.ceil(count / WG)

  // opts: dt, flip, buoy, neutral, heat, cool, ambient, conduct, cohesion, visc, drag, correction,
  // viscIters, jacobiIters, ray { o, d, mode, radius, v, strength }
  // passes(name) gives a compute pass descriptor (with timestamps when measuring).
  function step (encoder, o, passes) {
    u32[0] = nx; u32[1] = ny; u32[2] = nz; u32[3] = n
    f32[4] = o.dt; f32[5] = o.flip; f32[6] = o.buoy; f32[7] = o.neutral
    f32[8] = o.heat; f32[9] = o.cool; f32[10] = o.ambient; f32[11] = o.conduct
    f32[12] = o.cohesion; f32[13] = o.visc; f32[14] = o.drag; f32[15] = seeded.rest
    f32[16] = shape.r0; f32[17] = shape.r1; u32[18] = frame++; f32[19] = o.correction
    const r = o.ray
    f32[20] = o.pack; f32[21] = o.drain; f32[22] = o.thin
    f32.set([r.o[0], r.o[1], r.o[2], r.mode, r.d[0], r.d[1], r.d[2], r.radius, r.v[0], r.v[1], r.v[2], r.strength], 24)
    device.queue.writeBuffer(paramBuf, 0, params)

    encoder.clearBuffer(accBuf)
    let pass = encoder.beginComputePass(passes('p2g'))
    pass.setBindGroup(0, bindGroup)
    pass.setPipeline(P.p2g); pass.dispatchWorkgroups(groups(n))
    pass.setPipeline(P.cells); pass.dispatchWorkgroups(groups(C))
    pass.setPipeline(P.blurPhi); pass.dispatchWorkgroups(groups(C))
    pass.setPipeline(P.curvature); pass.dispatchWorkgroups(groups(C))
    pass.end()

    pass = encoder.beginComputePass(passes('grid'))
    pass.setBindGroup(0, bindGroup)
    pass.setPipeline(P.grid); pass.dispatchWorkgroups(groups(M))
    for (let k = 0; k < o.viscIters; k++) {
      pass.setPipeline(P.viscA); pass.dispatchWorkgroups(groups(M))
      pass.setPipeline(P.viscB); pass.dispatchWorkgroups(groups(M))
    }
    pass.end()

    pass = encoder.beginComputePass(passes('pressure'))
    pass.setBindGroup(0, bindGroup)
    pass.setPipeline(P.divergence); pass.dispatchWorkgroups(groups(C))
    for (let k = 0; k < o.jacobiIters; k += 2) {
      pass.setPipeline(P.jacobiA); pass.dispatchWorkgroups(groups(C))
      pass.setPipeline(P.jacobiB); pass.dispatchWorkgroups(groups(C))
    }
    pass.setPipeline(P.project); pass.dispatchWorkgroups(groups(M))
    pass.end()

    pass = encoder.beginComputePass(passes('g2p'))
    pass.setBindGroup(0, bindGroup)
    pass.setPipeline(P.g2p); pass.dispatchWorkgroups(groups(n))
    pass.end()
  }

  function destroy () {
    for (const b of [posBuf, velBuf, accBuf, gvBuf, cellBuf, paramBuf]) b.destroy()
  }

  return { step, destroy, posBuf, velBuf, n, nx, ny, nz, rest: seeded.rest, shape }
}
