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
export const MAX_POTS = 160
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
// Across and through the pot (u along its 2D form, v along its thickness): the world's x and z
// turned by the pot's angle about the vertical through its mouth (ca, sa its cosine and sine; the
// grid's and the random layout's are not turned).
export function potUV (b, x, z) {
  const dx = x - b.x; const dz = z - b.z
  const c = b.ca ?? 1; const sn = b.sa ?? 0
  return [dx * c + dz * sn, -dx * sn + dz * c]
}
export function potLocal (b, p, geo, round) {
  const y2 = b.row ? geo.floorAt(p[2]) - p[1] : geo.ceilAt(p[2]) - p[1]
  const x2 = round ? Math.hypot(p[0] - b.x, p[2] - b.z) : potUV(b, p[0], p[2])[0]
  return [x2, y2]
}
// half the box a pot takes in world x and z (its footprint turned)
export function potExtent (b, round) {
  if (round) return [b.reach, b.reach]
  const c = Math.abs(b.ca ?? 1); const sn = Math.abs(b.sa ?? 0)
  return [b.reach * c + b.halfT * sn, b.reach * sn + b.halfT * c]
}
export function inPot (b, p, geo, round) {
  if (!round && Math.abs(potUV(b, p[0], p[2])[1]) > b.halfT) return false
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
  return finish(placed.slice(0, MAX_POTS), geo, forms.shorter, round, { dropped, redraws })
}

// What a pot holds, in particles at the rest spacing: the 2D form's area past its line (in its own
// frame) times its thickness (extrude), or the right half revolved (Round, Pappus: 2 pi x dA).
// Sampled on a 64 by 64 grid over the form's box, at scale 1.
function formMeasure (f) {
  const N = 64
  const y0 = Math.min(0, f.cy - f.reach, f.neckEnd)
  const y1 = Math.max(0, f.cy + f.reach, f.neckEnd)
  const dx = 2 * f.reach / N
  const dy = (y1 - y0) / N
  let area = 0
  let turned = 0
  for (let j = 0; j < N; j++) {
    const y = y0 + (j + 0.5) * dy
    if (y * f.dir < 0) continue
    for (let i = 0; i < N; i++) {
      const x = -f.reach + (i + 0.5) * dx
      if (!inside2(f, x, y)) continue
      area += dx * dy
      if (x > 0) turned += 2 * Math.PI * x * dx * dy
    }
  }
  return { area, turned }
}
export function potCapacity (b, round, spacing) {
  const m = formMeasure(b)
  return (round ? m.turned : m.area * 2 * b.halfT) / spacing ** 3
}

// The grid (Robert: "the pots don't overlap at all, which I think limits their potential
// interaction. I'd like them to overlap as far as being completely overlapped. Like we should
// utilize the depth to maximiz interaction. We could do several more smaller ones, then fire them
// in random grid patterns instead of having large pots. That way a large blob could occur anywhere
// without needing a large pot there. we'd probably do the same for the top. Like, instead of a few
// random bottles we create an irregular grid of many smaller bottles. we'd want the bottles and pots
// to hold roughly the same amount of lava").
//
// The floor's x by z area is cut into cols by rows cells. Each row is a band in z, and a pot stays
// inside its band, so pots in different rows never touch in 3D however they sit in x: on screen a pot
// in the back row can sit right behind one in the front row, from a sliver of overlap to completely.
// In a row the pots take the cells in turn, the whole row shifted by a seeded fraction of a cell (so
// the rows don't line up) and each pot moved within the room its cell leaves it (Jitter: 0 the cell's
// middle, 1 anywhere it fits); a pot that would touch its neighbour is drawn again, and left out after
// 40 draws. Each pot's thickness is drawn from a normal (GRID_DRAWS.thick, of the band) and its z within
// what the band leaves it. The forms are the 2D lamp's, picked at random from its row, and each is
// scaled so it holds Pot lava particles: a thick pot is narrow on screen, a thin one wide (Robert's
// "a really small but pretty deep one, and a really big but very thin one"), all holding the same.
// A form too wide for its cell is capped at the cell and made thicker to hold the same, up to the
// band; past that it holds less (counted in the readout). Round: the form's half revolved, as deep as
// it is wide, scaled to hold the same and capped at the band's depth and the cell's width (a round pot
// as big as an extruded one needs more depth than a third of the tank, so at the defaults Round's pots
// hold less; see the count). The ceiling's bottles the same, drawn on their own.
export const GRID_DRAWS = {
  thick: [0.75, 0.2, 0.35, 1] // mean, deviation, least, most: of the row's band (its depth less a spacing)
}
export function layoutGrid (geo, { seed = 1, round = false, cols: cols0 = 10, rows: rows0 = 3, jitter = 0.8, capacity = 800 } = {}) {
  const forms = formsOf(geo.w2, geo.h2, seed)
  const r = rng(seed ^ 0x1b873593)
  const cyl = geo.kind === 'cylinder'
  const s = geo.spacing
  const gap = s
  const halfX = cyl ? geo.radius : geo.halfX
  const z0 = cyl ? -geo.radius : 0
  const zSpan = cyl ? 2 * geo.radius : geo.depth
  let cols = cols0
  let rows = rows0
  if (cyl) {
    // the cylinder: as many square cells over its disc as cols by rows, those whose middle is inside
    const c = Math.sqrt(Math.PI * geo.radius ** 2 / (cols0 * rows0))
    cols = rows = Math.max(1, Math.round(2 * geo.radius / c))
  }
  if (round) {
    // a round pot is as deep as it is wide: as many rows as hold one that size (a ball holding
    // capacity, its radius 1.15 times over for the forms' lobes), at least one
    const need = 2 * 1.15 * Math.cbrt(3 * capacity / (4 * Math.PI)) * s + gap
    rows = Math.max(1, Math.min(rows, Math.floor(zSpan / need)))
    if (cyl) cols = rows
  }
  const cx = 2 * halfX / cols
  const cz = zSpan / rows
  const band = cz - gap
  const placed = []
  let dropped = 0
  let redraws = 0
  const measures = new Map()
  const measureOf = f => { if (!measures.has(f)) measures.set(f, formMeasure(f)); return measures.get(f) }
  const grid = { cols, rows, cx, cz, capacity }
  for (const [rowForms, kind] of [[forms.ceiling, 0], [forms.floor, 1]]) {
    if (!rowForms.length) continue
    for (let row = 0; row < rows; row++) {
      const shift = r() - 0.5
      const inRow = []
      for (let col = 0; col < cols; col++) {
        const form = rowForms[Math.floor(r() * rowForms.length)]
        if (cyl && Math.hypot(-halfX + (col + 0.5) * cx, z0 + (row + 0.5) * cz) > geo.radius - 0.3 * cx) continue
        const m = measureOf(form)
        // thickness, then the scale that makes it hold `capacity`
        const [tm, td, tlo, thi] = GRID_DRAWS.thick
        let T = Math.max(3 * s, band * Math.max(tlo, Math.min(thi, tm + td * r.normal())))
        T = Math.min(T, band)
        let scale
        const widest = Math.max(s, (cx - gap) / 2) // the bulb's reach that fits the cell
        if (round) {
          scale = Math.cbrt(capacity * s ** 3 / Math.max(1e-6, m.turned))
          scale = Math.min(scale, Math.max(s, band / 2) / form.reach, widest / form.reach)
          T = 2 * form.reach * scale
        } else {
          scale = Math.sqrt(capacity * s ** 3 / Math.max(1e-6, m.area * T))
          if (form.reach * scale > widest) {
            scale = widest / form.reach
            T = Math.min(band, capacity * s ** 3 / (m.area * scale * scale))
          }
        }
        const b = scaled(form, scale)
        b.halfT = T / 2
        b.row = kind
        b.cell = [col, row]
        const mouth = b.w + b.rm
        const zRoom = Math.max(0, band - T) / 2
        const zMid = z0 + (row + 0.5) * cz
        let ok = null
        for (let tries = 0; tries < 40 && !ok; tries++) {
          let xc = -halfX + (col + 0.5 + shift) * cx
          if (xc > halfX) xc -= 2 * halfX
          const xRoom = Math.max(0, (cx - 2 * b.reach - gap) / 2)
          // the first draw stays in the cell's room; later ones may wander a cell either way
          const wander = tries === 0 ? xRoom : xRoom + cx * Math.min(1, tries / 20)
          b.x = xc + jitter * wander * (2 * r() - 1)
          b.z = zMid + jitter * zRoom * (2 * r() - 1)
          if (cyl) {
            const corner = round ? Math.hypot(b.x, b.z) + mouth : Math.hypot(Math.abs(b.x) + mouth, Math.abs(b.z) + b.halfT)
            if (corner > geo.radius - s) { redraws++; continue }
          } else {
            b.x = Math.max(-halfX + mouth, Math.min(halfX - mouth, b.x))
          }
          const hit = inRow.some(o => round
            ? Math.hypot(o.x - b.x, o.z - b.z) < o.reach + b.reach + gap
            : Math.abs(o.x - b.x) < o.reach + b.reach + gap && Math.abs(o.z - b.z) < o.halfT + b.halfT + gap)
          if (hit) { redraws++; continue }
          ok = b
        }
        if (ok) { ok.capacity = potCapacity(ok, round, s); inRow.push(ok) } else dropped++
      }
      placed.push(...inRow)
    }
  }
  // the ceiling's first (the shader's rows), then the floor's
  placed.sort((a, b) => a.row - b.row)
  if (placed.length > MAX_POTS) dropped += placed.length - MAX_POTS
  // Round's rows can collide with each other (a round pot is as deep as it is wide): drop the later
  const pots = []
  for (const b of placed.slice(0, MAX_POTS)) {
    if (round && pots.some(o => o.row === b.row && Math.hypot(o.x - b.x, o.z - b.z) < o.reach + b.reach + gap)) { dropped++; continue }
    pots.push(b)
  }
  return finish(pots, geo, forms.shorter, round, { dropped, redraws, grid })
}

// The noise (Robert, of the grid: "the grid effect is really good, makes for great blobs. However,
// the grid is too regular. we should make it look more like random noise isntead of a grid", and then
// "the pots should be able to be very close, like touching at any point IS allowed").
//
// The pots are made nearly as the grid makes them: a form of the 2D lamp's at random, a thickness
// drawn from a normal (NOISE_DRAWS.thick, of the default 10 by 3 grid's band), scaled to hold Pot lava
// (every pot holds the same), its bulb capped at NOISE_DRAWS.wide of the grid's cell and made thicker
// past that. The noise's are thinner and wider than the grid's (thickness 0.45 of the band against
// 0.75, the cap 1.5 cells against 1): 30 of the grid's pots cover 69% of the floor in x and z, and
// random placement jams near half that (17 of 30 found room with footprints alone, 26 with the 3D
// test and the nestling below); thinner and wider they hold the same, take less floor, and 28 of 30
// fit (10 seeds). Round pots are as deep as they are wide, up to the whole depth. Each is turned by a
// random angle about the vertical through its mouth, up to Turn either way (extrude only: a round pot
// is the same at every angle).
//
// Then they are placed over the whole floor's x by z, no rows and no bands, by best candidate
// sampling (Mitchell's: the blue noise of a Poisson disk with the count fixed). Biggest first, each pot
// draws Evenness places (and turns) where it fits and takes the one farthest from its nearest
// neighbour: 1 is plain random (clumps, bare patches), many approach an even Poisson disk. A place fits
// inside the floor (the whole footprint) and when the pot meets no pot already placed in 3D: if their
// turned footprints in x and z cross, both are sampled a spacing apart and must share no cell a spacing
// on a side, so a shallow bulb can sit over a deep one's shoulder beside its neck. Min gap (spacings,
// default 0: Robert, "the pots should be able to be very close, like touching at any point IS
// allowed") grows the footprints. After 20 draws every other draw nestles instead: slides out from a
// placed pot along a random direction to where it just clears it, so pots touch and cluster and the
// floor packs past where random throws jam. A pot with no place in 60 draws a candidate is left out.
// The ceiling's bottles the same, on their own.
//
// The firing's groups measure real distance in units of the floor's area over its pots, square rooted
// (about a pot's distance from its neighbour), times NOISE_UNIT, set so the default Spread (1.5) and
// Cap give the grid's group sizes (pots.js layout probe, every pot unlit: 7.6 for both).
export const NOISE_UNIT = 1.13
export const NOISE_DRAWS = {
  thick: [0.45, 0.2, 0.15, 1], // mean, deviation, least, most: of the grid's band (least also 3 spacings)
  wide: 1.5, // the widest bulb, of the grid's cell
  turn: 180 // the most a pot is turned about the vertical either way, degrees
}
export function layoutNoise (geo, { seed = 1, round = false, count = 30, candidates = 4, minGap = 0, capacity = 800, thick = NOISE_DRAWS.thick, wide = NOISE_DRAWS.wide, turn: maxTurnDeg = NOISE_DRAWS.turn } = {}) {
  const maxTurn = maxTurnDeg * Math.PI / 180
  const forms = formsOf(geo.w2, geo.h2, seed)
  const r = rng(seed ^ 0x2545f491)
  const cyl = geo.kind === 'cylinder'
  const s = geo.spacing
  const gap = minGap * s
  const halfX = cyl ? geo.radius : geo.halfX
  const zSpan = cyl ? 2 * geo.radius : geo.depth
  // the default grid's cell (10 by 3 over the floor; the cylinder's a square of the same area)
  const cell = cyl ? Math.sqrt(Math.PI * geo.radius ** 2 / 30) : null
  const cx = cyl ? cell : 2 * halfX / 10
  const cz = cyl ? cell : zSpan / 3
  const band = round && !cyl ? zSpan - s : cz - s // a round pot is as deep as it is wide: the whole depth
  const widest = Math.max(s, wide * (cx - s) / 2)
  const area = cyl ? Math.PI * geo.radius ** 2 : 2 * halfX * zSpan
  const measures = new Map()
  const measureOf = f => { if (!measures.has(f)) measures.set(f, formMeasure(f)); return measures.get(f) }
  // the footprint in x and z: a turned box (half sizes reach across, halfT through) or a disc
  const corners = b => {
    const c = b.ca; const sn = b.sa
    return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([i, j]) => [b.x + i * b.reach * c - j * b.halfT * sn, b.z + i * b.reach * sn + j * b.halfT * c])
  }
  const fits = b => {
    if (cyl) {
      if (round) return Math.hypot(b.x, b.z) + b.reach <= geo.radius - s
      return corners(b).every(([x, z]) => Math.hypot(x, z) <= geo.radius - s)
    }
    const [xr, zr] = potExtent(b, round)
    return Math.abs(b.x) + xr <= halfX && b.z - zr >= 0 && b.z + zr <= zSpan
  }
  // separating axes of two turned boxes, each grown by half the gap
  const hits = (a, b) => {
    if (round) return Math.hypot(a.x - b.x, a.z - b.z) < a.reach + b.reach + gap
    const dx = b.x - a.x; const dz = b.z - a.z
    if (Math.hypot(dx, dz) > Math.hypot(a.reach, a.halfT) + Math.hypot(b.reach, b.halfT) + gap) return false
    const axes = [[a.ca, a.sa], [-a.sa, a.ca], [b.ca, b.sa], [-b.sa, b.ca]]
    const proj = (o, ax) => Math.abs(o.reach * (o.ca * ax[0] + o.sa * ax[1])) + Math.abs(o.halfT * (-o.sa * ax[0] + o.ca * ax[1])) + gap / 2
    for (const ax of axes) if (Math.abs(dx * ax[0] + dz * ax[1]) >= proj(a, ax) + proj(b, ax)) return false
    return true
  }
  const radiusOf = b => round ? b.reach : (b.reach + b.halfT) / 2
  // In 3D: footprints that cross can still miss (a shallow bulb over a deep one's shoulder, beside its
  // neck). Each pot is sampled a spacing apart in its own frame (across, down, through), the samples
  // turned and put in the world's cells a spacing on a side; two pots intersect when a cell holds both.
  const h = s
  const samplesOf = b => {
    const out = []
    const yA = Math.min(0, b.cy - b.reach, b.neckEnd); const yB = Math.max(0, b.cy + b.reach, b.neckEnd)
    const vr = round ? b.reach : b.halfT
    for (let y = yA + h / 2; y < yB; y += h) {
      if (y * b.dir < 0) continue
      for (let u = -b.reach + h / 2; u < b.reach; u += h) {
        for (let v = -vr + h / 2; v < vr; v += h) {
          if (round ? inside2(b, Math.hypot(u, v), y) : inside2(b, u, y)) out.push(u, y, v)
        }
      }
    }
    return new Float32Array(out)
  }
  // the row's cells: which pot (its place in the row, plus one) holds each
  const lineAt = (row, z) => row ? (geo.floorAt ? geo.floorAt(z) : 0) : (geo.ceilAt ? geo.ceilAt(z) : 0)
  let occ, ox, oy, oz, nx, ny, nz
  const occupancy = (row, made) => {
    const zLo = cyl ? -geo.radius : 0
    const lines = [lineAt(row, zLo), lineAt(row, zLo + zSpan)]
    const reachY = Math.max(...made.map(depthOf))
    const yLo = row ? Math.min(...lines) - reachY : Math.min(...lines)
    const yHi = row ? Math.max(...lines) : Math.max(...lines) + reachY
    ox = -halfX - 2 * h; oy = yLo - 2 * h; oz = zLo - 2 * h
    nx = Math.ceil((2 * halfX + 4 * h) / h); ny = Math.ceil((yHi - yLo + 4 * h) / h); nz = Math.ceil((zSpan + 4 * h) / h)
    occ = new Int16Array(nx * ny * nz)
  }
  // each sample's cell, or -1 outside
  const forCells = (b, fn) => {
    const p = b.samples
    for (let k = 0; k < p.length; k += 3) {
      const x = b.x + p[k] * b.ca - p[k + 2] * b.sa
      const z = b.z + p[k] * b.sa + p[k + 2] * b.ca
      const y = lineAt(b.row, z) - p[k + 1]
      const i = Math.floor((x - ox) / h); const j = Math.floor((y - oy) / h); const l = Math.floor((z - oz) / h)
      if (i < 0 || j < 0 || l < 0 || i >= nx || j >= ny || l >= nz) continue
      if (fn(i + nx * (j + ny * l))) return true
    }
    return false
  }
  // does b meet pot number only (or any pot, -1)?
  const meets = (b, only = -1) => forCells(b, c => occ[c] && (only < 0 || occ[c] === only + 1))
  const stamp = (b, n) => forCells(b, c => { occ[c] = n + 1; return false })
  const placed = []
  let dropped = 0
  let redraws = 0
  for (const [rowForms, kind] of [[forms.ceiling, 0], [forms.floor, 1]]) {
    if (!rowForms.length) continue
    const made = []
    for (let k = 0; k < count; k++) {
      const form = rowForms[Math.floor(r() * rowForms.length)]
      const m = measureOf(form)
      const [tm, td, tlo, thi] = thick
      let T = Math.min(band, Math.max(3 * s, band * Math.max(tlo, Math.min(thi, tm + td * r.normal()))))
      let scale
      if (round) {
        scale = Math.cbrt(capacity * s ** 3 / Math.max(1e-6, m.turned))
        scale = Math.min(scale, Math.max(s, band / 2) / form.reach, widest / form.reach)
        T = 2 * form.reach * scale
      } else {
        scale = Math.sqrt(capacity * s ** 3 / Math.max(1e-6, m.area * T))
        if (form.reach * scale > widest) {
          scale = widest / form.reach
          T = Math.min(band, capacity * s ** 3 / (m.area * scale * scale))
        }
      }
      const b = scaled(form, scale)
      b.halfT = T / 2
      b.row = kind
      b.ca = 1; b.sa = 0
      b.samples = samplesOf(b)
      made.push(b)
    }
    made.sort((a, b) => b.reach * b.halfT - a.reach * a.halfT)
    occupancy(kind, made)
    const inRow = []
    for (const b of made) {
      let best = null
      let bestScore = -Infinity
      let found = 0
      for (let tries = 0; tries < 60 * Math.max(1, candidates) && found < Math.max(1, candidates); tries++) {
        if (!round) { const turn = maxTurn * (2 * r() - 1); b.ca = Math.cos(turn); b.sa = Math.sin(turn) }
        if (tries >= 20 && tries % 2 && inRow.length) {
          // nestle: slide out from a placed pot along a random direction to where it just clears it
          const oi = Math.floor(r() * inRow.length)
          const o = inRow[oi]
          const a = 2 * Math.PI * r()
          const dx = Math.cos(a); const dz = Math.sin(a)
          let lo = 0
          let hi = Math.hypot(o.reach, o.halfT) + Math.hypot(b.reach, b.halfT) + gap + 1
          for (let k = 0; k < 14; k++) {
            const t = (lo + hi) / 2
            b.x = o.x + dx * t; b.z = o.z + dz * t
            if (hits(o, b) && meets(b, oi)) lo = t; else hi = t
          }
          b.x = o.x + dx * hi; b.z = o.z + dz * hi
        } else if (cyl) {
          const a = 2 * Math.PI * r(); const rr = geo.radius * Math.sqrt(r())
          b.x = rr * Math.cos(a); b.z = rr * Math.sin(a)
        } else {
          b.x = (2 * r() - 1) * halfX; b.z = r() * zSpan
        }
        if (!fits(b)) { redraws++; continue }
        if (inRow.some(o => hits(o, b)) && meets(b)) { redraws++; continue }
        found++
        let score = Infinity
        for (const o of inRow) score = Math.min(score, Math.hypot(o.x - b.x, o.z - b.z) - radiusOf(o) - radiusOf(b))
        if (score > bestScore) { bestScore = score; best = [b.x, b.z, b.ca, b.sa] }
      }
      if (!best) { dropped++; continue }
      ;[b.x, b.z, b.ca, b.sa] = best
      b.capacity = potCapacity(b, round, s)
      stamp(b, inRow.length)
      inRow.push(b)
    }
    placed.push(...inRow)
  }
  if (placed.length > MAX_POTS) dropped += placed.length - MAX_POTS
  const nFloor = placed.filter(b => b.row).length
  const grid = { kind: 'noise', unit: NOISE_UNIT * Math.sqrt(area / Math.max(1, nFloor)), count, candidates, minGap, capacity }
  return finish(placed.slice(0, MAX_POTS), geo, forms.shorter, round, { dropped, redraws, grid })
}

// The heaters (every floor pot, simulation.js layoutElements with ELEMENTS_ARE_CUPS: the numbers its
// clock and its core are drawn from, the cup's width the bulb's over FLOOR_BULB) and the chillers
// (every ceiling bottle, the same numbers, for the grid's drops), then the extents.
function finish (pots, geo, shorter, round, extra) {
  const cyl = geo.kind === 'cylinder'
  const nCeil = pots.filter(b => !b.row).length
  const span = cyl ? 2 * geo.radius : 2 * geo.halfX
  const elements = []
  const chillers = []
  pots.forEach((b, k) => {
    const a = b.R / FLOOR_BULB // the cup's half width
    const fr = Math.max(0.03, 2 * b.R / shorter)
    const from = cyl ? Math.hypot(b.x, b.z) : Math.abs(b.x)
    const d = from / span / SPOT_SPREAD
    const weight = (0.25 + 0.75 * Math.exp(-d * d / 2)) * ELEMENT_RADIUS[0] / Math.max(ELEMENT_RADIUS[0], fr)
    const coreMin = Math.min(a, ELEMENT_CORE * shorter)
    const el = { pot: k, x: b.x, z: b.z, cell: b.cell, radius: fr * shorter, coreMin, coreMax: a, half: coreMin, halfZ: round ? coreMin : b.halfT, halfT: b.halfT, areaRatio: (2 * a) ** 2 / (CUP_SMALLEST * shorter) ** 2, weight, heat: 0, start: 0, life: 0, next: 0, fresh: true, glow: 0 }
    ;(b.row ? elements : chillers).push(el)
  })
  const lo = [Infinity, Infinity, Infinity]
  const hi = [-Infinity, -Infinity, -Infinity]
  for (const b of pots) {
    const [xr, zr] = potExtent(b, round)
    const yLine = b.row ? geo.floorMin : geo.ceilMax
    const reachY = depthOf(b)
    const y0 = b.row ? yLine - reachY : yLine
    const y1 = b.row ? yLine : yLine + reachY
    const ext = [[b.x - xr, b.x + xr], [y0, y1], [b.z - zr, b.z + zr]]
    for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], ext[i][0]); hi[i] = Math.max(hi[i], ext[i][1]) }
  }
  return { pots, nCeil, nFloor: pots.length - nCeil, elements, chillers, shorter, bounds: pots.length ? { lo, hi } : null, grid: null, ...extra }
}

// The table the shader reads, POT_FLOATS a pot: x, z, dir, w, rm, rs, yf, neckEnd, cy, R, reach,
// halfT, row, the turn's cosine and sine, then the bulb's radius at 120 angles and its outline.
export function potTable (pots) {
  const t = new Float32Array(MAX_POTS * POT_FLOATS)
  pots.forEach((b, n) => {
    const o = n * POT_FLOATS
    t.set([b.x, b.z, b.dir, b.w, b.rm, b.rs, b.yf, b.neckEnd, b.cy, b.R, b.reach, b.halfT, b.row, b.ca ?? 1, b.sa ?? 0, 0], o)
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
// across and through the pot: x and z turned by the pot's angle (cosine 13, sine 14)
fn potUV(b: u32, p: vec3f) -> vec2f {
  let d = vec2f(p.x - bf(b, 0u), p.z - bf(b, 1u));
  let c = bf(b, 13u); let s = bf(b, 14u);
  return vec2f(d.x * c + d.y * s, -d.x * s + d.y * c);
}
fn potLocal(b: u32, p: vec3f) -> vec2f {
  let y2 = select(ceilAt(p.z) - p.y, floorAt(p.z) - p.y, bf(b, 12u) > 0.5);
  if (P.round > 0.5) { return vec2f(length(vec2f(p.x - bf(b, 0u), p.z - bf(b, 1u))), y2); }
  return vec2f(potUV(b, p).x, y2);
}
fn potInZ(b: u32, p: vec3f) -> bool { return P.round > 0.5 || abs(potUV(b, p).y) <= bf(b, 11u); }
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
    let v = clamp(potUV(b, p).y, -bf(b, 11u), bf(b, 11u));
    let c = bf(b, 13u); let s = bf(b, 14u);
    x = bf(b, 0u) + q2.x * c - v * s;
    z = bf(b, 1u) + q2.x * s + v * c;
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
