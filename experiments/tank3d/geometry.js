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

// o: { container 'tank' | 'cylinder', grain, depth (of Hs), fov (degrees, vertical), fit, under, eye (of Hs, the tank only) }
export function buildGeometry (o, aspect) {
  const tv = Math.tan(o.fov * Math.PI / 360)
  if (o.container === 'cylinder') {
    const Hc = o.grain * SPACING
    const th = tv * aspect
    const sinH = th / Math.sqrt(1 + th * th)
    const Dc = Hc / (2 * tv * (1 + sinH))
    const R = sinH * Dc * 1.01 // a hair over, so the side walls never touch the screen's edge
    const planes = [NONE, NONE, plane([0, -1, 0], 0), plane([0, 1, 0], Hc), NONE, NONE]
    return {
      kind: 'cylinder', kindId: 1, Hs: Hc, refH: Hc, radius: R, height: Hc, dist: Dc, tv, aspect,
      planes, lines: [0, 0, Hc, 0], floorAt: () => 0, ceilAt: () => Hc, floorMin: 0, ceilMax: Hc,
      box: { lo: [-R, 0, -R], hi: [R, Hc, R] },
      span: R, // the warm up front's reach
      depthSpan: 2 * R,
      potGeo: { kind: 'cylinder', w2: 2 * R, h2: Hc, radius: R, spacing: SPACING },
      camera (spin) {
        const fwd = [Math.sin(spin), 0, Math.cos(spin)]
        return { pos: [-fwd[0] * Dc, Hc / 2, -fwd[2] * Dc], fwd, right: norm(cross([0, 1, 0], fwd)), up: [0, 1, 0], tanHalf: tv, aspect }
      },
      describe: `cylinder r ${R.toFixed(0)} x ${Hc.toFixed(0)} tall (r ${(R / Hc).toFixed(3)} of the height), camera ${Dc.toFixed(0)} from the axis`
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
