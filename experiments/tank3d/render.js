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
//
// Smooth and Blend, the 2D lamp's (src/render/glRenderer.js), a separable Gaussian blur of the field
// (sigma half the radius, as in 2D), three 1D passes (x, y, z). Robert: "the only thing left is this
// rough surface. you can see the particles and their movement too pronounced, could we apply some
// smoothing ad the edges like we did in 2d?" Here the blurred field is the one the surface is shaded
// from (its normal, colour and occlusion), not the one the march cuts: the shape is the tent's field
// as before. Blurring the cut field, as 2D does, was tried first: at Smooth 2 spacings it hid 21 of 81
// small pieces after a slice (pieces of 5 to 19 particles peaked at 0.28 to 0.51 against the iso of 0.5;
// the droplet beads only lift pieces under about nine), while the visible crinkle is almost all in the
// shading (without specular and rim the front view's high pass fell from 5.0 to 0.9). Shaded from the
// blurred field the silhouettes, the droplets and the sizes are exactly the field's, and the high pass
// on the lava falls by about a quarter at Smooth 3 (pool 3.24 to 2.30, mound 4.64 to 3.49).
// Smooth is the density's radius in particle spacings; Blend the heat colour's, never under Smooth's
// (Robert, in 2D: "Inside a big smooth like 20 or 24 looks really good, but it makes the edges too fuzzy
// instead of crisp"); the colour is averaged weighted by the density, so it never bleeds outside the
// lava. The blur runs at half resolution (the field averaged 2 by 2 by 2 first): at full resolution it
// cost 4 to 5 ms at Smooth 3, at half 0.6 to 0.9 (1.1 to 1.4 at Smooth 3, Blend 4), and a field blurred
// that wide has nothing finer than half resolution to lose. MAX_BLUR bounds the loop, in half resolution voxels.

import { computePhase } from './profile.js'

// Debug view (DEBUG_NOTE below): the splat's debug build also counts each voxel's writes (dcnt) and, for
// the band view, colours each particle by its class instead of its heat; the plain build is the text it
// always was (the debug lines are left out of the string, not branched past).
// Lean splat (lean): a write whose integer share is 0 (the kernel's outer shell, where (1 - q)^3 times
// 1024 is under 1, and a colour channel the theme leaves near 0) adds nothing to the u32 sums, so its
// atomic is left out; the sums, and so the field, are the same to the bit.
const splatWGSL = (debug, sparse = debug, lean = false) => /* wgsl */`
struct RP { dims: vec4u, origin: vec4f, k: vec4f, at: vec4f, c0: vec4f, c1: vec4f, c2: vec4f, c3: vec4f, c4: vec4f, nk: vec4f }
@group(0) @binding(0) var<uniform> R: RP;
@group(0) @binding(1) var<storage, read> V: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> racc: array<atomic<u32>>;
@group(0) @binding(3) var<uniform> prevAt: vec4u;
@group(0) @binding(4) var<storage, read> F: array<f32>;
${debug ? `@group(0) @binding(5) var<storage, read_write> dcnt: array<atomic<u32>>;
@group(0) @binding(6) var<storage, read> GF: array<f32>;
@group(0) @binding(7) var<uniform> dsp: vec4u; // x: view (5 band), y: the bulk flags' offset in GF, z: FLIP N RELAX on` : ''}
${sparse ? '@group(0) @binding(8) var<storage, read_write> bricks: array<u32>; // Sparse field: the 4 voxel bricks this frame wrote into' : ''}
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
// Robert again, after a hunt that blamed black beads on black: "violently cut up a hot blob and watch the
// small particles disappear and reaapper as they recombine." Measured with the Debug view hidden pieces
// (main.js hiddenScan) on 2128 sightings of pieces after violent cuts of hot blobs in Relax and 1734 in
// FLIP N RELAX: 34 and 29 pieces the sim had with nothing in front of them were not drawn, 28 of the
// Relax ones lone particles, and 90 and 57 more were specks under a third of a bead's area. Three causes,
// each by the number: the density the bead faded by took in the glass's particles, so a droplet against
// any wall (the back, the sides, the ceiling) had a density of 1.5 to 4 from the glass alone and no bead
// (now the sim's LDENS, the lava alone: 34 to 16 and 29 to 14); a droplet with lava 1.5 to 2.45 spacings
// off, too far to join it in the field, had a density of 0.1 to 0.5 from it and lost up to half its bead
// (the fade now starts at DROP_FROM: 16 to 12, 14 to 13); and the bead was set at a particle in a voxel's
// middle, where a lone bead peaked at 0.50 to 0.56 against the iso of 0.5, so where it sat in its voxel
// tipped it under or left a speck (Drop floor, main.js dropFloor: its worst place still 10% over the iso: 12 to
// 4 and 13 to 9, specks 77 to 30 and 41 to 19); of the Relax 4, two had footprints a nearer piece took and two
// read big lava's field in their peak. All three on, two more cuts each: Relax 0 of 200, FLIP N RELAX 0 of 234.
const DROP = 2.5;
const DROP_FROM = 0.6;
// NECK. Robert: "when the lava stretches, we get that too low of particle density problem and nothing renders
// and we miss all the fine details of the stretch and snap interaction". Measured with main.js neckScan (the
// particles the sim holds together on two sides with under 24 neighbours within its radius, the frame drawn
// with the background swapped for magenta): no neck particle was ever left without lava at its pixel (0 of
// 211 sightings, a step apart through a pinch in Relax at Grain 100; 0 of 662 on Robert's FLIP N RELAX link
// at Grain 160; 0 of 18 and 13 in FLIP N RELAX at 100 and Relax at 160), and the pieces it snaps into are the
// sim's own (nothing within its radius across the gap). What does happen is that the field at a neck sits on
// the iso: 0.52 to 0.65 at its particles against 0.76 or more at a flat surface's, so it is drawn as a hairline
// (drawn radius 0.17 to 0.33 spacings at its thinnest tenth, where a lone droplet's bead is 0.5) that wavers in
// and out (1,121 neck pixels changed a step of 19,000, 27 to 77 a step), then snaps early and the pieces pop up
// rounder. On the same particles Sparse field off, Skip levels 1, Round droplets off and Smooth 0 changed none
// of it to the pixel (56 of 211 under 0.6, 25 hairlines, 1,121 flips), Drop floor 0 and Anti-alias off made it
// worse (35 and 38 hairlines), Detail fine (another pinch) left 9% under 0.6 and 903 flips of 11,551. The sim's density cannot tell a neck from a surface (LDENS 3.9 to 4.1 at
// both: the surface tension packs a neck's particles to 0.8 spacings), but its neighbour count can (under
// 24 in a neck, 32 to 48 on a flat surface), so the density pass now counts the lava within its radius
// (sim.js NCOUNT) and a particle under Neck size (32) weighs up to 1 + Necks more, by the square of how far
// under it is, full at a quarter of it, never less than its bead. A lattice model of the kernel says why:
// a neck at the rest spacing is drawn at its volume's radius (5 across: 1.16 against 1.26 spacings), stretched
// 1.6 times along it 0.71 against 1.0, at 2 times pinched to nothing between its layers; with the weight
// 1.23 and continuous. Tried first, the density compensated splat (rest over LDENS, capped at 2): necks as
// thick, but every flat surface swelled with them (12,300 to 17,300 more lava pixels of 660,000 in calm scenes,
// against 4 to 330 for the count). The weight also fills out pieces of 10 to 30 particles that the field drew
// under their volume (a lattice droplet of 27 drawn 1.54 spacings across its radius against 1.86, 1.61 with it);
// a lone droplet keeps its bead, which is larger.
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
  // Merge (sim.js): a merged particle drawn as its mass, the footprint the cube root of it wider at
  // the same peak, so its field holds the volume its lava held; a free slot is not drawn
  var mass = 1.0;
  if (prevAt.z > 0u) { mass = F[prevAt.z + i]; if (mass <= 0.0) { return; } }
  let p = mix(V[prevAt.x + i], V[i], R.k.z);
  let u = round(p.w * R.k.w * 2047.0) / 2047.0;
  ${debug ? 'var' : 'let'} col = heatColor(u);
  ${debug ? `if (dsp.x == 5u) {
    let isBulk = dsp.z == 1u && GF[dsp.y + i] > 0.5;
    col = select(select(vec3f(1.0, 0.3, 0.12), vec3f(0.15, 0.4, 1.0), isBulk), vec3f(0.2, 1.0, 0.35), mass > 1.0);
  }` : ''}
  let dl = clamp((DROP - F[prevAt.y + i]) / (DROP - DROP_FROM), 0.0, 1.0);
  var bead = 1.0 + R.at.w * dl * dl;
  // Necks (NECK above): nk.x Necks, nk.y Neck size, nk.z where the weight is full; the sim's count at prevAt.w
  if (R.nk.x > 0.0) {
    let tn = clamp((R.nk.y - F[prevAt.w + i]) / (R.nk.y - R.nk.z), 0.0, 1.0);
    bead = max(bead, 1.0 + R.nk.x * tn * tn);
  }
  let pr = (p.xyz - R.origin.xyz) / R.origin.w;
  let h = R.k.x * select(1.0, pow(mass, 1.0 / 3.0), mass > 1.0);
  let dimsI = vec3i(R.dims.xyz);
  let lo = max(vec3i(ceil(pr - 0.5 - h)), vec3i(0));
  let hi = min(vec3i(floor(pr - 0.5 + h)), dimsI - vec3i(1));
  let Vn = R.dims.x * R.dims.y * R.dims.z;
  let ih2 = 1.0 / (h * h);
  ${sparse ? `if (all(lo <= hi)) {
    let bd = (dimsI + 3) / 4;
    for (var bz = lo.z / 4; bz <= hi.z / 4; bz++) { for (var by = lo.y / 4; by <= hi.y / 4; by++) { for (var bx = lo.x / 4; bx <= hi.x / 4; bx++) {
      bricks[u32(bx + bd.x * (by + bd.y * bz))] = 1u;
    } } }
  }` : ''}
  for (var z = lo.z; z <= hi.z; z++) {
    for (var y = lo.y; y <= hi.y; y++) {
      for (var x = lo.x; x <= hi.x; x++) {
        let d = vec3f(f32(x), f32(y), f32(z)) + 0.5 - pr;
        let q = dot(d, d) * ih2;
        if (q < 1.0) {
          let a = 1.0 - q;
          let w = a * a * a * WR * bead;
          let kk = u32(x) + R.dims.x * (u32(y) + R.dims.y * u32(z));
          ${lean ? `let wi = u32(w);
          if (wi > 0u) {
            atomicAdd(&racc[kk], wi);
            let cr = u32(w * col.r); let cg = u32(w * col.g); let cb = u32(w * col.b);
            if (cr > 0u) { atomicAdd(&racc[Vn + kk], cr); }
            if (cg > 0u) { atomicAdd(&racc[2u * Vn + kk], cg); }
            if (cb > 0u) { atomicAdd(&racc[3u * Vn + kk], cb); }
          }` : `atomicAdd(&racc[kk], u32(w));
          atomicAdd(&racc[Vn + kk], u32(w * col.r));
          atomicAdd(&racc[2u * Vn + kk], u32(w * col.g));
          atomicAdd(&racc[3u * Vn + kk], u32(w * col.b));`}
          ${debug ? 'atomicAdd(&dcnt[kk], 1u);' : ''}
        }
      }
    }
  }
}
`
// Sparse field. The Debug view's first numbers: 85% of the field's voxels are never written (the tank
// is mostly empty water), yet the resolve read 108 values for each of them, and the coarse max and the
// halving went over them too, every frame. Now the splat also marks each 4 voxel brick it writes into
// (a few plain stores a particle), and those passes do nothing where no marked brick is near: there the
// result is exactly 0 (nothing was added), so the field is the same to the bit. Where it was 0 last
// frame too (last frame's marks, kept in a second buffer, swapped each frame) the texture already holds
// the 0 and is not even written. The accumulation buffer was cleared whole every frame (16 bytes a
// voxel); now only its marked bricks are, after the resolve (CLEAR_WGSL). A frame after the field was
// made, or drawn the old way, writes and clears everything once (force), so nothing stale survives.
// ?sparse=0 is the old way.
const BRICKS_WGSL = /* wgsl */`
@group(0) @binding(8) var<storage, read> bricksC: array<u32>;
@group(0) @binding(9) var<storage, read> bricksP: array<u32>;
@group(0) @binding(10) var<uniform> force: vec4u;
// any brick holding a voxel in vlo..vhi (clamped to the field fd) marked this frame (prev false) or last
fn marked(vlo: vec3i, vhi: vec3i, fd: vec3i, prev: bool) -> bool {
  if (prev && force.x == 1u) { return true; }
  let bd = (fd + 3) / 4;
  let lo = max(vlo, vec3i(0)) / 4;
  let hi = min(vhi, fd - 1) / 4;
  for (var z = lo.z; z <= hi.z; z++) { for (var y = lo.y; y <= hi.y; y++) { for (var x = lo.x; x <= hi.x; x++) {
    let k = u32(x + bd.x * (y + bd.y * z));
    if (prev) { if (bricksP[k] != 0u) { return true; } } else { if (bricksC[k] != 0u) { return true; } }
  } } }
  return false;
}
`
const CLEAR_WGSL = /* wgsl */`
struct RP { dims: vec4u, origin: vec4f, k: vec4f, at: vec4f, c0: vec4f, c1: vec4f, c2: vec4f, c3: vec4f, c4: vec4f, nk: vec4f }
@group(0) @binding(0) var<uniform> R: RP;
@group(0) @binding(1) var<storage, read_write> racc: array<u32>;
@group(0) @binding(8) var<storage, read> bricksC: array<u32>;
@compute @workgroup_size(4, 4, 4) fn clearBricks(@builtin(global_invocation_id) id: vec3u, @builtin(workgroup_id) b: vec3u) {
  let bd = (R.dims.xyz + 3u) / 4u;
  if (bricksC[b.x + bd.x * (b.y + bd.y * b.z)] == 0u || any(id >= R.dims.xyz)) { return; }
  let Vn = R.dims.x * R.dims.y * R.dims.z;
  let kk = id.x + R.dims.x * (id.y + R.dims.y * id.z);
  racc[kk] = 0u; racc[Vn + kk] = 0u; racc[2u * Vn + kk] = 0u; racc[3u * Vn + kk] = 0u;
}
`
const resolveWGSL = sparse => /* wgsl */`
struct RP { dims: vec4u, origin: vec4f, k: vec4f, at: vec4f, c0: vec4f, c1: vec4f, c2: vec4f, c3: vec4f, c4: vec4f, nk: vec4f }
@group(0) @binding(0) var<uniform> R: RP;
@group(0) @binding(1) var<storage, read> racc: array<u32>;
@group(0) @binding(2) var field: texture_storage_3d<rgba16float, write>;
const WR = 1024.0;
${sparse ? BRICKS_WGSL : ''}
@compute @workgroup_size(4, 4, 4) fn resolve(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= R.dims.xyz)) { return; }
  ${sparse ? `{
    let fd = vec3i(R.dims.xyz);
    let v = vec3i(id);
    if (!marked(v - 1, v + 1, fd, false)) { if (marked(v - 1, v + 1, fd, true)) { textureStore(field, id, vec4f(0.0)); } return; }
  }` : ''}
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
const MAX_BLUR = 12
// The field averaged 2 by 2 by 2 into the half resolution grid the blur runs on.
const halfWGSL = sparse => /* wgsl */`
${sparse ? BRICKS_WGSL : ''}
@group(0) @binding(0) var src: texture_3d<f32>;
@group(0) @binding(1) var dst: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4) fn half(@builtin(global_invocation_id) id: vec3u) {
  let hd = vec3i(textureDimensions(dst));
  let p = vec3i(id);
  if (any(p >= hd)) { return; }
  let fd = vec3i(textureDimensions(src));
  ${sparse ? 'if (!marked(2 * p - 1, 2 * p + 2, fd, false)) { textureStore(dst, p, vec4f(0.0)); return; } // always stored: the blur writes this texture too' : ''}
  var t = vec4f(0.0);
  for (var k = 0; k < 8; k++) {
    let q = 2 * p + vec3i(k & 1, (k >> 1) & 1, k >> 2);
    if (all(q < fd)) { t += textureLoad(src, q, 0); }
  }
  textureStore(dst, p, t / 8.0);
}
`
const BLUR_WGSL = /* wgsl */`
struct BP { axis: u32, rS: f32, rC: f32, pad: f32 }
@group(0) @binding(0) var<uniform> B: BP;
@group(0) @binding(1) var src: texture_3d<f32>;
@group(0) @binding(2) var dst: texture_storage_3d<rgba16float, write>;
// x: the density, blurred by Smooth (rS, in half resolution voxels); yzw: the colour times the
// density, the colour averaged by Blend (rC, at least rS) weighted by the density, then times the new
// density again, so the march's yzw / x is still the colour.
@compute @workgroup_size(4, 4, 4) fn blur(@builtin(global_invocation_id) id: vec3u) {
  let dims = vec3i(textureDimensions(dst));
  let p = vec3i(id);
  if (any(p >= dims)) { return; }
  var ax = vec3i(0);
  ax[B.axis] = 1;
  let sS = max(0.5, B.rS * 0.5);
  let sC = max(0.5, B.rC * 0.5);
  let c0 = textureLoad(src, p, 0);
  var ds = c0.x;
  var ts = 1.0;
  var num = c0.yzw;
  var den = c0.x;
  let n = min(i32(B.rC), ${MAX_BLUR});
  for (var j = 1; j <= n; j++) {
    let fj = f32(j);
    let wS = select(0.0, exp(-fj * fj / (2.0 * sS * sS)), fj <= B.rS);
    let wC = exp(-fj * fj / (2.0 * sC * sC));
    ts += 2.0 * wS;
    for (var k = -1; k <= 1; k += 2) {
      let q = p + ax * (j * k);
      if (any(q < vec3i(0)) || any(q >= dims)) { continue; }
      let v = textureLoad(src, q, 0);
      ds += wS * v.x;
      num += wC * v.yzw;
      den += wC * v.x;
    }
  }
  let x = ds / ts;
  let col = select(vec3f(0.0), num / den, den > 1e-6);
  textureStore(dst, p, vec4f(x, col * x));
}
`
const coarseWGSL = sparse => /* wgsl */`
${sparse ? BRICKS_WGSL : ''}
@group(0) @binding(0) var fieldT: texture_3d<f32>;
@group(0) @binding(1) var coarse: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4) fn coarsen(@builtin(global_invocation_id) id: vec3u) {
  let cd = textureDimensions(coarse);
  if (any(id >= cd)) { return; }
  let fd = vec3i(textureDimensions(fieldT));
  let base = vec3i(id) * 4;
  ${sparse ? 'if (!marked(base - 2, base + 5, fd, false)) { if (marked(base - 2, base + 5, fd, true)) { textureStore(coarse, id, vec4f(0.0, 0.0, 0.0, 1.0)); } return; }' : ''}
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
// Skip levels: the coarse max's own coarse maxes, 2 by 2 by 2 (8 voxel blocks) and again (16), so the
// march crosses empty water in bigger strides (MARCH_WGSL march). The Debug view's first numbers: 13 of
// a pixel's 19 steps were 4 voxel skips.
const COARSE_UP_WGSL = /* wgsl */`
@group(0) @binding(0) var src: texture_3d<f32>;
@group(0) @binding(1) var dst: texture_storage_3d<r32float, write>;
@compute @workgroup_size(4, 4, 4) fn up(@builtin(global_invocation_id) id: vec3u) {
  let dd = vec3i(textureDimensions(dst));
  let p = vec3i(id);
  if (any(p >= dd)) { return; }
  let sd = vec3i(textureDimensions(src));
  var m = 0.0;
  for (var k = 0; k < 8; k++) {
    let q = min(2 * p + vec3i(k & 1, (k >> 1) & 1, k >> 2), sd - 1);
    m = max(m, textureLoad(src, q, 0).x);
  }
  textureStore(dst, p, vec4f(m, 0.0, 0.0, 1.0));
}
`
// Round droplets' gate (MARCH_WGSL cut): the coarse max over each block and its 26 neighbours, read
// filtered, so wherever it is low there is no bigger lava within a block or so, and it changes smoothly
// from block to block (a gate read per block left a seam where a piece crossed two).
const GATE_WGSL = /* wgsl */`
@group(0) @binding(0) var coarseT: texture_3d<f32>;
@group(0) @binding(1) var gate: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4) fn dilate(@builtin(global_invocation_id) id: vec3u) {
  let cd = vec3i(textureDimensions(coarseT));
  let p = vec3i(id);
  if (any(p >= cd)) { return; }
  var m = 0.0;
  for (var k = 0; k < 27; k++) {
    let q = clamp(p + vec3i(k % 3, (k / 3) % 3, k / 9) - 1, vec3i(0), cd - vec3i(1));
    m = max(m, textureLoad(coarseT, q, 0).x);
  }
  textureStore(gate, p, vec4f(m, 0.0, 0.0, 1.0));
}
`
// Debug view (Robert: "can we profile gpu executions? like gpu pprofs?"). Timestamps price a pass,
// not where inside it the work goes, so the march's debug build counts its own work per pixel and
// draws that in place of the lava: the coarse skips, the fine half voxel steps, the bisection's
// halvings, Anti-alias's steps (its chord, its climbs, its gradients and its second march) and the
// shadings; which pixels took Round droplets' cubic and Anti-alias's paths; the splat's writes per voxel
// along the ray. It is a second pipeline built from this text with the debug lines in (debug true),
// made the first time a view is chosen: the plain pipeline's text has none of them, so off costs
// nothing. With stats on (dbu.y 1) each pixel also adds into dbs: the counts summed and a histogram
// of the steps a pixel, read back by window.tank3d.debugStats().
const DEBUG_WGSL = /* wgsl */`
struct DB { mode: u32, stats: u32, scale: f32, pad: f32 }
@group(0) @binding(6) var<uniform> dbu: DB;
@group(0) @binding(7) var<storage, read_write> dbs: array<atomic<u32>>;
@group(0) @binding(8) var<storage, read> dcnt: array<u32>;
var<private> dc: vec4u; // coarse skips, fine steps, bisection halvings, Anti-alias's steps
var<private> dsh: u32; // shadings (lavaAt)
var<private> dpath: u32; // 1 the cubic (Round droplets), 2 Anti-alias's chord, 4 its peak, 8 an edge blended
var<private> daa: bool; // counting inside Anti-alias's second march
var<private> dhit: bool;
fn dSkip() { if (daa) { dc.w += 1u; } else { dc.x += 1u; } }
fn dFine() { if (daa) { dc.w += 1u; } else { dc.y += 1u; } }
fn dBis() { if (daa) { dc.w += 1u; } else { dc.z += 1u; } }
`
const DEBUG_FS = /* wgsl */`
// a heat ramp: black, blue, cyan, yellow, red, white
fn heatRamp(x0: f32) -> vec3f {
  let x = clamp(x0, 0.0, 1.0) * 5.0;
  let c = array<vec3f, 6>(vec3f(0.0), vec3f(0.1, 0.2, 1.0), vec3f(0.0, 0.9, 1.0), vec3f(1.0, 0.95, 0.1), vec3f(1.0, 0.15, 0.05), vec3f(1.0));
  let k = min(u32(x), 4u);
  return mix(c[k], c[k + 1u], x - f32(k));
}
// the splat's most writes into one voxel along the ray, through the field's box
fn splatLoad(uv: vec2f) -> f32 {
  let o = u.cam.xyz;
  let d = normalize(u.fwd.xyz + uv.x * u.fwd.w * u.right.w * u.right.xyz + (u.up.w + uv.y * u.fwd.w) * u.up.xyz);
  let b = boxSpan(o, d);
  if (b.y <= max(b.x, 0.0)) { return 0.0; }
  let dims = vec3i(u.dims.xyz);
  var m = 0u;
  var t = max(b.x, 0.0);
  for (var k = 0; k < 2048; k++) {
    if (t > b.y) { break; }
    let q = vec3i(floor(toGrid(o + d * t)));
    if (all(q >= vec3i(0)) && all(q < dims)) { m = max(m, dcnt[u32(q.x) + u32(dims.x) * (u32(q.y) + u32(dims.y) * u32(q.z))]); }
    t += u.field.w;
  }
  return f32(m);
}
@fragment fn fsDebug(i: VO) -> @location(0) vec4f {
  dc = vec4u(0u); dsh = 0u; dpath = 0u; daa = false; dhit = false;
  let c = trace(i.uv, u.fbox0.w > 0.5);
  let tot = dc.x + dc.y + dc.z + dc.w;
  if (dbu.stats == 1u) {
    atomicAdd(&dbs[0], 1u);
    if (dhit) { atomicAdd(&dbs[1], 1u); }
    atomicAdd(&dbs[2], tot);
    atomicAdd(&dbs[3], dc.x); atomicAdd(&dbs[4], dc.y); atomicAdd(&dbs[5], dc.z); atomicAdd(&dbs[6], dc.w);
    atomicAdd(&dbs[7], dsh);
    for (var b = 0u; b < 4u; b++) { if ((dpath & (1u << b)) != 0u) { atomicAdd(&dbs[8u + b], 1u); } }
    atomicAdd(&dbs[16u + min(tot, 1023u)], 1u);
    atomicAdd(&dbs[1040u + min(dc.x, 255u)], 1u);
    atomicAdd(&dbs[1296u + min(dc.y, 255u)], 1u);
  }
  let m = dbu.mode;
  var o = c.rgb;
  if (m == 1u) { o = clamp(vec3f(f32(dc.y) / 64.0, f32(dc.x) / 32.0, f32(dc.z + dc.w) / 32.0), vec3f(0.0), vec3f(1.0)); }
  else if (m == 2u) { o = heatRamp(f32(tot) / 128.0); }
  else if (m == 3u) {
    let g = 0.3 * dot(c.rgb, vec3f(0.299, 0.587, 0.114));
    let k = select(0.6, 1.0, (dpath & 8u) != 0u);
    o = vec3f(g) + k * vec3f(select(0.0, 1.0, (dpath & 1u) != 0u), select(0.0, 1.0, (dpath & 2u) != 0u), select(0.0, 1.0, (dpath & 4u) != 0u));
  }
  else if (m == 4u) { o = heatRamp(splatLoad(i.uv) / dbu.scale); }
  return vec4f(clamp(o, vec3f(0.0), vec3f(1.0)), 1.0);
}
`
// Show cells: the most lit cells drawn glowing (the uniform's room)
const MAX_LIT = 64
const marchWGSL = debug => /* wgsl */`
struct U {
  cam: vec4f,     // position xyz, w: Round droplets (1 on)
  fwd: vec4f, right: vec4f, up: vec4f,
  field: vec4f,   // origin xyz, voxel
  dims: vec4f,    // voxels xyz, iso
  bg: vec4f,      // background, w: the peek walls' amount
  look: vec4f,    // specular, rim, diffuse, edge width
  mode: vec4f,    // kind (0 tank, 1 cylinder), peek, depth shade, cylinder radius
  cyl: vec4f,     // cylinder height, depth span, smooth, 0
  fbox0: vec4f, fbox1: vec4f, // the field's box, for Peek
  pl: array<vec4f, 6>,
  ext: vec4f,     // x: Skip levels (1 the 4 voxel blocks alone, 2 and 8, 3 and 16), y: no lava (the View Dots)
  lamp: vec4f,    // the cylinder's lamp profile (geometry.js): floor y, ceiling y, end radius, taper height
  hex: vec4f,     // the honeycombs (hex.js), for Peek's Show cells: centre spacing, the inside's apothem, depth, on
  hexO: vec4f,    // the lattice's origin x and z, the lit cells' count
  hexL: vec4f,    // the sim's floor and ceiling lines (geometry.js lines: floor y, its slope in z, ceiling y, its slope)
  lit: array<vec4f, ${MAX_LIT}>, // the lit cells: centre x, z, glow, 1 the floor's (0 the ceiling's)
}
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var fieldT: texture_3d<f32>;
@group(0) @binding(2) var coarseT: texture_3d<f32>;
@group(0) @binding(3) var samp: sampler;
@group(0) @binding(4) var smoothT: texture_3d<f32>;
@group(0) @binding(5) var gateT: texture_3d<f32>;
@group(0) @binding(10) var coarse2T: texture_3d<f32>;
@group(0) @binding(11) var coarse3T: texture_3d<f32>;
${debug ? DEBUG_WGSL : ''}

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
// the field blurred by Smooth (density) and Blend (colour), for the shading; the field itself when both are 0
// (at half resolution: its voxel k is the field's 2k and 2k + 1, centred on the field's 2k + 1)
fn sHalf() -> bool { return f32(textureDimensions(smoothT).x) < u.dims.x; }
fn toS(g: vec3f) -> vec3f { return select(g, g * 0.5, sHalf()); }
fn sampSv(gs: vec3f) -> vec4f { return textureSampleLevel(smoothT, samp, gs / vec3f(textureDimensions(smoothT)), 0.0); }
fn sampS(g: vec3f) -> vec4f { return sampSv(toS(g)); }
fn densS(g: vec3f) -> f32 { return sampS(g).x; }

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
// The cylinder: the side about the y axis, between its floor and its top; tapered (geometry.js, the
// lamp profile), the glass's radius at height y, and how far a point is outside it (a convex
// function along any ray, the profile being a convex solid).
fn lampR(y: f32) -> f32 {
  let T = u.lamp.w;
  if (T <= 0.0) { return u.mode.w; }
  let past = clamp(max(u.lamp.x + T - y, y - (u.lamp.y - T)), 0.0, T);
  return u.mode.w - (u.mode.w - u.lamp.z) / T * past;
}
fn lampOut(o: vec3f, d: vec3f, t: f32) -> f32 { let p = o + d * t; return length(p.xz) - lampR(p.y); }
// the glass's outward normal at p (on the side or a frustum)
fn lampNormal(p: vec3f) -> vec3f {
  let T = u.lamp.w;
  let rad = vec3f(p.x, 0.0, p.z) / max(length(p.xz), 1e-4);
  if (T <= 0.0) { return rad; }
  let k = (u.mode.w - u.lamp.z) / T;
  if (p.y < u.lamp.x + T) { return normalize(rad - vec3f(0.0, k, 0.0)); }
  if (p.y > u.lamp.y - T) { return normalize(rad + vec3f(0.0, k, 0.0)); }
  return rad;
}
fn cylSpan(o: vec3f, d: vec3f) -> Span {
  var s = cylSpan0(o, d);
  if (!s.ok || u.lamp.w <= 0.0) { return s; }
  // tapered: the straight cylinder's span bounds it; the frustums cut in from there. Outside the
  // glass along the ray is convex in t, so: its least by a ternary search, then each crossing by
  // bisection (only the frustums' rays need it, and only Peek sees those)
  let tol = 1e-3 * u.mode.w;
  var a = max(s.t0, 0.0);
  var b = s.t1;
  let inA = lampOut(o, d, a) <= tol;
  let inB = lampOut(o, d, b) <= tol;
  if (inA && inB) { return s; }
  var lo = a;
  var hi = b;
  for (var i = 0; i < 28; i++) {
    let m1 = mix(lo, hi, 0.382);
    let m2 = mix(lo, hi, 0.618);
    if (lampOut(o, d, m1) < lampOut(o, d, m2)) { hi = m2; } else { lo = m1; }
  }
  let tm = 0.5 * (lo + hi);
  if (lampOut(o, d, tm) > tol) { s.ok = false; return s; }
  if (!inA) {
    var x0 = a; var x1 = tm;
    for (var i = 0; i < 24; i++) { let m = 0.5 * (x0 + x1); if (lampOut(o, d, m) > 0.0) { x0 = m; } else { x1 = m; } }
    s.t0 = x1; s.n0 = lampNormal(o + d * x1); s.k0 = 6;
  }
  if (!inB) {
    var x0 = tm; var x1 = b;
    for (var i = 0; i < 24; i++) { let m = 0.5 * (x0 + x1); if (lampOut(o, d, m) > 0.0) { x1 = m; } else { x0 = m; } }
    s.t1 = x0; s.n1 = lampNormal(o + d * x0); s.k1 = 6;
  }
  s.ok = s.t1 > max(s.t0, 0.0);
  return s;
}
// the straight cylinder, between the floor and the ceiling
fn cylSpan0(o: vec3f, d: vec3f) -> Span {
  var s: Span;
  s.ok = false; s.k0 = -1; s.k1 = -1;
  let R = u.mode.w;
  let F = u.lamp.x;
  let H = u.lamp.y;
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
    let ta = (F - o.y) / d.y;
    let tb = (H - o.y) / d.y;
    let lo = min(ta, tb);
    let hi = max(ta, tb);
    if (lo > t0) { t0 = lo; s.n0 = vec3f(0.0, -sign(d.y), 0.0); s.k0 = 7; }
    if (hi < t1) { t1 = hi; s.n1 = vec3f(0.0, sign(d.y), 0.0); s.k1 = 7; }
  } else if (o.y < F || o.y > H) { return s; }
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
    // the rims: the floor's and the ceiling's, and where the frustums meet the straight part
    let T = u.lamp.w;
    a = min(abs(p.y - u.lamp.x), abs(u.lamp.y - p.y));
    if (T > 0.0) { a = min(a, min(abs(p.y - u.lamp.x - T), abs(u.lamp.y - T - p.y))); }
    if (k == 7) { a = select(u.mode.w, u.lamp.z, T > 0.0) - length(p.xz); }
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
// Show cells (Peek): the honeycombs' walls where the ray crosses the floor's line and the cells' bottom
// (the ceiling's line and the cells' top), drawn over everything, fainter behind lava, and a lit cell's
// floor glowing (orange heating, blue chilling) by its glow; inside the side walls only.
const SQ3 = 1.7320508;
fn hexAt(x: f32, z: f32) -> vec2f {
  let r = (z - u.hexO.y) / (u.hex.x * SQ3 * 0.5);
  let q = (x - u.hexO.x) / u.hex.x - r * 0.5;
  let s = -q - r;
  var rq = round(q); var rr = round(r); let rs = round(s);
  let dq = abs(rq - q); let dr = abs(rr - r); let ds = abs(rs - s);
  if (dq > dr && dq > ds) { rq = -rr - rs; } else if (dr > ds) { rr = -rq - rs; }
  return vec2f(u.hexO.x + u.hex.x * (rq + 0.5 * rr), u.hexO.y + u.hex.x * SQ3 * 0.5 * rr);
}
fn insideSides(p: vec3f) -> bool {
  if (u.mode.x > 0.5) { return length(p.xz) <= lampR(p.y); }
  for (var k = 0; k < 6; k++) {
    if (k == 2 || k == 3) { continue; }
    let n = u.pl[k].xyz;
    if (dot(n, n) < 0.5) { continue; }
    if (dot(n, p) > u.pl[k].w) { return false; }
  }
  return true;
}
fn cellsOver(o: vec3f, d: vec3f, col0: vec3f, hitT: f32) -> vec3f {
  var col = col0;
  for (var k = 0; k < 4; k++) {
    let floorRow = k < 2;
    let y0 = select(u.hexL.z, u.hexL.x, floorRow);
    let sl = select(u.hexL.w, u.hexL.y, floorRow);
    let off = select(0.0, select(u.hex.z, -u.hex.z, floorRow), (k & 1) == 1);
    // the plane y = y0 + off + sl z along the ray
    let den = d.y - sl * d.z;
    if (abs(den) < 1e-6) { continue; }
    let t = (y0 + off + sl * o.z - o.y) / den;
    if (t <= 0.0) { continue; }
    let p = o + d * t;
    if (!insideSides(p)) { continue; }
    let c = hexAt(p.x, p.z);
    let e = p.xz - c;
    let r = max(abs(e.x), max(abs(0.5 * e.x + SQ3 * 0.5 * e.y), abs(-0.5 * e.x + SQ3 * 0.5 * e.y)));
    let px = max(pixelAt(t) * u.field.w, 1e-3);
    let wall = clamp((r - u.hex.y) / px + 0.5, 0.0, 1.0);
    let behind = t > hitT;
    let bottom = (k & 1) == 1;
    let a = select(0.55, 0.3, bottom) * select(1.0, 0.45, behind);
    var glow = 0.0;
    for (var j = 0; j < i32(u.hexO.z); j++) {
      let l = u.lit[j];
      if ((l.w > 0.5) == floorRow && abs(l.x - c.x) < 0.1 * u.hex.x && abs(l.y - c.y) < 0.1 * u.hex.x) { glow = max(glow, l.z); }
    }
    let gc = select(vec3f(0.3, 0.7, 1.0), vec3f(1.0, 0.45, 0.08), floorRow);
    if (glow > 0.0) {
      col = mix(col, gc, (1.0 - wall) * select(0.25, 0.6, bottom) * glow * select(1.0, 0.6, behind));
      col = mix(col, gc, wall * glow * 0.8);
    }
    col = mix(col, contrast(), wall * a * (1.0 - glow));
  }
  return col;
}
fn contrast() -> vec3f {
  let lum = dot(u.bg.rgb, vec3f(0.2126, 0.7152, 0.0722));
  return select(vec3f(0.0), vec3f(0.62), lum < 0.5);
}

// Round droplets. Robert, of a sliced spray up close: "do the small ones have to be so blocky?" A
// droplet of one to a few particles is one to three voxels across, and the trilinear field the march cut
// bends at every voxel face, so its surface was a few flat patches meeting at creases: a diamond, a
// sliver, a polygon. Measured on a CPU copy of the splat and the tent (silhouettes along two views,
// three pieces each, the contour's sharpest turn between 2 degree steps, a circle's being 2): trilinear
// lone 80 degrees, pair 47, four 38, nine 46; the radius off its mean by 39%, 31%, 18%, 23%; and a lone
// particle 0.39 voxels across its middle (the beads' half spacing is 0.75), hidden in 2 of 6 views
// (peak 0.495 against the iso). Where a droplet is, the march cuts the Catmull-Rom cubic through the
// same voxels instead: it passes through the voxels, so the sizes stay the field's and a lone bead
// crosses near its half spacing (0.68 to 0.71), and it is smooth across the faces. All 64 voxels (27
// trilinear taps, as the upscale's 2D one): sharpest turn 3.6, 4.6, 4.8, 6.0 degrees, radius off 11%, 9%,
// 9%, 11%, none hidden. The centre and the six face taps only, renormalised (here): 11, 5.2, 5.1, 5.9
// degrees, 10%, 9%, 9%, 11%, none hidden, alike on screen at 4x, and the march over a sliced spray
// +0.20 ms in a batch of 30 at the front view (1.07 ms off) and +0.6 close up in Peek (1.14 off),
// against +0.31 and +1.0 for 27 (with 19 taps, the corners left out, as good as 27). Tried first, the
// cubic B-spline (smooth, 8 taps, as the normals'): it is not interpolating, it blurs, and a lone bead's
// peak fell to 0.44, hidden in every view, pairs to nines 15% smaller. Where: samples within ROUND_BAND
// under the iso, where the gate (GATE_WGSL, the coarse max around) is under ROUND_LO, fading out by
// ROUND_HI. Measured on the lamp: pieces of a few to about twenty particles peak 0.5 to 0.93; a big
// blob's field reaches 1.05 within two voxels of 99% of its surface, and the gate looks wider; drawn with
// it on and off, not a pixel changed farther than 30 px from a piece under 100 particles.
const ROUND_BAND = 0.15;
const ROUND_LO = 0.95;
const ROUND_HI = 1.05;
fn catmullRom(g: vec3f) -> f32 {
  let t1 = floor(g - 0.5) + 0.5;
  let f = g - t1;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  // each axis's three taps: the outer two and the middle pair as one trilinear tap
  let w = array<vec3f, 3>(w0, w12, w3);
  let q = array<vec3f, 3>(t1 - 1.0, t1 + w2 / w12, t1 + 2.0);
  var ws = w12.x * w12.y * w12.z;
  var s = ws * dens(q[1]);
  for (var j = 0; j < 3; j += 2) {
    let wx = w[j].x * w12.y * w12.z;
    let wy = w12.x * w[j].y * w12.z;
    let wz = w12.x * w12.y * w[j].z;
    s += wx * dens(vec3f(q[j].x, q[1].y, q[1].z)) + wy * dens(vec3f(q[1].x, q[j].y, q[1].z)) + wz * dens(vec3f(q[1].x, q[1].y, q[j].z));
    ws += wx + wy + wz;
  }
  return s / ws;
}
// how much of a droplet there is at g: 1 a droplet, 0 near a big blob (or Round droplets off)
fn droplet(g: vec3f) -> f32 {
  if (u.cam.w < 0.5) { return 0.0; }
  let m = textureSampleLevel(gateT, samp, g / (4.0 * vec3f(textureDimensions(gateT))), 0.0).x;
  return 1.0 - smoothstep(ROUND_LO, ROUND_HI, m);
}
// the density the surface is cut from: the trilinear field, the cubic where a droplet is, k of it
// (droplet's, read once for a sample and kept for its hit's refinements and Anti-alias's)
fn cutK(g: vec3f, k: f32) -> f32 {
  let v = dens(g);
  if (k <= 0.0 || v < u.dims.w - ROUND_BAND) { return v; }
  return mix(v, catmullRom(g), k);
}
// k for a sample of density v at g: 0 unless it is near the iso (an if, not a select: a select read
// the gate, and the march the cubic, for every sample, the march half again as dear)
fn dropAt(g: vec3f, v: f32) -> f32 {
  if (v < u.dims.w - ROUND_BAND) { return 0.0; }
  return droplet(g);
}
// a block is skipped under the iso, or where a droplet may be, under it less 0.1: the cubic overshoots
// its voxels by a little (a lone bead's 0.495 to 0.57). Only there, so a big blob's rays are as before.
// The margin holds for the smallest piece: a lone bead's highest voxel is 0.466 at its worst (the
// particle at a voxel's corner; 0.62 at a centre, Blob size 1.7, Detail medium, Droplets 1), over the
// 0.4 a block needs to be skipped, here and by Skip levels' 8 and 16 voxel blocks. Under the iso
// itself (1.3% of a lone bead's places), it is drawn by the cubic only, so near big lava, where the
// gate shuts the cubic off, such a bead is not drawn until it moves (2 of 84 lone bead sightings after
// slices, 2026-11-19).
fn skip(cv: vec3i, iso: f32, drops: bool) -> bool {
  let m = textureLoad(coarseT, cv, 0).x;
  if (m >= iso) { return false; }
  if (!drops || m < iso - 0.1) { return true; }
  return textureLoad(gateT, cv, 0).x >= ROUND_HI;
}
// pk: the highest local peak of the density the ray passed before its hit (or along all of it on a
// miss), at world t pt: how near it came to lava it did not hit, for Anti-alias (fs); -1 none. k, pkK:
// Round droplets' share at the hit and at the peak.
struct Hit { ok: bool, t: f32, inside: bool, wall: bool, pk: f32, pt: f32, k: f32, pkK: f32 }
fn march(o: vec3f, d: vec3f, t0: f32, t1: f32) -> Hit {
  let s = u.field.w;
  let iso = u.dims.w;
  let og = toGrid(o + d * t0);
  let tEnd = (t1 - t0) / s;
  let block = 4.0;
  let cdim = vec3i(textureDimensions(coarseT));
  let inv = 1.0 / select(d, vec3f(1e-6), abs(d) < vec3f(1e-6));
  var h: Hit;
  h.ok = false; h.wall = false; h.inside = false; h.pk = -1.0; h.pt = t0; h.k = 0.0; h.pkK = 0.0;
  { let v = dens(og); h.k = dropAt(og, v); if (cutK(og, h.k) >= iso) { h.ok = true; h.t = t0; h.wall = true; return h; } }
  let drops = u.cam.w > 0.5;
  var t = 0.0;
  var tPrev = 0.0;
  // the last two samples (-1: none since the start or a skip) and the last one's t
  var d0 = -1.0;
  var d1 = -1.0;
  var t1s = 0.0;
  var k1 = 0.0;
  for (var k = 0; k < 900; k++) {
    if (t > tEnd) { break; }
    let g = og + d * t;
    let cv = vec3i(floor(g / block));
    // the biggest empty block here: 16 or 8 voxels (Skip levels) under the iso, or under it less 0.1
    // where a droplet may be (every 4 voxel block in it would be skipped), else the 4 voxel block by skip
    var bs = 0.0;
    var bmin = vec3f(0.0);
    if (all(cv >= vec3i(0)) && all(cv < cdim)) {
      if (u.ext.x > 1.5) {
        let lim = select(iso, iso - 0.1, drops);
        let c3 = cv / 4;
        if (u.ext.x > 2.5 && textureLoad(coarse3T, c3, 0).x < lim) { bs = 16.0; bmin = vec3f(c3) * 16.0; }
        else { let c2 = cv / 2; if (textureLoad(coarse2T, c2, 0).x < lim) { bs = 8.0; bmin = vec3f(c2) * 8.0; } }
      }
      if (bs == 0.0 && skip(cv, iso, drops)) { bs = block; bmin = vec3f(cv) * block; }
    }
    if (bs > 0.0) {
      // the far face by inv's sign, not d's: a ray with d.y exactly 0 (the middle row of a view an odd
      // number of pixels high, 1255 on Robert's screen) has inv.y = +1e6 and the low face behind it, so
      // every skip was 0.02 voxels and the ray gave up before the lava: a dark line across the middle
      let tx = (select(bmin, bmin + bs, inv > vec3f(0.0)) - g) * inv;
      if (d1 >= d0 && d1 > h.pk) { h.pk = d1; h.pt = t0 + t1s * s; h.pkK = k1; }
      d0 = -1.0; d1 = -1.0;
      ${debug ? 'dSkip();' : ''}
      tPrev = t;
      t += max(min(tx.x, min(tx.y, tx.z)), 0.0) + 0.02;
      continue;
    }
    let v = dens(g);
    var kd = 0.0;
    var dv = v;
    if (drops) { kd = dropAt(g, v); }
    if (kd > 0.0) { dv = mix(v, catmullRom(g), kd); }
    ${debug ? 'dFine(); if (kd > 0.0) { dpath |= 1u; }' : ''}
    if (dv < d1 && d1 >= d0 && d1 > h.pk) { h.pk = d1; h.pt = t0 + t1s * s; h.pkK = k1; }
    d0 = d1; d1 = dv; t1s = t; k1 = kd;
    if (dv >= iso) {
      var a = tPrev;
      var b = t;
      // in a droplet four halvings, each a cubic (a thirty second of a voxel, under a pixel up close)
      for (var j = 0; j < select(7, 4, kd > 0.0); j++) {
        let m = 0.5 * (a + b);
        ${debug ? 'dBis();' : ''}
        if (cutK(og + d * m, kd) >= iso) { b = m; } else { a = m; }
      }
      h.ok = true;
      h.t = t0 + b * s;
      h.k = kd;
      return h;
    }
    tPrev = t;
    // half a voxel, in a droplet too: a quarter there changed 140 pixels of a sliced spray, none by more
    // than 32 levels (Anti-alias's climb finds a chord the steps miss), and cost 0.3 ms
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
// the same voxels is smooth across the faces and took them out (0.07, high pass 2.4 to 0.6). Normals
// central (the select was called Smooth then; ?smooth=0 still) is the central differences, as before; the march, and so the silhouettes, are the same.
fn central(g: vec3f) -> vec3f {
  let e = 1.5;
  return vec3f(
    densS(g + vec3f(e, 0.0, 0.0)) - densS(g - vec3f(e, 0.0, 0.0)),
    densS(g + vec3f(0.0, e, 0.0)) - densS(g - vec3f(0.0, e, 0.0)),
    densS(g + vec3f(0.0, 0.0, e)) - densS(g - vec3f(0.0, 0.0, e)));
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
fn cubicGrad(g0: vec3f) -> vec3f {
  let g = toS(g0);
  let wx = bsW(g.x); let wy = bsW(g.y); let wz = bsW(g.z);
  let dx = bsD(g.x); let dy = bsD(g.y); let dz = bsD(g.z);
  var r = vec3f(0.0);
  for (var c = 0; c < 2; c++) {
    for (var b = 0; b < 2; b++) {
      for (var a = 0; a < 2; a++) {
        r.x += dx[a] * wy[b] * wz[c] * sampSv(vec3f(dx[2 + a], wy[2 + b], wz[2 + c])).x;
        r.y += wx[a] * dy[b] * wz[c] * sampSv(vec3f(wx[2 + a], dy[2 + b], wz[2 + c])).x;
        r.z += wx[a] * wy[b] * dz[c] * sampSv(vec3f(wx[2 + a], wy[2 + b], dz[2 + c])).x;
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
  let f = sampS(g - n * 0.75);
  let base = toLinear(clamp(f.yzw / max(f.x, 1e-4), vec3f(0.0), vec3f(1.0)));
  let L = normalize(-u.fwd.xyz * 0.75 + u.up.xyz * 0.55 - u.right.xyz * 0.35);
  let diff = clamp((dot(n, L) + 0.35) / 1.35, 0.0, 1.0);
  let light = mix(1.0 - u.look.z, 1.0, diff) / mix(1.0 - u.look.z, 1.0, 0.93);
  var c = base * light;
  let ao = clamp(1.0 - 0.35 * max(densS(g + n * 2.5) - 0.15, 0.0), 0.7, 1.0);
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
// The lava at world point p, seen along d at ray distance t (gloss and depth shade by t); wall: shaded
// flat on the front glass.
fn lavaAt(p: vec3f, d: vec3f, t: f32, s: Span, wall: bool, front: bool) -> vec3f {
  ${debug ? 'dsh += 1u;' : ''}
  let gloss = select(1.0, clamp((t - s.t0) / (4.0 * u.field.w) - 0.25, 0.0, 1.0), front);
  let col = shadeLava(p, d, select(vec3f(0.0), s.n0, wall && front), gloss);
  // depth shade: toward the background with depth into the container
  let into = clamp((t - max(s.t0, 0.0)) / u.cyl.y, 0.0, 1.0);
  return mix(col, u.bg.rgb, u.mode.z * into);
}
// Anti-alias's edges. The march's cut is a pixel in or out, so a silhouette was stairs (Robert: "we need
// some anti-aliasing somehow the choppy edge looks real bad"). How much of the pixel the lava covers,
// from the field along the one ray: a ray that missed passed a peak of density pk under the iso, a
// distance (iso - pk) / |grad| from the surface (the gradient across the ray, so at the front glass it
// is the distance in the glass to the edge of the lava pressed on it); a ray that hit went through a
// chord whose deepest point is (max - iso) / |grad| inside. Against the pixel's width at that depth, a
// box filter: covered 0.5 + inside / width, or 0.5 - outside / width, so an edge is neither fattened nor
// thinned, and only the pixels within half a pixel of a silhouette change. The same peak catches a near
// blob's edge over a far one (the far one's hit drawn under it) and the edge of lava pressed on the glass.
// Measured at Resolution 1 (2494x1221, Acid, the pool's top edge against white; the edge's place in each
// column from its coverage, against its 21 px running mean, two loads): off 0.28 to 0.29 px RMS (stairs),
// edges 0.13, eight rays at the edge pixels 0.13, FXAA on the image 0.18 to 0.20 (and softer inside);
// about 5,200 of 3.0M pixels changed, a droplet's area within a pixel of eight rays'. The march's cost the
// same within the noise of a GPU shared with another program (the least of four rounds of twelve draws:
// off 6.8 ms, edges 7.1, eight rays 7.7; at 0.5 off 3.5, edges 3.5, eight rays 5.1). At Resolution 0.5
// with Upscale smooth edges: off 0.22 to 0.23, edges 0.13 (with cubic 0.14), so the upscale stays.
// Eight rays was the candidate for the best look, and it is no better than the coverage here (it only
// redraws the pixels the coverage found, and averages hard cuts); kept as a choice.
// G_MAX: the field's steepest |grad| near the iso, density per voxel, a bound for skipping the work where the
// pixel is surely all lava or all not: measured at Detail medium 1.06 at Blob size 1 (0.78 at 1.7, 0.44 at
// 3), and a voxel at Detail coarse is 1.5 times as wide, so its gradient per voxel is that much steeper.
const G_MAX = 1.6;
fn gradM(g: vec3f, kc: f32) -> vec3f {
  let e = 0.5;
  ${debug ? 'dc.w += 6u;' : ''}
  return vec3f(cutK(g + vec3f(e, 0.0, 0.0), kc) - cutK(g - vec3f(e, 0.0, 0.0), kc),
    cutK(g + vec3f(0.0, e, 0.0), kc) - cutK(g - vec3f(0.0, e, 0.0), kc),
    cutK(g + vec3f(0.0, 0.0, e), kc) - cutK(g - vec3f(0.0, 0.0, e), kc)) / (2.0 * e);
}
// a pixel's width, in voxels, at ray distance t
fn pixelAt(t: f32) -> f32 { return u.cyl.w * max(t, 1e-3) / u.field.w; }
// the density's highest point along the ray near t, between lo and hi: a few halvings of a hill climb
fn climb(o: vec3f, d: vec3f, t: f32, v: f32, lo: f32, hi: f32, kc: f32) -> vec2f {
  var tm = t;
  var m = v;
  var st = 0.25 * u.field.w;
  for (var k = 0; k < 3; k++) {
    ${debug ? 'dc.w += 2u;' : ''}
    let ta = max(tm - st, lo);
    let tb = min(tm + st, hi);
    let a = cutK(toGrid(o + d * ta), kc);
    let b = cutK(toGrid(o + d * tb), kc);
    if (a > m) { m = a; tm = ta; }
    if (b > m) { m = b; tm = tb; }
    st *= 0.5;
  }
  return vec2f(tm, m);
}
fn toLin(c: vec3f) -> vec3f { return pow(max(c, vec3f(0.0)), vec3f(2.2)); }
fn mixLin(a: vec3f, b: vec3f, k: f32) -> vec3f { return pow(max(mix(toLin(a), toLin(b), k), vec3f(0.0)), vec3f(1.0 / 2.2)); }
// One ray: its colour, and in w whether Anti-alias found it near an edge (for the supersampled mode).
fn trace(uv: vec2f, aa: bool) -> vec4f {
  let o = u.cam.xyz;
  let d = normalize(u.fwd.xyz + uv.x * u.fwd.w * u.right.w * u.right.xyz + (u.up.w + uv.y * u.fwd.w) * u.up.xyz); // up.w: the off axis view's shift (geometry.js Eye height)
  let bg = u.bg.rgb;
  var col = bg;
  let s = container(o, d);
  let peek = u.mode.y > 0.5;
  var t0 = 0.0;
  var t1 = 0.0;
  if (peek) {
    let b = boxSpan(o, d);
    if (b.y <= max(b.x, 0.0)) { return vec4f(col, 0.0); }
    t0 = max(b.x, 0.0); t1 = b.y;
    if (s.ok) { col = mix(bg, contrast(), clamp(0.1 + 0.8 * edgeAt(o + d * s.t1, s.k1), 0.0, 1.0) * u.bg.w); }
  } else {
    if (!s.ok) { return vec4f(col, 0.0); }
    t0 = max(s.t0, 0.0); t1 = s.t1;
  }
  let back = col;
  var h: Hit;
  if (u.ext.y < 0.5) { h = march(o, d, t0, t1); }
  let front = !peek && s.t0 > 0.0;
  let iso = u.dims.w;
  let vs = u.field.w;
  var edge = 0.0;
  ${debug ? 'dhit = h.ok;' : ''}
  if (h.ok) {
    col = lavaAt(o + d * h.t, d, h.t, s, h.wall, front);
    if (aa) {
      ${debug ? 'dpath |= 2u;' : ''}
      // the chord from the hit: deep enough to cover the pixel for sure (by G_MAX), or out again
      let w = pixelAt(h.t);
      let deep = 0.5 * w * G_MAX;
      var m = cutK(toGrid(o + d * h.t), h.k);
      var tm = h.t;
      var tt = h.t;
      var tOut = -1.0;
      for (var k = 0; k < 12; k++) {
        tt += 0.5 * vs;
        ${debug ? 'dc.w += 1u;' : ''}
        if (tt > t1 || m - iso > deep) { break; }
        let dv = cutK(toGrid(o + d * tt), h.k);
        if (dv > m) { m = dv; tm = tt; }
        if (dv < iso) { tOut = tt; break; }
      }
      if (tOut > 0.0 && m - iso <= deep) {
        let c = climb(o, d, tm, m, h.t, tOut, h.k);
        var gr = gradM(toGrid(o + d * c.x), h.k);
        gr -= dot(gr, d) * d;
        let cov = clamp(0.5 + (c.y - iso) / max(length(gr), 1e-4) / w, 0.0, 1.0);
        if (cov < 1.0) {
          edge = 1.0;
          var behind = back;
          ${debug ? 'dpath |= 8u; daa = true;' : ''}
          let h2 = march(o, d, tOut, t1);
          ${debug ? 'daa = false;' : ''}
          if (h2.ok) { behind = lavaAt(o + d * h2.t, d, h2.t, s, false, front); }
          col = mixLin(behind, col, cov);
        }
      }
    }
  }
  if (aa && h.pk > 0.0) {
    // a peak passed before the hit (or on a miss): lava within half a pixel, drawn over by its share
    let w = pixelAt(h.pt);
    if (iso - h.pk < w * G_MAX) {
      ${debug ? 'dpath |= 4u;' : ''}
      let c = climb(o, d, h.pt, h.pk, t0, select(t1, h.t, h.ok), h.pkK);
      var gr = gradM(toGrid(o + d * c.x), h.pkK);
      gr -= dot(gr, d) * d;
      let gl = max(length(gr), 1e-4);
      let out = (iso - c.y) / gl;
      let cov = clamp(0.5 - out / w, 0.0, 1.0);
      if (cov > 0.0) {
        ${debug ? 'dpath |= 8u;' : ''}
        edge = 1.0;
        // shaded on the surface across from the peak; at the glass (a peak at the ray's start), flat on it
        let wall = front && c.x <= t0 + 0.01 * vs;
        let p = o + d * c.x + gr / gl * max(out, 0.0) * vs;
        col = mixLin(col, lavaAt(p, d, c.x, s, wall, front), cov);
      }
    }
  }
  if (peek && s.ok && s.t0 > 0.0) { col = mix(col, contrast(), 0.6 * edgeAt(o + d * s.t0, s.k0) * u.bg.w); }
  if (peek && u.hex.w > 0.5) { col = cellsOver(o, d, col, select(1e9, h.t, h.ok)); }
  return vec4f(col, edge);
}
// Supersampled edges: the pixels Anti-alias found on an edge marched again at eight places in the pixel
// (the 8x MSAA pattern), each a hard cut, averaged in linear light.
const SS = array<vec2f, 8>(vec2f(1.0, -3.0), vec2f(-1.0, 3.0), vec2f(5.0, 1.0), vec2f(-3.0, -5.0),
  vec2f(-5.0, 5.0), vec2f(-7.0, -1.0), vec2f(3.0, 7.0), vec2f(7.0, -7.0));
@fragment fn fs(i: VO) -> @location(0) vec4f {
  let mode = u.fbox0.w;
  let c = trace(i.uv, mode > 0.5);
  if (mode < 1.5 || c.w < 0.5) { return vec4f(c.rgb, 1.0); }
  // one pixel in uv is 2 / the target's height (and width, the same over aspect)
  let px = vec2f(2.0 / (u.fbox1.w * u.right.w), 2.0 / u.fbox1.w);
  var acc = vec3f(0.0);
  for (var k = 0; k < 8; k++) { acc += toLin(trace(i.uv + SS[k] / 16.0 * px, false).rgb); }
  return vec4f(pow(acc / 8.0, vec3f(1.0 / 2.2)), 1.0);
}
${debug ? DEBUG_FS : ''}
`

const WG = 64
const kernelVolume = h => 4 * Math.PI * h ** 3 * 16 / 315
// Resolution: the march, and the shading with it, at a scale of the canvas into a texture of its own,
// then drawn up to the screen (UPSCALE_WGSL). Robert: "how could we further optimize this so it's
// runnable on most devices?" The march was about 21 of 27 ms of the draw at 2494x1255 and its cost
// follows the pixels, so a scale of 0.7 is about half of it and 0.5 a quarter. The upscale: bilinear,
// Catmull-Rom (the cubic through the 4 by 4 texels around, as 9 bilinear taps), or smooth edges
// (FXAA, below). Bilinear and the cubic were tried first: the inside of the lava held up at 0.5 (it is
// smooth already, and the cubic kept the highlights crisp), but the silhouettes came out in stairs two
// screen pixels wide, since the march's edge is a pixel in or out; FXAA on the small image took the
// stairs out (268-tank3d-resolution-0.5 against -0.5-bilinear) and is the default. 1 draws straight
// to the screen as before, no extra pass, unless Anti-alias is FXAA (then this pass at scale 1).
const UPSCALE_WGSL = /* wgsl */`
struct UP { dst: vec2f, mode: f32, pad: f32 }
@group(0) @binding(0) var<uniform> P: UP;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0.0, 1.0);
}
fn tap(uv: vec2f) -> vec3f { return textureSampleLevel(src, samp, uv, 0.0).rgb; }
fn catmullRom(uv: vec2f) -> vec3f {
  let size = vec2f(textureDimensions(src));
  let sp = uv * size;
  let t1 = floor(sp - 0.5) + 0.5;
  let f = sp - t1;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  let a = (t1 - 1.0) / size;
  let b = (t1 + w2 / w12) / size;
  let c = (t1 + 2.0) / size;
  var r = tap(vec2f(a.x, a.y)) * w0.x * w0.y + tap(vec2f(b.x, a.y)) * w12.x * w0.y + tap(vec2f(c.x, a.y)) * w3.x * w0.y;
  r += tap(vec2f(a.x, b.y)) * w0.x * w12.y + tap(vec2f(b.x, b.y)) * w12.x * w12.y + tap(vec2f(c.x, b.y)) * w3.x * w12.y;
  r += tap(vec2f(a.x, c.y)) * w0.x * w3.y + tap(vec2f(b.x, c.y)) * w12.x * w3.y + tap(vec2f(c.x, c.y)) * w3.x * w3.y;
  return max(r, vec3f(0.0));
}
// Edges: the march's silhouettes are hard, a pixel in or out, so drawn up they are stairs as wide
// as the scale (two screen pixels at 0.5). FXAA's simple form (Lottes's, the "FXAA 2" of NVIDIA's
// samples) on the small image as it is scaled up: blurred along the edge, not across it, and only
// where the luma says there is an edge.
fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }
fn fxaa(uv: vec2f) -> vec3f {
  let px = 1.0 / vec2f(textureDimensions(src));
  let nw = luma(tap(uv + vec2f(-0.5, -0.5) * px));
  let ne = luma(tap(uv + vec2f(0.5, -0.5) * px));
  let sw = luma(tap(uv + vec2f(-0.5, 0.5) * px));
  let se = luma(tap(uv + vec2f(0.5, 0.5) * px));
  let m = luma(tap(uv));
  let lo = min(m, min(min(nw, ne), min(sw, se)));
  let hi = max(m, max(max(nw, ne), max(sw, se)));
  var dir = vec2f(-((nw + ne) - (sw + se)), (nw + sw) - (ne + se));
  let reduce = max((nw + ne + sw + se) * 0.25 * (1.0 / 8.0), 1.0 / 128.0);
  let k = 1.0 / (min(abs(dir.x), abs(dir.y)) + reduce);
  dir = clamp(dir * k, vec2f(-8.0), vec2f(8.0)) * px;
  let a = 0.5 * (tap(uv + dir * (1.0 / 3.0 - 0.5)) + tap(uv + dir * (2.0 / 3.0 - 0.5)));
  let b = a * 0.5 + 0.25 * (tap(uv - dir * 0.5) + tap(uv + dir * 0.5));
  let lb = luma(b);
  return select(b, a, lb < lo || lb > hi);
}
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let uv = p.xy / P.dst;
  if (P.mode > 1.5) { return vec4f(fxaa(uv), 1.0); }
  if (P.mode > 0.5) { return vec4f(catmullRom(uv), 1.0); }
  return vec4f(tap(uv), 1.0);
}
`

export function createRenderer (device, format) {
  const mod = (code, label) => { const m = device.createShaderModule({ code, label }); m.getCompilationInfo().then(info => { for (const x of info.messages) if (x.type === 'error') console.error(`render ${label} ${x.lineNum}:${x.linePos} ${x.message}`) }); return m }
  const splatPipe = device.createComputePipeline({ layout: 'auto', compute: { module: mod(splatWGSL(false), 'splat'), entryPoint: 'splat' } })
  const resolvePipe = device.createComputePipeline({ layout: 'auto', compute: { module: mod(resolveWGSL(false), 'resolve'), entryPoint: 'resolve' } })
  const halfPipe = device.createComputePipeline({ layout: 'auto', compute: { module: mod(halfWGSL(false), 'half'), entryPoint: 'half' } })
  // Sparse field's (BRICKS_WGSL); Lean splat's shares the sparse splat's bind groups, so their layout is
  // made by hand (a default layout's bind group layout cannot be shared with another pipeline)
  const C = GPUShaderStage.COMPUTE
  const bgl = entries => device.createPipelineLayout({ bindGroupLayouts: [device.createBindGroupLayout({ entries: entries.map(([binding, kind]) => ({ binding, visibility: C, ...kind })) })] })
  const U = { buffer: { type: 'uniform' } }; const RO = { buffer: { type: 'read-only-storage' } }; const RW = { buffer: { type: 'storage' } }
  const splatPL = bgl([[0, U], [1, RO], [2, RW], [3, U], [4, RO], [8, RW]])
  const sp = {
    splat: device.createComputePipeline({ layout: splatPL, compute: { module: mod(splatWGSL(false, true), 'splat sparse'), entryPoint: 'splat' } }),
    resolve: device.createComputePipeline({ layout: 'auto', compute: { module: mod(resolveWGSL(true), 'resolve sparse'), entryPoint: 'resolve' } }),
    clear: device.createComputePipeline({ layout: 'auto', compute: { module: mod(CLEAR_WGSL, 'clear bricks'), entryPoint: 'clearBricks' } }),
    half: device.createComputePipeline({ layout: 'auto', compute: { module: mod(halfWGSL(true), 'half sparse'), entryPoint: 'half' } }),
    coarse: device.createComputePipeline({ layout: 'auto', compute: { module: mod(coarseWGSL(true), 'coarse sparse'), entryPoint: 'coarsen' } }),
    force: [0, 1].map(k => { const b = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, new Uint32Array([k, 0, 0, 0])); return b })
  }
  const blurPipe = device.createComputePipeline({ layout: 'auto', compute: { module: mod(BLUR_WGSL, 'blur'), entryPoint: 'blur' } })
  const coarsePipe = device.createComputePipeline({ layout: 'auto', compute: { module: mod(coarseWGSL(false), 'coarse'), entryPoint: 'coarsen' } })
  const upPipeC = device.createComputePipeline({ layout: 'auto', compute: { module: mod(COARSE_UP_WGSL, 'skip levels'), entryPoint: 'up' } })
  const gatePipe = device.createComputePipeline({ layout: 'auto', compute: { module: mod(GATE_WGSL, 'gate'), entryPoint: 'dilate' } })
  const marchModule = mod(marchWGSL(false), 'march')
  const marchPipe = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: marchModule, entryPoint: 'vs' },
    fragment: { module: marchModule, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list' }
  })
  const upModule = mod(UPSCALE_WGSL, 'upscale')
  const upPipe = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: upModule, entryPoint: 'vs' },
    fragment: { module: upModule, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list' }
  })
  const upBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  let low = null // the scaled march's texture { tex, w, h, bg }
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge', addressModeW: 'clamp-to-edge' })
  const rpBuf = device.createBuffer({ size: 160, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const prevBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const blurBufs = [0, 1, 2].map(() => device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }))
  const viewBuf = device.createBuffer({ size: (23 + MAX_LIT) * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  let state = null
  // Debug view: its pipelines, made the first time a view is chosen (render.js DEBUG_WGSL); the
  // per field buffers in state.debug, made with them
  const DEBUG_STATS = 1552 // u32s: 16 sums, then histograms of the steps a pixel (1024), skips (256), fine steps (256)
  let debugPipes = null
  sp.splatLean = device.createComputePipeline({ layout: splatPL, compute: { module: mod(splatWGSL(false, true, true), 'splat lean'), entryPoint: 'splat' } })
  function debugPipesOf () {
    if (debugPipes) return debugPipes
    const m = mod(marchWGSL(true), 'march debug')
    debugPipes = {
      splat: device.createComputePipeline({ layout: 'auto', compute: { module: mod(splatWGSL(true), 'splat debug'), entryPoint: 'splat' } }),
      march: device.createRenderPipeline({ layout: 'auto', vertex: { module: m, entryPoint: 'vs' }, fragment: { module: m, entryPoint: 'fsDebug', targets: [{ format }] }, primitive: { topology: 'triangle-list' } }),
      dsp: device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
      dbu: device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
      stats: device.createBuffer({ size: DEBUG_STATS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST })
    }
    return debugPipes
  }
  function debugOf () {
    const s = state
    if (s.debug) return s.debug
    const P = debugPipesOf()
    const V = s.rx * s.ry * s.rz
    const cnt = device.createBuffer({ size: 4 * V, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST })
    s.owned.push(cnt)
    const splatBG = s.sparse.map(sb => device.createBindGroup({ layout: P.splat.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: rpBuf } }, { binding: 1, resource: { buffer: s.sim.posBuf } }, { binding: 2, resource: { buffer: s.racc } }, { binding: 3, resource: { buffer: prevBuf } }, { binding: 4, resource: { buffer: s.sim.densBuf } }, { binding: 5, resource: { buffer: cnt } }, { binding: 6, resource: { buffer: s.sim.buffers.GF } }, { binding: 7, resource: { buffer: P.dsp } }, { binding: 8, resource: { buffer: sb.bricks } }] }))
    const marchWith = shade => device.createBindGroup({ layout: P.march.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: viewBuf } }, { binding: 1, resource: s.fieldTex.createView() }, { binding: 2, resource: s.coarseTex.createView() }, { binding: 3, resource: sampler }, { binding: 4, resource: shade.createView() }, { binding: 5, resource: s.gateTex.createView() }, { binding: 10, resource: s.coarse2Tex.createView() }, { binding: 11, resource: s.coarse3Tex.createView() }, { binding: 6, resource: { buffer: P.dbu } }, { binding: 7, resource: { buffer: P.stats } }, { binding: 8, resource: { buffer: cnt } }] })
    s.debug = { cnt, V, splatBG, marchBG: marchWith(s.fieldTex), marchSmoothBG: marchWith(s.smoothTex) }
    return s.debug
  }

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
    const fieldTex = device.createTexture({ dimension: '3d', size: [rx, ry, rz], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC })
    // the blur, at half resolution: the field halved into b, x pass into a, y into b, z into the smoothed field
    const hd = [rx, ry, rz].map(d => Math.ceil(d / 2))
    const halfTex = () => device.createTexture({ dimension: '3d', size: hd, format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC })
    const smoothTex = halfTex()
    const blurA = halfTex()
    const blurB = halfTex()
    const cx = Math.ceil(rx / 4); const cy = Math.ceil(ry / 4); const cz = Math.ceil(rz / 4)
    const coarseTex = device.createTexture({ dimension: '3d', size: [cx, cy, cz], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING })
    const gateTex = device.createTexture({ dimension: '3d', size: [cx, cy, cz], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING })
    const splatBG = device.createBindGroup({ layout: splatPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: rpBuf } }, { binding: 1, resource: { buffer: sim.posBuf } }, { binding: 2, resource: { buffer: racc } }, { binding: 3, resource: { buffer: prevBuf } }, { binding: 4, resource: { buffer: sim.densBuf } }] })
    const resolveBG = device.createBindGroup({ layout: resolvePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: rpBuf } }, { binding: 1, resource: { buffer: racc } }, { binding: 2, resource: fieldTex.createView() }] })
    const halfBG = device.createBindGroup({ layout: halfPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: fieldTex.createView() }, { binding: 1, resource: blurB.createView() }] })
    const blurBG = [[blurB, blurA], [blurA, blurB], [blurB, smoothTex]].map(([a, b], k) => device.createBindGroup({ layout: blurPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: blurBufs[k] } }, { binding: 1, resource: a.createView() }, { binding: 2, resource: b.createView() }] }))
    const coarseBG = device.createBindGroup({ layout: coarsePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: fieldTex.createView() }, { binding: 1, resource: coarseTex.createView() }] })
    // Skip levels' pyramid (COARSE_UP_WGSL)
    const c2d = [cx, cy, cz].map(d => Math.ceil(d / 2))
    const c3d = c2d.map(d => Math.ceil(d / 2))
    const coarse2Tex = device.createTexture({ dimension: '3d', size: c2d, format: 'r32float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING })
    const coarse3Tex = device.createTexture({ dimension: '3d', size: c3d, format: 'r32float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING })
    const up2BG = device.createBindGroup({ layout: upPipeC.getBindGroupLayout(0), entries: [{ binding: 0, resource: coarseTex.createView() }, { binding: 1, resource: coarse2Tex.createView() }] })
    const up3BG = device.createBindGroup({ layout: upPipeC.getBindGroupLayout(0), entries: [{ binding: 0, resource: coarse2Tex.createView() }, { binding: 1, resource: coarse3Tex.createView() }] })
    const gateBG = device.createBindGroup({ layout: gatePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: coarseTex.createView() }, { binding: 1, resource: gateTex.createView() }] })
    const bricks = [0, 1].map(() => device.createBuffer({ size: 4 * cx * cy * cz, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }))
    const ent = (b, r) => ({ binding: b, resource: r.createView ? r.createView() : { buffer: r } })
    const sparse = [0, 1].map(par => {
      const C = bricks[par]; const P = bricks[1 - par]
      const masks = f => [ent(8, C), ent(9, P), ent(10, sp.force[f])]
      return {
        bricks: C,
        splatBG: device.createBindGroup({ layout: sp.splat.getBindGroupLayout(0), entries: [ent(0, rpBuf), ent(1, sim.posBuf), ent(2, racc), ent(3, prevBuf), ent(4, sim.densBuf), ent(8, C)] }),
        resolveBG: [0, 1].map(f => device.createBindGroup({ layout: sp.resolve.getBindGroupLayout(0), entries: [ent(0, rpBuf), ent(1, racc), ent(2, fieldTex), ...masks(f)] })),
        clearBG: device.createBindGroup({ layout: sp.clear.getBindGroupLayout(0), entries: [ent(0, rpBuf), ent(1, racc), ent(8, C)] }),
        halfBG: [0, 1].map(f => device.createBindGroup({ layout: sp.half.getBindGroupLayout(0), entries: [ent(0, fieldTex), ent(1, blurB), ...masks(f)] })),
        coarseBG: [0, 1].map(f => device.createBindGroup({ layout: sp.coarse.getBindGroupLayout(0), entries: [ent(0, fieldTex), ent(1, coarseTex), ...masks(f)] }))
      }
    })
    const marchWith = shade => device.createBindGroup({ layout: marchPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: viewBuf } }, { binding: 1, resource: fieldTex.createView() }, { binding: 2, resource: coarseTex.createView() }, { binding: 3, resource: sampler }, { binding: 4, resource: shade.createView() }, { binding: 5, resource: gateTex.createView() }, { binding: 10, resource: coarse2Tex.createView() }, { binding: 11, resource: coarse3Tex.createView() }] })
    const marchBG = marchWith(fieldTex)
    const marchSmoothBG = marchWith(smoothTex)
    state = { sim, spacing, vox, origin, rx, ry, rz, cx, cy, cz, box, racc, splatBG, resolveBG, halfBG, blurBG, hd, coarseBG, gateBG, marchBG, marchSmoothBG, fieldTex, smoothTex, coarseTex, gateTex, coarse2Tex, coarse3Tex, up2BG, up3BG, c2d, c3d, debug: null, sparse, parity: 0, sparseOK: false, blur: [0, 0], owned: [racc, fieldTex, coarseTex, gateTex, coarse2Tex, coarse3Tex, smoothTex, blurA, blurB, ...bricks] }
    device.queue.writeBuffer(prevBuf, 0, new Uint32Array([sim.prevOffset / 16, sim.densOffset / 4, (sim.massOffset || 0) / 4, sim.countOffset / 4]))
  }
  // o: blob, alpha, gravity, theme, iso, beads (a lone particle's bead across, in spacings; 0 none), neck and
  // neckN (Necks and Neck size, NECK above), floor
  // (Drop floor: a lone bead at its worst place in its voxel this share over the iso; 0 the old size),
  // smooth and blend (the blurs' radii, in spacings; 0 none)
  function setLook (o) {
    const s = state
    const h = Math.max(1.2, o.blob * s.spacing / s.vox)
    const norm = (s.vox / s.spacing) ** 3 * kernelVolume(h)
    // the blurs' radii in the half resolution grid's voxels
    const rS = Math.min(MAX_BLUR, (o.smooth || 0) * s.spacing / s.vox / 2)
    const rC = Math.min(MAX_BLUR, Math.max(rS, (o.blend || 0) * s.spacing / s.vox / 2))
    s.blur = [rS, rC]
    // a lone particle's field at the bead's radius, after the tent blur: the weight that lifts it to the iso
    const lone = x => { let t = 0; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) { const q = ((x + a) ** 2 + b * b + c * c) / (h * h); if (q < 1) t += (2 - Math.abs(a)) * (2 - Math.abs(b)) * (2 - Math.abs(c)) * (1 - q) ** 3 } return t / 64 / norm }
    let bead = o.beads > 0 ? Math.max(1, o.iso / lone(0.5 * o.beads * s.spacing / s.vox)) : 1
    // Drop floor (the droplets note above): a lone bead's highest voxel at its worst place in its voxel at least the
    // iso times 1 + floor (the tent blur's field, a particle moved over a quarter of the voxel in eighths)
    if (o.beads > 0 && o.floor > 0) {
      const key = `${h} ${norm}`
      if (s.worstKey !== key) {
        const peak = (ox, oy, oz) => { let best = 0; for (let vx = -1; vx <= 1; vx++) for (let vy = -1; vy <= 1; vy++) for (let vz = -1; vz <= 1; vz++) { let t = 0; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) { const q = ((vx + a - ox) ** 2 + (vy + b - oy) ** 2 + (vz + c - oz) ** 2) / (h * h); if (q < 1) t += (2 - Math.abs(a)) * (2 - Math.abs(b)) * (2 - Math.abs(c)) * (1 - q) ** 3 } best = Math.max(best, t) } return best / 64 / norm }
        let worst = Infinity
        for (let x = 0; x <= 0.5001; x += 0.125) for (let y = 0; y <= x + 1e-4; y += 0.125) for (let z = 0; z <= y + 1e-4; z += 0.125) worst = Math.min(worst, peak(x, y, z))
        s.worst = worst; s.worstKey = key
      }
      bead = Math.max(bead, o.iso * (1 + o.floor) / s.worst)
    }
    s.bead = bead
    for (let k = 0; k < 3; k++) { const b = new ArrayBuffer(16); new Uint32Array(b)[0] = k; new Float32Array(b).set([rS, rC], 1); device.queue.writeBuffer(blurBufs[k], 0, b) }
    const rp = new ArrayBuffer(160)
    new Uint32Array(rp, 0, 4).set([s.rx, s.ry, s.rz, s.sim.n])
    const f = new Float32Array(rp, 16)
    const th = o.theme
    const c = k => [th[k].r / 255, th[k].g / 255, th[k].b / 255, 0]
    f.set([...s.origin, s.vox, h, norm, o.alpha, 1 / (2 * o.gravity), th.heatCoolAt ?? 0.25, th.heatWarmAt ?? 0.5, th.heatHotAt ?? 0.75, bead - 1,
      ...c('heatCold'), ...c('heatCool'), ...c('heatWarm'), ...c('heatHot'), ...c('heatPeak'), o.neck || 0, o.neckN ?? 32, (o.neckN ?? 32) * 0.25, 0])
    device.queue.writeBuffer(rpBuf, 0, rp)
  }
  // prof: profile.js's profiler while it times this frame, else null. o.debug: the Debug view (1 to 5,
  // 0 off; main.js DEBUG_VIEWS), o.flip: FLIP N RELAX on (the band view's bulk flags)
  function buildField (encoder, o, prof = null) {
    const s = state
    setLook(o)
    // Sparse field (o.sparse, BRICKS_WGSL): this frame's bricks are the other buffer, cleared; the
    // accumulation was left clear by the last sparse frame, unless there was none just before (force)
    const sparse = o.sparse !== false
    const force = sparse && !s.sparseOK ? 1 : 0
    let sb = null
    if (sparse) { s.parity = 1 - s.parity; sb = s.sparse[s.parity]; encoder.clearBuffer(sb.bricks) }
    if (!sparse || force) encoder.clearBuffer(s.racc)
    s.sparseOK = sparse
    const splat = computePhase(encoder, prof, 'draw/splat')
    if (o.debug) {
      const d = debugOf()
      encoder.clearBuffer(d.cnt)
      device.queue.writeBuffer(debugPipes.dsp, 0, new Uint32Array([o.debug, 14 * s.sim.nodes, o.flip ? 1 : 0, 0]))
      splat.run(debugPipes.splat, d.splatBG[s.parity], 'splat', Math.ceil(s.sim.n / WG))
    } else if (sparse) splat.run(o.leanSplat === false ? sp.splat : sp.splatLean, sb.splatBG, 'splat', Math.ceil(s.sim.n / WG))
    else splat.run(splatPipe, s.splatBG, 'splat', Math.ceil(s.sim.n / WG))
    splat.end()
    const field = computePhase(encoder, prof, 'draw/field')
    if (sparse) {
      field.run(sp.resolve, sb.resolveBG[force], 'resolve', s.cx, s.cy, s.cz)
      field.run(sp.clear, sb.clearBG, 'clear', s.cx, s.cy, s.cz)
      field.run(sp.coarse, sb.coarseBG[force], 'coarse max', Math.ceil(s.cx / 4), Math.ceil(s.cy / 4), Math.ceil(s.cz / 4))
    } else {
      field.run(resolvePipe, s.resolveBG, 'resolve', Math.ceil(s.rx / 4), Math.ceil(s.ry / 4), Math.ceil(s.rz / 4))
      field.run(coarsePipe, s.coarseBG, 'coarse max', Math.ceil(s.cx / 4), Math.ceil(s.cy / 4), Math.ceil(s.cz / 4))
    }
    field.run(gatePipe, s.gateBG, 'gate', Math.ceil(s.cx / 4), Math.ceil(s.cy / 4), Math.ceil(s.cz / 4))
    field.run(upPipeC, s.up2BG, 'skip levels', ...s.c2d.map(d => Math.ceil(d / 4)))
    field.run(upPipeC, s.up3BG, 'skip levels', ...s.c3d.map(d => Math.ceil(d / 4)))
    if (s.blur[1] > 0) {
      const [hx, hy, hz] = s.hd.map(d => Math.ceil(d / 4))
      if (sparse) field.run(sp.half, sb.halfBG[force], 'halve', hx, hy, hz)
      else field.run(halfPipe, s.halfBG, 'halve', hx, hy, hz)
      for (const bg of s.blurBG) field.run(blurPipe, bg, 'blur', hx, hy, hz)
    }
    field.end()
  }
  // c: { pos, fwd, right, up, tanHalf, aspect }; o: iso, bg {r, g, b}, wall, spec, rim, diffuse,
  // edge, peek, depthShade, upscale (0 bilinear, 1 cubic, 2 smooth edges), aa (Anti-alias) and aaWidth, roundDrops (Round
  // droplets, 1 on); geo: geometry.js; size: the view's
  // { w, h } and the march's scale of it (Resolution)
  function drawView (encoder, view, c, o, geo, prof = null, size = null) {
    const passes = name => prof ? prof.stamp('draw/' + name, true) : {} // render passes (profile.js RENDER_BEGIN)
    const s = state
    // Anti-alias: 1 edges and 2 supersampled edges in the march; 3 FXAA on the march's image, at
    // Resolution 1 too (drawn through the upscale's pass at scale 1)
    const aa = o.aa || 0
    const fxaa = aa === 3
    const scaled = size && (size.scale < 1 || fxaa)
    const tw = scaled ? Math.max(1, Math.round(size.w * size.scale)) : (size ? size.w : 1)
    const th = scaled ? Math.max(1, Math.round(size.h * size.scale)) : (size ? size.h : 1)
    const uf = new Float32Array((23 + MAX_LIT) * 4)
    uf.set([...c.pos, o.roundDrops ?? 1, ...c.fwd, c.tanHalf, ...c.right, c.aspect, ...c.up, c.shift || 0,
      ...s.origin, s.vox, s.rx, s.ry, s.rz, o.iso,
      o.bg.r / 255, o.bg.g / 255, o.bg.b / 255, o.wall,
      o.spec, o.rim, o.diffuse, o.edge,
      geo.kindId, o.peek ? 1 : 0, o.depthShade, geo.radius || 0,
      geo.kind === 'cylinder' ? geo.height : geo.ceilMax - geo.floorMin, geo.depthSpan, o.smooth || 0, 2 * c.tanHalf / th * (o.aaWidth || 1),
      ...s.origin, aa === 1 || aa === 2 ? aa : 0, ...s.origin.map((v, i) => v + [s.rx, s.ry, s.rz][i] * s.vox), th])
    geo.planes.forEach((q, k) => uf.set([...q.n, q.d], 48 + 4 * k))
    uf.set([o.skipLevels ?? 3, o.noLava ? 1 : 0, 0, 0], 72) // y: no lava (main.js View Dots: the background, the glass and the cells alone)
    uf.set(geo.lamp || [0, geo.kind === 'cylinder' ? geo.height : 0, 0, 0], 76)
    const hx = o.honey
    if (hx) {
      const lit = (hx.lit || []).slice(0, MAX_LIT)
      uf.set([hx.f, hx.a, hx.depth, 1, hx.x0, hx.z0, lit.length, 0, ...hx.lines], 80)
      lit.forEach((l, k) => uf.set([l.x, l.z, l.glow, l.row], 92 + 4 * k))
    }
    device.queue.writeBuffer(viewBuf, 0, uf)
    const bg = [o.bg.r / 255, o.bg.g / 255, o.bg.b / 255, 1]
    let target = view
    if (scaled) {
      const w = tw
      const h = th
      if (!low || low.w !== w || low.h !== h) {
        if (low) low.tex.destroy()
        const tex = device.createTexture({ size: [w, h], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING })
        low = { tex, w, h, view: tex.createView() }
        low.bg = device.createBindGroup({ layout: upPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: upBuf } }, { binding: 1, resource: low.view }, { binding: 2, resource: sampler }] })
      }
      target = low.view
      device.queue.writeBuffer(upBuf, 0, new Float32Array([size.w, size.h, fxaa ? 2 : o.upscale || 0, 0]))
    }
    // the Debug view (o.debug, 1 to 5): the march's debug pipeline; the band view (5) shades its colour
    // from the field itself, unblurred, so the classes keep their edges. o.debugStats: this frame's
    // pixels summed into the stats buffer (readDebug)
    let pipe = marchPipe
    let group = s.blur[1] > 0 ? s.marchSmoothBG : s.marchBG
    if (o.debug && s.debug) {
      pipe = debugPipes.march
      group = s.blur[1] > 0 && o.debug !== 5 ? s.debug.marchSmoothBG : s.debug.marchBG
      if (o.debugStats) encoder.clearBuffer(debugPipes.stats)
      const b = new ArrayBuffer(16); new Uint32Array(b).set([o.debug, o.debugStats ? 1 : 0]); new Float32Array(b)[2] = o.debugScale || 48
      device.queue.writeBuffer(debugPipes.dbu, 0, b)
    }
    const rpass = encoder.beginRenderPass({ colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store', clearValue: bg }], ...passes('march') })
    rpass.setPipeline(pipe); rpass.setBindGroup(0, group)
    rpass.draw(3)
    rpass.end()
    if (!scaled) return
    const upass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store', clearValue: bg }], ...passes('upscale') })
    upass.setPipeline(upPipe); upass.setBindGroup(0, low.bg)
    upass.draw(3)
    upass.end()
  }
  // The field's density (x) as floats, for measuring (sizes and peaks against the iso); smoothed: the
  // shading's field.
  async function readField (smoothed = false) {
    const s = state
    const sm = smoothed && s.blur[1] > 0
    const [rx, ry, rz] = sm ? s.hd : [s.rx, s.ry, s.rz]
    const bpr = Math.ceil(rx * 8 / 256) * 256
    const buf = device.createBuffer({ size: bpr * ry * rz, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const enc = device.createCommandEncoder()
    enc.copyTextureToBuffer({ texture: sm ? s.smoothTex : s.fieldTex }, { buffer: buf, bytesPerRow: bpr, rowsPerImage: ry }, [rx, ry, rz])
    device.queue.submit([enc.finish()])
    await buf.mapAsync(GPUMapMode.READ)
    const h = new Uint16Array(buf.getMappedRange())
    const out = new Float32Array(rx * ry * rz)
    const half = v => { const e = (v >> 10) & 31; const m = v & 1023; const sg = v >> 15 ? -1 : 1; return e === 0 ? sg * m * 2 ** -24 : e === 31 ? NaN : sg * (1 + m / 1024) * 2 ** (e - 15) }
    for (let z = 0; z < rz; z++) for (let y = 0; y < ry; y++) for (let x = 0; x < rx; x++) out[x + rx * (y + ry * z)] = half(h[(z * ry + y) * bpr / 2 + x * 4])
    buf.unmap(); buf.destroy()
    return { data: out, rx, ry, rz, origin: s.origin, vox: sm ? 2 * s.vox : s.vox }
  }
  // The Debug view's numbers (after a frame drawn with o.debug and o.debugStats): the march's sums and
  // histograms, and the splat's writes per voxel
  async function readDebug () {
    const s = state
    if (!s.debug) return null
    const d = s.debug
    const a = device.createBuffer({ size: DEBUG_STATS * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const b = device.createBuffer({ size: 4 * d.V, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(debugPipes.stats, 0, a, 0, DEBUG_STATS * 4)
    enc.copyBufferToBuffer(d.cnt, 0, b, 0, 4 * d.V)
    device.queue.submit([enc.finish()])
    await Promise.all([a.mapAsync(GPUMapMode.READ), b.mapAsync(GPUMapMode.READ)])
    const stats = new Uint32Array(a.getMappedRange().slice(0))
    const counts = new Uint32Array(b.getMappedRange().slice(0))
    a.unmap(); b.unmap(); a.destroy(); b.destroy()
    return { stats, counts, rx: s.rx, ry: s.ry, rz: s.rz }
  }
  return { attach, buildField, drawView, readField, readDebug, get field () { return state && { rx: state.rx, ry: state.ry, rz: state.rz, vox: state.vox, bead: state.bead } } }
}
