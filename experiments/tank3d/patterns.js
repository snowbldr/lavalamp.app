// The heating honeycomb's patterns (Robert: "It also let's us do cool stuff like light trails of hot
// globs. like in spirals"): a firing schedule over the floor's cells and time. A firing is a plain
// object, { t, cells, heat, life }: the lava time it starts, the cells lit together (their indices,
// hex.js), the heat (of the honeycomb's Element heat) and how long they stay lit (seconds). Anything
// can drive the floor with a list of these (sim.fire takes them; music mode will); the Pattern select
// makes them from a pattern:
//   random  a cell at random among the unlit, Fire rate a minute, each wait 0.5 to 1.5 of the mean (the
//           grid's groups, today's feel), with its cluster
//   spiral  the cells along a spiral from the floor's middle out (an ellipse on the Tank's long floor),
//           one after another with its cluster, then back in, so the hot globs rise as a trail
//   ring    the rings of cells round the middle cell, outward one ring a firing (each cell alone)
//   wave    the columns of cells across the floor (a cell wide in x, every z), left to right and back
//   chase   the rim's cells in turn round the floor, with its cluster
//   off     none (fire() alone drives the floor)
// spiral and chase step a little over a cluster's width along their way each firing, so the globs land
// apart.
// A cluster of n is the cell and its nearest n - 1 in its honeycomb (ties by angle): 1, then 3 (three
// cells meeting at a corner), 7 (a ring round it), 19 (two rings).

export const PATTERNS = [['random', 'Random'], ['spiral', 'Spiral'], ['ring', 'Ring'], ['wave', 'Wave'], ['chase', 'Chase'], ['off', 'Off (fire() only)']]
// firings a second each pattern had at Pattern speed 1 before Fire rate (for old links): a firing every 3 s
// along a spiral or the rim, so two or three globs are on their way up at once (each takes about 10 s
// to pinch off and rise); first tried at 1 a second with a cluster of 7, which lit 70 cells at a time
// on a floor of 63 at Grain 100 and lifted the whole pool
export const PATTERN_RATES = { spiral: 0.33, ring: 0.2, wave: 0.25, chase: 0.33 }
const SPIRAL_TURNS = 3

// the nearest size cells to cell id in its honeycomb (itself first), by distance then angle
export function clusterOf (L, id, size) {
  const c = L.cells[id]
  const n = Math.max(1, Math.round(size))
  if (n === 1) return [id]
  const list = c.row ? L.floor : L.ceiling
  const near = []
  for (const o of list) {
    const d = Math.hypot(o.x - c.x, o.z - c.z) / L.honey.f
    if (d > Math.sqrt(n) + 1.5) continue
    let a = Math.atan2(o.z - c.z, o.x - c.x); if (a < -1e-6) a += 2 * Math.PI
    near.push({ id: o.id, d: Math.round(d * 1000) / 1000, a })
  }
  near.sort((p, q) => p.d - q.d || p.a - q.a)
  return near.slice(0, n).map(p => p.id)
}

// the cells in the order a pattern takes them (cached on the layout)
function orderOf (L, name) {
  L.orders = L.orders || {}
  if (L.orders[name]) return L.orders[name]
  const floor = L.floor
  const m = floor.middle
  let out = []
  if (!floor.length) return (L.orders[name] = out)
  if (name === 'spiral') {
    // an Archimedean spiral in the floor's own extent (u, v from -1 to 1), sampled finer than a cell,
    // each sample's nearest cell taken once; then the way back in
    const seen = new Set()
    const step = 0.2 * L.honey.f / Math.max(m.ex, m.ez)
    for (let th = 0; th < 2 * Math.PI * SPIRAL_TURNS; th += step / Math.max(0.05, th / (2 * Math.PI * SPIRAL_TURNS))) {
      const rho = th / (2 * Math.PI * SPIRAL_TURNS)
      const x = m.x + rho * Math.cos(th) * m.ex
      const z = m.z + rho * Math.sin(th) * m.ez
      let best = null; let bd = Infinity
      for (const c of floor) { const d = Math.hypot(c.x - x, c.z - z); if (d < bd) { bd = d; best = c } }
      if (bd > L.honey.f || seen.has(best.id)) continue
      seen.add(best.id); out.push(best.id)
    }
    out = out.concat(out.slice(1, -1).reverse())
  } else if (name === 'chase') {
    out = floor.filter(c => c.rim).sort((a, b) => a.angle - b.angle).map(c => c.id)
  } else if (name === 'ring') {
    const rings = []
    for (const c of floor) (rings[c.ring] = rings[c.ring] || []).push(c.id)
    out = rings.filter(r => r && r.length)
  } else if (name === 'wave') {
    const cols = new Map()
    const x0 = Math.min(...floor.map(c => c.x))
    for (const c of floor) { const k = Math.round((c.x - x0) / L.honey.f); if (!cols.has(k)) cols.set(k, []); cols.get(k).push(c.id) }
    const list = [...cols.keys()].sort((a, b) => a - b).map(k => cols.get(k))
    out = list.concat(list.slice(1, -1).reverse())
  }
  return (L.orders[name] = out)
}

// The k-th firing's cells (from 0). lit(id): is that cell lit now (random takes an unlit one).
export function patternCells (L, name, k, cluster, rnd, lit = () => false) {
  if (name === 'ring' || name === 'wave') {
    const o = orderOf(L, name)
    return o.length ? o[k % o.length] : []
  }
  let centre
  if (name === 'spiral' || name === 'chase') {
    const o = orderOf(L, name)
    if (!o.length) return []
    // a step along the way a little over the cluster's width (2 cells for 1 and 3, 3 for 7, 5 for 19), so one
    // glob does not land on the last
    const stride = Math.max(2, Math.round(Math.sqrt(cluster) + 0.5))
    centre = o[(k * stride) % o.length]
  } else {
    const free = L.floor.filter(c => !lit(c.id))
    const from = free.length ? free : L.floor
    if (!from.length) return []
    centre = from[Math.floor(rnd() * from.length)].id
  }
  return clusterOf(L, centre, cluster)
}

// The wait before the next firing, lava seconds. o.rate: firings a minute (Fire rate), the same for
// every pattern; random's waits drawn 0.5 to 1.5 of the mean, the others even. Until 2026-11-20 the rate
// was three knobs, Groups over Period times Pattern speed for random and PATTERN_RATES times Pattern
// speed for the rest (main.js turns an old link's into Fire rate)
export function patternWait (name, o, rnd) {
  const mean = 60 / Math.max(0.01, o.rate ?? 5)
  return name === 'random' || !(name in PATTERN_RATES) ? mean * (0.5 + rnd()) : mean
}

// A pattern's firings from lava time from to to, as the plain list (for anything that wants the whole
// schedule ahead: a recorder, a preview, music mode). heat and life as the sim draws them at Vary 0.
export function schedule (L, name, o, { from = 0, to = 60, rnd = Math.random } = {}) {
  const out = []
  let t = from
  for (let k = 0; t < to && k < 100000; k++) {
    out.push({ t: +t.toFixed(3), cells: patternCells(L, name, k, o.cluster ?? 7, rnd), heat: 1, life: o.life })
    t += patternWait(name, o, rnd)
  }
  return out
}
