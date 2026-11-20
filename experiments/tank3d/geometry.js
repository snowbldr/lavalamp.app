// The containers and their cameras. Axes, as agreed with Robert: x the width (left to right), y the
// height (up), z the depth (0 at the screen's glass, positive into the monitor).
//
// The tank (Robert: "we imagine that there's a glass tank ... you can imagine the screen is pressed
// against one side of the tank ... The width and height of the tank need to be big enough such that
// the back panel of the tank takes up the entire width of the screen ... no edge of the glass should
// be visible"). The screen is the front glass, Hs tall (the lamp's height: Grain spacings) and
// Hs times the aspect wide, its bottom edge at y = 0. The camera sits on the screen's axis a
// distance L in front of it, L = (Hs / 2) / tan(FOV / 2), so the z = 0 plane exactly fills the canvas
// at any aspect. At depth D the view is (L + D) / L times as big, so the tank is that much wider and
// taller than the screen: its back panel is exactly the view at z = D, and its side, top and bottom
// walls lie outside the view everywhere in front of it (they meet the view only along the back
// panel's edges). The floor is then Hs D / (2 L) below the screen's bottom edge at the front: the lava
// lying there near the glass is out of sight, the cost of a rectangular tank. Fit to view makes the
// tank the view itself, a truncated pyramid (each wall a plane through the view's edge), so nothing
// is hidden, at the price of a floor sloping down into the monitor and walls flaring out.
//
// In Fit the floor is not quite the view's bottom plane but that plane lowered by `under` spacings
// (Robert: "a familiar problem is back, the tops of the pots are visible as small empty spots").
// With the floor exactly on the screen's bottom edge, the lava's surface rounds off where it meets the
// pots' rims in the floor, and the background showed through in notches 3 to 4 px tall at the mouths'
// edges along the bottom row (seed 1 at lava time 12: 7 notches, 205 px in the bottom 8 rows, and
// 800 px in the two bottom corners; the same with the grid and random layouts and with Droplets 0, none
// with Fit off, so it came with Fit). At 1 spacing under, none at lava time 12 and 40; 2 for room.
// The 2D lamp's answer (app.js FLOOR_HIDDEN): the floor a little below the screen, the pool deepened
// by as much (sim.js createSim, geo.hidden), so the visible pool is as deep as before.
//
// And the floor in Fit is flat (Robert: "on fit to view , we need to keep the bottom flat. It should
// extend down from the current window bottom. This is because otherwise when the pots fire the ground
// becomes bare which doesn't look good."): the view's bottom plane slopes down into the monitor, and
// a floor on it left the front of the pool shallow, so a firing pot drew the lava off and showed bare
// floor. The floor is level at the view's lowest point, the back panel's bottom edge, `under` spacings
// lower still; the side walls and the ceiling still follow the view. The pool fills to a level top
// (geo.hidden is the floor's depth under the screen's bottom edge at the glass), so the wedge
// between the view's bottom plane and the floor is lava, out of sight at the front, and more of the
// pool shows at the back.
//
// Eye height (Robert: "on the fit to view, we could put the view ont eh floor then just project the
// sides and top instead of the extra lava underneath?"): the camera L in front of the glass at eye
// height e of the screen (0.5 centred, as before; 0 level with its bottom edge), still looking
// straight in, the screen still exactly the view: an off axis view, the frustum sheared up by
// shift = (1 - 2e) tan(FOV / 2) (the camera's shift: a ray is fwd + u tan aspect right + (shift +
// v tan) up). Its bottom plane falls e Hs / L a unit of depth, its top rises (1 - e) Hs / L, so at
// e = 0 the bottom plane is level: in Fit the floor is the view's own bottom (Under's spacings
// lower), and there is no wedge of lava under the view; the top plane, the ceiling, is twice as steep.
//
// The cylinder (Robert: "a cylinder instead of a box. Again big enough so the top and the bottom fill
// the whole screen at the back and wide enough that it fills the whole screen and being viewed from
// the outside, then we rotate the lavalamp while it's playing"): upright, its axis the y axis at
// x = z = 0, its floor at y = 0, Hc tall (Grain spacings). The camera looks at the axis from Dc away,
// at half height. It covers the screen sideways when its silhouette's half angle, asin(Rc / Dc), is
// the view's horizontal half angle; and top to bottom when the far rim, Dc + Rc away, is at the
// view's top and bottom: Hc / 2 = tan(FOV / 2) (Dc + Rc). Both at once fix its shape for a FOV and
// aspect (at 36 degrees and 16:9, Rc = 0.513 Hc, Dc = 1.026 Hc): the Depth knob does not apply. The
// camera turns about the axis (Spin), the lava does not.
//
// The lamp profile (Robert: "instead of the cylinder, let's use a similar profile to the classic lava
// lamp, basically a frustum on the bottom. with the difference being that there's a top frustum and
// the part visibl on the screen stays a cyilnder. It should not be too deep, but should probalby like
// lik a good 1/3 the diameter of the cylinder"): over the height the screen shows the glass is the
// cylinder above, straight from Under spacings below the screen's bottom edge to Under spacings over
// its top (so the bend is never at the screen's edge); past those it narrows as a cone frustum Taper
// height (of the diameter) tall to a round floor, and the same up to a round ceiling, Taper end (of
// the diameter) across. The view meets the cylinder only between y = 0 and Hc (its bottom plane
// reaches y = 0 at the far rim, the lowest it gets inside the glass), so the frustums are out of the
// front view, as Under hides the tank's floor; Peek shows them. The pots sit in the narrowed floor and
// the bottles in the narrowed ceiling. The radius at height y is radiusAt(y); geo.lamp is [floor y,
// ceiling y, end radius, taper height] for the shaders. Taper height 0 is the plain cylinder as before.
// The pool fills the bottom frustum and stands Pool of the height over the screen's bottom edge, so
// it shows as before; it is then about 80 spacings deep over the pots (the plain cylinder's, 20), and
// at the 2D lamp's heat the pots stop throwing after the first blobs (seed 1, lava time 25 to 58: no
// free piece in Relax, one throw in FLIP N RELAX by 42; the plain cylinder threw in 5 of 14 looks from
// 25 to 64). Heat 2 brings the throws back in FLIP N RELAX, as plumes of 13,000 to 17,000 particles.
//
// Room (Robert: "the lava in the cylinder view looks like, too zoomed in. Like it feels like it's in my
// face when it's not in peek mode, maybe we need like a biigger room?"): the cylinder Room times its
// size in spacings, Hc = Room Grain spacings, the camera Room times as far, so the glass edges sit
// where they did and the screen spans Room times the spacings at every depth. The pots hold Pot lava
// particles whatever the room, so a blob is a 1 / Room share of the screen. Measured at Room 1 (16:9,
// FOV 36): the screen spans 33 spacings high at the near glass, 67 at the axis, 100 at the far glass
// (the tank in Fit: 100 at its glass, 116 at its back), a rising blob 10 to 20 spacings across, 0.14
// to 0.24 of the screen high in the far half (the tank's, the same spacings: 0.09 to 0.20).
//
// And the perspective: at 36 degrees the camera stands 1.03 Hc from the axis, the near glass a third
// as far as the far glass, so the lava at the front is three times the size of the lava at the back
// and the screen spans only 33 spacings high there (the tank's glass, 100). The cylinder has its own
// field of view (Cylinder FOV): narrower, the camera farther back and the cylinder wider for the same
// framing. At 24 degrees and Room 1.1 the near glass spans 52 spacings, the axis 81, the far glass 110,
// near to far 2.1 times, for fewer particles than Room 1.3 at 36 degrees (near 43, axis 87, far 130).

export const SPACING = 25 / 2.45 // sim units between particles at rest (the pilot's measured spacingRatio)

const norm = v => { const l = Math.hypot(...v); return v.map(x => x / l) }
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const plane = (n0, d0) => {
  const l = Math.hypot(...n0)
  const n = n0.map(x => x / l)
  const a = Math.abs(n[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0]
  const t1 = norm(cross(n, a))
  const t2 = cross(n, t1)
  return { n, d: d0 / l, t1, t2 }
}
const NONE = { n: [0, 0, 0], d: 1e9, t1: [1, 0, 0], t2: [0, 1, 0] }

// o: { container 'tank' | 'cylinder', grain, depth (of Hs), fov (degrees, vertical), fit, under, eye (of Hs, the tank only),
// room, taper and taperEnd (of the diameter, the cylinder only) }
export function buildGeometry (o, aspect) {
  const tv = Math.tan((o.container === 'cylinder' ? o.cylFov ?? o.fov : o.fov) * Math.PI / 360)
  if (o.container === 'cylinder') {
    const Hc = o.grain * (o.room ?? 1) * SPACING
    const th = tv * aspect
    const sinH = th / Math.sqrt(1 + th * th)
    const Dc = Hc / (2 * tv * (1 + sinH))
    const R = sinH * Dc * 1.01 // a hair over, so the side walls never touch the screen's edge
    const T = Math.max(0, o.taper ?? 0) * 2 * R
    const Re = T > 0 ? Math.max(0.05, Math.min(1, o.taperEnd ?? 1)) * R : R
    const m = T > 0 ? (o.under ?? 0) * SPACING : 0 // the straight part past the screen's edges
    const yA = -m // the straight part, yA to yB; the floor and the ceiling T past them
    const yB = Hc + m
    const yF = yA - T
    const yC = yB + T
    const slope = T > 0 ? (R - Re) / T : 0
    const radiusAt = y => R - slope * Math.min(T, Math.max(0, yA - y, y - yB))
    // The honeycombs in the lamp profile (Robert: "In a real lamp the heater is at the bottom of the
    // taper and the wax sits right on it"): the floor the sim keeps, the heating honeycomb's top, is Rise
    // of the taper up from the frustum's end (1: at the straight part's bottom, Under spacings below the
    // screen), the cooling honeycomb's the same down from the top's end; the cells hang from them into
    // the frustums, and the frustum past the cells is out of the sim. With the frustum full the pool was
    // about 80 spacings deep over the pots (927k particles at the defaults, against the plain cylinder's
    // 190k) and the pots stopped throwing after the first blobs. Rise 0, or the pots: the ends, as before.
    const rise = o.floor === 'honeycomb' && T > 0 ? Math.max(0, Math.min(1, o.rise ?? 1)) : 0
    const yH = yF + rise * T
    const yT = yC - rise * T
    const planes = [NONE, NONE, plane([0, -1, 0], -yH), plane([0, 1, 0], yT), NONE, NONE]
    return {
      kind: 'cylinder', kindId: 1, Hs: Hc, refH: Hc, radius: R, height: Hc, dist: Dc, tv, aspect,
      endRadius: Re, taper: T, radiusAt, lamp: [yF, yC, Re, T],
      // the floor's depth under the screen's bottom edge: the pool that much deeper (sim.js createSim),
      // and a fifth more, as the lava packs a fifth tighter than the lattice it starts from (sim.js
      // HYBRID_DEFAULTS restCell, 17.5 a cell against 14.7). Filled to the depth alone (Room 1.3, FOV
      // 36), Relax's pool settled from 0.2 of the height over the screen's bottom edge to 0.05 by lava
      // time 22, a sliver: the column 72 spacings deep packs under its own weight, the pots under it to
      // twice what they hold. With the fifth, Relax holds 0.09 to 0.10 from lava time 12 to 58 and FLIP
      // N RELAX 0.17 to 0.19 (the plain cylinder: 0.14 to 0.19)
      hidden: (m + T - (yH - yF)) * 17.5 / 14.7,
      planes, lines: [yH, 0, yT, 0], floorAt: () => yH, ceilAt: () => yT, floorMin: yH, ceilMax: yT,
      box: { lo: [-R, yH, -R], hi: [R, yT, R] },
      viewBox: { lo: [-R, yA, -R], hi: [R, yB, R] }, // the front view's field: the straight part, which the view never leaves
      span: Re, // the warm up front's reach
      depthSpan: 2 * R,
      potGeo: { kind: 'cylinder', w2: 2 * R, h2: Hc, radius: Re, spacing: SPACING },
      camera (spin) {
        const fwd = [Math.sin(spin), 0, Math.cos(spin)]
        return { pos: [-fwd[0] * Dc, Hc / 2, -fwd[2] * Dc], fwd, right: norm(cross([0, 1, 0], fwd)), up: [0, 1, 0], tanHalf: tv, aspect }
      },
      describe: `cylinder r ${R.toFixed(0)} x ${Hc.toFixed(0)} tall (r ${(R / Hc).toFixed(3)} of the height${T > 0 ? `, tapered over ${T.toFixed(0)} to r ${Re.toFixed(0)} below and above` : ''}), camera ${Dc.toFixed(0)} from the axis`
    }
  }
  const Hs = o.grain * SPACING
  const Ws = Hs * aspect
  const L = (Hs / 2) / tv
  const D = o.depth * Hs
  const k = (L + D) / L
  const hx = Ws / 2 * k
  const eye = Math.max(0, Math.min(1, o.eye ?? 0.5))
  const down = eye * Hs / L // the view's bottom plane's fall, and its top's rise, a unit of depth
  const up = (1 - eye) * Hs / L
  let planes, lines
  let hidden = 0
  if (o.fit) {
    const sx = Ws / (2 * L)
    hidden = (o.under ?? 0) * SPACING + down * D // level, at the back panel's bottom edge and under spacings lower
    planes = [plane([-1, 0, -sx], Ws / 2), plane([1, 0, -sx], Ws / 2), plane([0, -1, 0], hidden), plane([0, 1, -up], Hs), plane([0, 0, -1], 0), plane([0, 0, 1], D)]
    lines = [-hidden, 0, Hs, up]
  } else {
    const fy = -down * D
    const cy = Hs + up * D
    planes = [plane([-1, 0, 0], hx), plane([1, 0, 0], hx), plane([0, -1, 0], -fy), plane([0, 1, 0], cy), plane([0, 0, -1], 0), plane([0, 0, 1], D)]
    lines = [fy, 0, cy, 0]
  }
  const floorAt = z => lines[0] + lines[1] * z
  const ceilAt = z => lines[2] + lines[3] * z
  const floorMin = Math.min(floorAt(0), floorAt(D))
  const ceilMax = Math.max(ceilAt(0), ceilAt(D))
  return {
    kind: 'tank', kindId: 0, fit: !!o.fit, Hs, refH: Hs, Ws, L, depth: D, halfX: hx, tv, aspect,
    planes, lines, floorAt, ceilAt, floorMin, ceilMax, hidden,
    box: { lo: [-hx, floorMin, 0], hi: [hx, ceilMax, D] },
    span: o.fit ? Ws / 2 : hx,
    depthSpan: D,
    // the pots' mouths sit within the floor at every depth: the back's width, or in Fit the front's
    potGeo: { kind: 'tank', w2: 2 * hx, h2: ceilMax - floorMin, halfX: o.fit ? Ws / 2 : hx, depth: D, spacing: SPACING },
    camera () { return { pos: [0, eye * Hs, -L], fwd: [0, 0, 1], right: [1, 0, 0], up: [0, 1, 0], tanHalf: tv, aspect, shift: (1 - 2 * eye) * tv } },
    describe: `tank ${(2 * hx).toFixed(0)} x ${(ceilMax - floorMin).toFixed(0)} x ${D.toFixed(0)} (screen ${Ws.toFixed(0)} x ${Hs.toFixed(0)}, ${k.toFixed(3)} times it at the back), camera ${L.toFixed(0)} in front at ${eye.toFixed(2)} of the height${o.fit ? ', fit to view' : ''}`
  }
}

// Inside the camera's view? (the particle's centre; c.shift the off axis view's, see Eye height)
export function inView (c, p) {
  const r = [p[0] - c.pos[0], p[1] - c.pos[1], p[2] - c.pos[2]]
  const z = r[0] * c.fwd[0] + r[1] * c.fwd[1] + r[2] * c.fwd[2]
  if (z <= 0) return false
  const x = r[0] * c.right[0] + r[1] * c.right[1] + r[2] * c.right[2]
  const y = r[0] * c.up[0] + r[1] * c.up[1] + r[2] * c.up[2]
  return Math.abs(x) <= z * c.tanHalf * c.aspect && Math.abs(y - z * (c.shift || 0)) <= z * c.tanHalf
}
