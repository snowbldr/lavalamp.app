// Carrying the lava across a change of the lamp's size or frame (a window resize, fullscreen, a phone's bars, the
// lamp turning to put its floor on another edge), so it goes on from where it was rather than starting over in the
// wrong places (Robert: "For the resize, currently that triggers some bad effects like resetting the fluid solver grid
// and stuff. we should look for any of those resize issues and fix them so it's as smooth and fluid as possible").
//
// The free lava moves by an affine map { a, b, c, d, e, f }: x' = a x + b y + c, y' = d x + e y + f. A resize stretches
// (the pool stays on the floor, the cold top at the top, a blob halfway up stays halfway up); a turn rotates, keeping
// every particle where it was on the screen. The lava hidden in a bottle goes from its bottle to the same bottle in the
// new layout (the pots and bottles are laid out as fractions of the lamp, so the same list in the same order), at the
// same place in its neck or bulb, so a pot keeps its lava and stays hidden. Measured before this, shrinking a GPU lamp
// from 1100 x 844 to 900 x 724: 5257 particles below the new floor where 3839 had been in the pots, and 39 frames later
// the lava had moved 180 px on average against 6 px in 39 frames of the lamp left alone.

export const IDENTITY = { a: 1, b: 0, c: 0, d: 0, e: 1, f: 0 }

// The stretch from one lamp size to another.
export const stretchMap = (fromWidth, fromHeight, toWidth, toHeight) =>
  ({ a: toWidth / fromWidth, b: 0, c: 0, d: 0, e: toHeight / fromHeight, f: 0 })

// The affine map a point function makes (it must be affine: a stretch, a turn, a shift).
export const affineOf = fn => {
  const [c, f] = fn(0, 0)
  const [a1, d1] = fn(1, 0)
  const [b1, e1] = fn(0, 1)
  return { a: a1 - c, b: b1 - c, c, d: d1 - f, e: e1 - f, f }
}

// The map undone: new lamp px back to old, for carrying a picture (the streamers' dye) by sampling the old one.
export const invertAffine = ({ a, b, c, d, e, f }) => {
  const det = a * e - b * d || 1
  const ia = e / det
  const ib = -b / det
  const id = -d / det
  const ie = a / det
  return { a: ia, b: ib, c: -(ia * c + ib * f), d: id, e: ie, f: -(id * c + ie * f) }
}

export const applyAffine = (m, x, y) => [m.a * x + m.b * y + m.c, m.d * x + m.e * y + m.f]

// The bottle a point past the floor (or above the ceiling) is in: the nearest by its axis.
const nearest = (list, x) => {
  let best = -1
  let gap = Infinity
  for (let k = 0; k < list.length; k++) {
    const g = Math.abs(x - list[k].cx)
    if (g < gap) { gap = g; best = k }
  }
  return best
}

// One point from bottle b to bottle b2: along its neck by the share of the neck's length, across it by the share of
// the mouth's half width; in the bulb by its offset from the bulb's centre, scaled by the radius.
const throughBottle = (b, b2, x, y, out) => {
  const depth = (y - b.lineY) * b.dir
  const neck = (b.neckEnd - b.lineY) * b.dir
  if (depth <= neck) {
    const t = neck > 0 ? depth / neck : 0
    const neck2 = (b2.neckEnd - b2.lineY) * b2.dir
    out[0] = b2.cx + (x - b.cx) * (b.w > 0 ? b2.w / b.w : 1)
    out[1] = b2.lineY + b2.dir * t * neck2
  } else {
    const k = b.R > 0 ? b2.R / b.R : 1
    out[0] = b2.cx + (x - b.cx) * k
    out[1] = b2.cy + (y - b.cy) * k
  }
  return out
}

// Carry one point. from and to: { width, height, floor, ceiling }, the lamp's size (the simulation's, its hidden floor
// strip included) and its bottle lists (simulation.js floorBottles() and bottles()) before and after; map, the free
// lava's affine map. out is [x, y], returned.
export function carryPoint (x, y, from, to, map, out = [0, 0]) {
  const floor = y > from.height && from.floor && from.floor.length && to.floor && to.floor.length
  const ceiling = !floor && y < 0 && from.ceiling && from.ceiling.length && to.ceiling && to.ceiling.length
  if (floor || ceiling) {
    const list = floor ? from.floor : from.ceiling
    const list2 = floor ? to.floor : to.ceiling
    const k = nearest(list, x)
    const k2 = list.length === list2.length ? k : Math.round(k * (list2.length - 1) / Math.max(1, list.length - 1))
    return throughBottle(list[k], list2[k2], x, y, out)
  }
  out[0] = map.a * x + map.b * y + map.c
  out[1] = map.d * x + map.e * y + map.f
  // Free lava stays inside the box it was carried into.
  if (out[0] < 0) out[0] = 0; else if (out[0] > to.width) out[0] = to.width
  if (out[1] < 0) out[1] = 0; else if (out[1] > to.height) out[1] = to.height
  return out
}

// Bring a carried lamp of `alive` particles to `target` at once, the pots and the open lamp each to their own share:
// the pots keep potRatio of their lava (their capacity after over before, which is not the open lamp's: a pot's bulb
// follows the lamp's width and its neck the shorter side), the open lamp the rest. Fewer: random particles of the
// class taken away by remove(j) (which moves the last particle into j); more: copy(i, j) makes particle i beside a
// random particle j of the class. Both are the caller's, for its own arrays. Uniform removal measured: the pots of a GPU
// lamp shrunk from 1100 x 844 to 900 x 724 were a quarter over what they settle at, and drained through their mouths
// for half a second. Returns the live count.
export function refill ({ alive, target, isPot, potRatio, remove, copy }) {
  const pots = []
  const free = []
  for (let i = 0; i < alive; i++) (isPot(i) ? pots : free).push(i)
  const wantPots = Math.max(0, Math.min(target, Math.round(pots.length * (Number.isFinite(potRatio) ? potRatio : 1))))
  const wantFree = target - wantPots
  let dropPots = Math.max(0, pots.length - wantPots)
  let dropFree = Math.max(0, free.length - wantFree)
  let guard = 0
  while ((dropPots > 0 || dropFree > 0) && alive > 0 && guard++ < 1e7) {
    const j = Math.floor(Math.random() * alive)
    const pot = isPot(j)
    if (pot ? dropPots <= 0 : dropFree <= 0) continue
    remove(j)
    alive--
    if (pot) dropPots--; else dropFree--
  }
  const addPots = pots.length ? Math.max(0, wantPots - pots.length) : 0
  const addFree = free.length ? Math.max(0, target - alive - addPots) : 0
  if (addPots + addFree > 0 && alive !== pots.length + free.length) {
    pots.length = 0
    free.length = 0
    for (let i = 0; i < alive; i++) (isPot(i) ? pots : free).push(i)
  }
  for (let k = 0; k < addPots + addFree; k++) {
    const list = (k < addPots && pots.length) || !free.length ? pots : free
    if (!list.length) break
    copy(alive++, list[Math.floor(Math.random() * list.length)])
  }
  return alive
}
