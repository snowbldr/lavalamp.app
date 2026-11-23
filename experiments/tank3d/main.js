// The tank: the 2D lamp made 3D as a glass tank behind the screen (geometry.js), or a cylinder seen
// from outside and turning. Wiring, cameras, pointer, panel, timing and measurement; the liquid is
// sim.js, the pots pots.js, the metaballs render.js.
//
// Robert: "Ok, I figured out how I want to finally make the lavalamp 3d ... we imagine that there's a
// glass tank. Like how we would build a real version of our lava lamp." And on depth: "my gut, tells
// me that we want it on the shallower side, but also deep enough to get interesting 3d interactions.
// Like, I saw a hot blob hit a cold blob and it actually formed a ring splash. epic." So the depth
// starts at a quarter of the screen's height (a blob a tenth of the height across has room for two
// or three side by side in depth, a ring splash needs about that), with a knob from a sliver to the
// full height.
import { createSim, SIM_DEFAULTS, FIRE_DEFAULTS, HYBRID_DEFAULTS } from './sim.js'
import { createRenderer } from './render.js'
import { createProfiler, AUTO_EVERY } from './profile.js'
import { themes, readThemeLink } from './themes.js'
import { buildGeometry, inView, SPACING } from './geometry.js'
import { layoutPots, layoutGrid, layoutNoise, NOISE_DRAWS } from './pots.js'
import { layoutHoney, HEX_DEFAULTS } from './hex.js'
import { PATTERNS, PATTERN_RATES } from './patterns.js'
import { createDots, COLOURS } from './dots.js'

const FRAME = 1 / 60
const ROOM_DEFAULT = 1.1

const defaults = {
  container: 'tank', // tank or cylinder
  depth: 0.5, // the tank's depth, of the screen's height
  fov: 36, // vertical, degrees: the camera is (height / 2) / tan(18 degrees) = 1.54 heights in front of the glass
  cylFov: 24, // the cylinder's own (geometry.js): 36 put the near glass a third as far as the far glass, the lava there in the face
  grain: 100, // particle spacings across the screen's height (the cylinder's height)
  // the lava lying on the floor at the start, of the height, over the full floor pots. 0.16 first: in the
  // rectangular tank the floor is 0.08 of the height under the screen's edge at the glass, and the pool
  // showed as a sliver along the bottom
  pool: 0.2,
  eye: 0, // Eye height (geometry.js): the camera's height, of the screen's; 0.5 centred, 0 (Robert's pick) level with its bottom edge (no lava hidden under the view in Fit)
  under: 2, // Fit: the floor this many spacings under the screen's bottom edge, the pool that much deeper (geometry.js); 0: the pots' rims showed as notches along the bottom. The cylinder: its straight part this far past the screen's edges before the taper
  // The cylinder's lamp profile (geometry.js): a frustum under the screen and one over it, Taper height
  // tall and narrowing to Taper end, both of the diameter (Robert: "a good 1/3 the diameter"; the end
  // 0.6 Claude's pick); Taper height 0 the plain cylinder. Room: the cylinder that many times its size
  // in spacings, the camera as far back again, so the glass frames the screen as before over more
  // spacings and a pot is a smaller share of it (Robert: "maybe we need like a biigger room?"); 1 the size before
  taper: 0.33,
  taperEnd: 0.6,
  room: ROOM_DEFAULT,
  // The floor and the ceiling (hex.js): the heating and the cooling honeycomb (Robert: "no more pots and
  // bottles. geating honeycomb and cooling honeycomb"), or the pots and bottles (pots.js) as before, for A/B.
  // The cells: Cell size across the flats, Cell depth deep, walls Cell wall thick, all in hundredths of
  // the height (Grain 100's spacings, so a cell is the same share of the lamp at any Grain); a firing
  // lights a cell and its nearest Cluster - 1 (1, 3, 7, 19 the round ones) from Pattern (patterns.js),
  // Fire rate a minute; Vary 0 lights each at the same heat for the same time, 1 draws them as the pots
  // did; Heat reach how far up a lit cell's heat goes, of a cell. Chill rate and Chill cluster: the
  // cooling honeycomb's. Pattern speed, and Groups, Drops and Period, were the honeycomb's rates before
  // Fire rate and Chill rate (kept for the pots, and an old link's turned into the new ones on load). Rise (the lamp profile): the
  // honeycombs Rise of the taper in from the frustums' ends (1 at the straight part, the frustums
  // past them out of the sim). Cells: Peek draws the cells' walls, a lit one glowing.
  floor: 'honeycomb',
  cellSize: HEX_DEFAULTS.size,
  cellDepth: HEX_DEFAULTS.depth,
  cellWall: HEX_DEFAULTS.wall,
  cluster: 7,
  chillCluster: 7,
  pattern: 'spiral', // Robert's defaults of 2026-11-22: Depth z 0.5, spiral, Fire rate 45, Burn 9, Resolution 0.6
  patternSpeed: 1,
  fireRate: 45, // firings a minute (sim.js FIRE_DEFAULTS rate: Groups 1.25 over Period 15, as random had)
  chillRate: 8, // chillings a minute (Drops 2 over Period 15, as it was)
  vary: 0,
  cellReach: HEX_DEFAULTS.reach,
  rise: 1,
  cellView: true,
  round: false, // the pots revolved (round) instead of extruded
  // The pots and bottles: noise (pots.js layoutNoise; Robert: "the grid is too regular. we should make
  // it look more like random noise isntead of a grid"), count of them over the floor's x by z as blue
  // noise, evenness candidates each, minGap spacings apart (0: "touching at any point IS allowed"),
  // turned up to turn degrees; or the grid (pots.js layoutGrid, cols across and rows in depth); or the
  // random layout before both. Each pot and bottle holds potLava particles.
  layout: 'noise',
  count: 30,
  evenness: 6,
  minGap: 0,
  turn: NOISE_DRAWS.turn,
  cols: 10,
  rows: 3,
  jitter: 0.8,
  potLava: 800,
  // The firing (sim.js): groups (the grid's) or clocks (each pot its own, the 2D lamp's)
  firing: 'groups',
  period: FIRE_DEFAULTS.heatSpots, // the 2D lamp's Heat, seconds
  duration: 9, // the 2D lamp's Burn, seconds (a life is a third of it to it)
  groups: FIRE_DEFAULTS.groups, // floor groups a period
  drops: FIRE_DEFAULTS.drops, // ceiling groups a period
  spread: FIRE_DEFAULTS.spread, // a group's normal, sd in grid cells (noise: pots.js NOISE_UNIT)
  cap: FIRE_DEFAULTS.cap, // the most pots in a group
  chill: FIRE_DEFAULTS.chill, // a chilled bottle's cooling, of a lit pot's heat
  pulses: FIRE_DEFAULTS.elementRate, // the clocks' lightings a period
  fit: true, // the tank as the view's truncated pyramid (Robert: "fit to view is a smart optimization there. I like it.")
  peek: false, // orbit outside, for tuning
  spin: 0.5, // the cylinder's turn, revolutions a minute
  seed: 1,
  theme: 'Thermal',
  heat: 1,
  cooling: 1,
  gravity: 1,
  viscosity: SIM_DEFAULTS.viscosity,
  wobble: SIM_DEFAULTS.wobble,
  kick: SIM_DEFAULTS.kick,
  // Skin: the Kick (the relaxation's push turned into velocity) only on the lava thinner than this share of the
  // mean density, its surface. 3 is every particle, as it was until 2026-11-22: inside the pool the Kick turned the
  // cold lava's push back on a heated cell's lava into a velocity that cancelled its rise every step, so the hot
  // lava waited under the cold until the whole mass floated and lifted it as a slab (Robert's 48k link, Relax: one
  // 7 cluster's lava, rank order of heights 0.945 to 0.975 kept, 0.4 to 0.7 spacings a second against the 36 its
  // heat asked for; at 0.9, rho -0.32, 70% of it above the cold lava's middle, the cells keeping 28%)
  kickSkin: 0.9,
  conduction: SIM_DEFAULTS.conduction,
  near: 1,
  glass: SIM_DEFAULTS.wallNear,
  pace: 0.45, // the 2D lamp's default Pace
  blob: 1.7,
  iso: 0.5,
  detail: 1.5,
  // Resolution: the march (and its shading) at this scale of the canvas, drawn up to the screen
  // (render.js UPSCALE_WGSL) with Upscale: 0 bilinear, 1 cubic, 2 smooth edges (FXAA on the small
  // image; the other two left the silhouettes in stairs as wide as the scale). Auto quality picks it, then Detail,
  // then Grain, to hold Target fps (Robert: "automatic quality is definitely something we need here.
  // we do have that already on the 2d lamp"); a hand on any of the three turns Auto off, as Pixels
  // does in 2D.
  resolution: 0.6,
  upscale: 2,
  // Anti-alias (render.js trace). Robert: "we need some anti-aliasing somehow the choppy edge looks real
  // bad". 0 off (the march's hard cut, stairs at Resolution 1), 1 edges (each edge pixel's coverage from the
  // field along its one ray: the smoothest edge measured, about free), 2 supersampled (those pixels marched
  // eight times: no smoother, a millisecond more), 3 FXAA (the upscale's, at Resolution 1 too: softer)
  aa: 1,
  aaWidth: 1, // the edges' filter, in pixels
  auto: true,
  target: 35,
  handicap: 1, // for measuring: the draw done this many times over, a GPU this much slower at drawing
  beads: 1, // droplets drawn as beads however small (render.js DROP); 0: under four or five particles they vanished
  // Drop floor (render.js setLook): a lone bead at its worst place in its voxel still this share over the iso, so
  // where it sits never hides it (Robert: "watch the small particles disappear and reaapper as they recombine");
  // 0 the bead as it was, crossing the iso at a voxel's middle (?dropFloor=0)
  dropFloor: 0.1,
  // Necks (render.js NECK): a particle with less lava round it than Neck size (within the sim's radius,
  // the sim's NCOUNT) splats up to 1 + Necks times its weight, so a stretched neck or thread is drawn about
  // as thick as its lava to the pinch, as a lone droplet already is by its bead; 0 off (?necks=0)
  necks: 1.5,
  neckSize: 32,
  roundDrops: 1, // Round droplets: droplets cut from the cubic through the voxels (render.js catmullRom, Robert: "do the small ones have to be so blocky?"); 0 the trilinear field, diamonds and slivers
  smooth: 1, // Normals in the panel: the normal from the cubic B-spline (render.js shadeLava); 0 central differences, which striped
  // The 2D lamp's Smooth and Blend (render.js BLUR_WGSL), radii in particle spacings: the field the
  // surface is shaded from, blurred (the density for the normal, the heat colour wider); the shape is
  // not blurred. 3: the crinkle's high pass down about a quarter for about a millisecond (4: a third);
  // Blend 4: at 8 a hot column's red and the pool's purple ran together into a muddy pink
  blur: 3,
  blend: 4,
  spec: 0.18,
  rim: 0.25,
  diffuse: 0.4,
  depthShade: 0.12,
  wall: 0.35,
  edge: 0.006,
  touch: 0.08, // the cut's radius, of the height
  // Sim: relax (the 2D lamp's double density relaxation for every particle) or flip, FLIP N RELAX
  // (Robert: "could we build a hybrid? we call it FLIP N RELAX"): a grid for the bulk, the relaxation
  // for the surface band (sim.js). Its knobs, sim.js HYBRID_DEFAULTS (Robert: "even if we have to
  // re-tune the physics. fine by me, tuning lava lamps is one of my favorite past times").
  sim: 'relax',
  band: HYBRID_DEFAULTS.band,
  flip: HYBRID_DEFAULTS.flip,
  iters: HYBRID_DEFAULTS.iters,
  packing: HYBRID_DEFAULTS.packing,
  suck: HYBRID_DEFAULTS.suck, // Packing both ways in the bulk (pulls a thin cell back together) or only out of a crowded one
  bandNear: HYBRID_DEFAULTS.bandNear,
  // the fast grid (sim.js; for measuring, ?fastGrid=0 is the pilot's), the band measured from the
  // particle (reach) or from its cell, and the pots' deep lava as bulk (cells under the line, 0 off)
  fastGrid: HYBRID_DEFAULTS.fast,
  bandBy: HYBRID_DEFAULTS.bandBy,
  potBulk: HYBRID_DEFAULTS.potBulk,
  // Merge (sim.js; Robert: "Variable size particles"): the bulk deep in the pool and the big blobs
  // merged mergeRatio particles to one, at least mergeDepth + 2 cells from the band, split back at
  // mergeDepth (the fast grid only)
  merge: HYBRID_DEFAULTS.merge,
  mergeRatio: HYBRID_DEFAULTS.ratio,
  mergeDepth: HYBRID_DEFAULTS.mergeDepth,
  mergeHeat: HYBRID_DEFAULTS.mergeHeat, // the most a merging particle's temperature may differ from its group's first, of gravity
  // Calm merge (sim.js calmCells): the band merged too where the lava is calm, split back ahead of the
  // pointer. Calm speed and Calm shear in spacings a second, Calm thickness of the cells round full;
  // Calm reach the pointer's reach, of Touch's radius, and Calm lead the seconds of its motion ahead
  calm: HYBRID_DEFAULTS.calm,
  // Deep tier (sim.js mergeCalm): with Merge, the lava Tier depth cells or more from the band merged a cell to one particle
  tier: HYBRID_DEFAULTS.tier,
  tierDepth: HYBRID_DEFAULTS.tierDepth,
  calmSpeed: HYBRID_DEFAULTS.calmSpeed,
  calmShear: HYBRID_DEFAULTS.calmShear,
  calmThick: HYBRID_DEFAULTS.calmThick,
  calmReach: 2,
  calmLead: 0.3,
  // the band's walks (sim.js, the fast grid only): the first density summed in the list's build
  // (Fused), the kick and viscosity in one walk (One walk), the list's reach in kernel radii (List
  // reach, was 1.05), the relaxation's iterations a step (Band iterations)
  walkFuse: HYBRID_DEFAULTS.walkFuse,
  walkKV: HYBRID_DEFAULTS.walkKV,
  skin: HYBRID_DEFAULTS.skin,
  bandIters: HYBRID_DEFAULTS.bandIters,
  // Profile (profile.js): GPU time for every pass by name, and the CPU's encode and submit; by
  // dispatch (each dispatch of a lumped pass its own pass) or by pass (today's passes, lumped)
  profile: false,
  profileBy: 'dispatch',
  // Debug view (render.js DEBUG_WGSL): work counters drawn in place of the lava (off: the plain
  // pipelines, nothing counted)
  debug: 'off',
  // Sparse field (render.js BRICKS_WGSL): the field's passes skip the 4 voxel bricks nothing was splatted near; the same field to the bit
  sparse: true,
  leanSplat: true, // Lean splat (render.js splatWGSL lean): no atomic for a write that adds 0; the same field to the bit
  // Skip levels (render.js COARSE_UP_WGSL): the march crosses empty water in blocks of 4 voxels (1), up to 8 (2) or up to 16 (3)
  skipLevels: 3,
  // View (dots.js; Robert: "you know what we need is a particle view like I had in the 2d lamp. like each
  // particle is drawn as a dot"): lava, dots (each particle a dot, no field built) or both (the dots over
  // the lava dimmed). Dot size in pixels at the container's middle; Dot colour temperature, kind, speed
  // (Speed full: spacings a step for the top of the ramp) or origin (the height at Mark); Slice the share
  // of the depth drawn around Slice at (0 all)
  view: 'lava',
  dotSize: 4,
  dotColour: 'temperature',
  dotSpeed: 0.2,
  slice: 0,
  sliceAt: 0.5,
  paused: false
}
// The Debug view's choices: the number render.js takes, the panel's name, and the legend
const DEBUG_VIEWS = {
  off: [0, 'off', ''],
  steps: [1, 'march steps', 'March steps a pixel, as colour. Red: fine half voxel steps, full at 64. Green: coarse skips (4 voxel blocks), full at 32. Blue: bisection halvings and Anti-alias\'s steps (its chord, climbs, gradients and second march), full at 32.'],
  total: [2, 'march total', 'March steps a pixel, every kind summed (skips, fine, bisection, Anti-alias):', 128],
  paths: [3, 'paths', 'Paths a pixel took. Red: Round droplets\' cubic. Green: Anti-alias\'s chord (every hit). Blue: Anti-alias\'s peak (a ray that passed near lava). Bright: an edge blended there. Grey: the lava\'s brightness.'],
  splat: [4, 'splat load', 'The splat\'s most writes into one voxel along the ray (particles whose kernel reaches it; each write is four atomics):', 48],
  hidden: [0, 'hidden pieces', ''], // not a march counter: rings over the lamp, main.js hiddenScan
  band: [5, 'band and bulk', 'The sim\'s classes as the lava\'s colour, shaded from the unblurred field. Red: band (relaxed). Blue: bulk (moved by the grid, FLIP N RELAX only). Green: merged (Merge). Relax: all band.']
}

export async function start () {
  const status = document.querySelector('#status')
  if (!navigator.gpu) { status.textContent = 'No WebGPU in this browser.'; return }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) { status.textContent = 'No WebGPU adapter.'; return }
  const canTime = adapter.features.has('timestamp-query')
  const device = await adapter.requestDevice({
    requiredFeatures: canTime ? ['timestamp-query'] : [],
    requiredLimits: { maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize, maxBufferSize: adapter.limits.maxBufferSize }
  })
  device.lost.then(info => { status.textContent = 'GPU device lost: ' + info.message })
  device.addEventListener('uncapturederror', e => { console.error('tank3d', e.error.message); status.textContent = e.error.message })
  const canvas = document.querySelector('canvas')
  const ctx = canvas.getContext('webgpu')
  const format = navigator.gpu.getPreferredCanvasFormat()
  ctx.configure({ device, format, alphaMode: 'opaque' })

  const opts = { ...defaults }
  // ?depth=0.3&container=cylinder ... any default by name, for links and measuring
  for (const [k, v] of new URLSearchParams(location.search)) {
    if (!(k in defaults) || k === 'theme') continue
    opts[k] = typeof defaults[k] === 'boolean' ? v === '1' || v === 'true' : typeof defaults[k] === 'number' ? Number(v) : v
  }
  { const q = new URLSearchParams(location.search); if (q.has('resolution') && !q.has('auto')) opts.auto = false }
  // an old link's honeycomb rates (Pattern speed; Groups, Drops and Period) as Fire rate and Chill rate
  {
    const q = new URLSearchParams(location.search)
    if (!q.has('fireRate') && ['patternSpeed', 'groups', 'period'].some(k => q.has(k))) opts.fireRate = +(60 * opts.patternSpeed * (opts.pattern in PATTERN_RATES ? PATTERN_RATES[opts.pattern] : opts.groups / opts.period)).toFixed(2)
    if (!q.has('chillRate') && ['drops', 'period'].some(k => q.has(k))) opts.chillRate = +(60 * opts.drops / opts.period).toFixed(2)
  }
  const linked = readThemeLink()
  const themeList = linked ? [{ ...linked, name: linked.name + ' (link)' }, ...themes] : themes
  if (linked) opts.theme = themeList[0].name
  else { const q = new URLSearchParams(location.search).get('theme'); if (q && themes.some(t => t.name === q)) opts.theme = q }
  const theme = () => themeList.find(t => t.name === opts.theme) || themes[0]
  function applyBg () {
    const b = theme().bgColor
    document.body.style.background = `rgb(${b.r},${b.g},${b.b})`
    document.body.classList.toggle('light', 0.2126 * b.r + 0.7152 * b.g + 0.0722 * b.b > 128)
  }
  applyBg()

  const renderer = createRenderer(device, format)
  let sim = null
  let geo = null
  let due = 0
  let spinAngle = 0
  let hiddenNow = null
  const aspect = () => canvas.width / canvas.height
  function attachField () { renderer.attach(sim, SPACING, opts.detail, opts.peek ? sim.grid : geo.viewBox || geo.box) }
  function rebuild () {
    if (sim) sim.destroy()
    geo = buildGeometry(opts, aspect())
    const potGeo = { ...geo.potGeo, floorMin: geo.floorMin, ceilMax: geo.ceilMax, floorAt: geo.floorAt, ceilAt: geo.ceilAt }
    const layout = opts.floor === 'honeycomb'
      ? layoutHoney(geo, { size: opts.cellSize * cellUnit(), depth: opts.cellDepth * cellUnit(), wall: opts.cellWall * cellUnit() })
      : opts.layout === 'random'
      ? layoutPots(potGeo, { seed: opts.seed, round: opts.round })
      : opts.layout === 'grid'
        ? layoutGrid(potGeo, { seed: opts.seed, round: opts.round, cols: opts.cols, rows: opts.rows, jitter: opts.jitter, capacity: opts.potLava })
        : layoutNoise(potGeo, { seed: opts.seed, round: opts.round, count: opts.count, candidates: opts.evenness, minGap: opts.minGap, turn: opts.turn, capacity: opts.potLava })
    sim = createSim(device, { geo, layout, pool: opts.pool, round: opts.round, seed: opts.seed })
    attachField()
    due = 0
    hiddenNow = null
    showScene()
    showMode()
  }
  // The cells' knobs are in hundredths of the height, Grain 100's spacings: at Grain 160 a cell of 10
  // used to be a sixteenth of the height and its 7 cluster's lava never left (a pool 32 spacings deep
  // over cells 8 deep), at 60 a sixth and a firing took half the lamp's lava with it
  const cellUnit = () => opts.grain / 100

  // ---- timing (profile.js)
  const prof = createProfiler(device, canTime)

  // ---- cameras. Front: fixed before the glass (the tank) or turning about the axis (the cylinder).
  // Peek: an orbit about the container's middle, outside it.
  const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s]
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const norm = a => { const l = Math.hypot(...a); return a.map(x => x / l) }
  const orbitCam = { yaw: 0.75, pitch: 0.35, dist: 1, target: [0, 0, 0] }
  function framePeek () {
    const b = sim.grid
    orbitCam.target = [0, (geo.box.lo[1] + geo.box.hi[1]) / 2, (geo.box.lo[2] + geo.box.hi[2]) / 2]
    orbitCam.dist = 0.95 * Math.max(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1]) / (2 * Math.tan(opts.fov * Math.PI / 360)) * Math.max(1, 1.2 / aspect())
    orbitCam.yaw = 0.75; orbitCam.pitch = 0.35
  }
  function camera () {
    if (!opts.peek) return geo.camera(spinAngle)
    const e = [-Math.cos(orbitCam.pitch) * Math.sin(orbitCam.yaw), Math.sin(orbitCam.pitch), -Math.cos(orbitCam.pitch) * Math.cos(orbitCam.yaw)]
    const pos = add(orbitCam.target, e, orbitCam.dist)
    const fwd = e.map(x => -x)
    const right = norm(cross([0, 1, 0], fwd))
    return { pos, fwd, right, up: cross(fwd, right), tanHalf: Math.tan(opts.fov * Math.PI / 360), aspect: aspect() }
  }
  function rayAt (c, x, y) {
    const rect = canvas.getBoundingClientRect()
    const u = ((x - rect.left) / rect.width) * 2 - 1
    const v = 1 - ((y - rect.top) / rect.height) * 2
    return { o: c.pos, d: norm([0, 1, 2].map(i => c.fwd[i] + u * c.tanHalf * c.aspect * c.right[i] + ((c.shift || 0) + v * c.tanHalf) * c.up[i])) }
  }

  // ---- pointer. Front: drag pushes the lava along the ray under the pointer (pilot two's cut) and
  // carries it with the drag, right (or control) drag heats. Peek: drag orbits, shift drag cuts,
  // the wheel zooms.
  const tool = { mode: null, x: 0, y: 0, vel: [0, 0, 0], t: 0 }
  // the pointer over the canvas with no button down (Calm merge splits the lava ahead of it)
  const hover = { on: false, x: 0, y: 0, vel: [0, 0, 0], t: 0 }
  canvas.addEventListener('contextmenu', e => e.preventDefault())
  canvas.addEventListener('pointerdown', e => {
    try { canvas.setPointerCapture(e.pointerId) } catch (err) {}
    const heat = e.button === 2 || e.ctrlKey || e.altKey
    tool.mode = opts.peek ? (e.shiftKey ? 'push' : heat ? 'heat' : 'orbit') : heat ? 'heat' : 'push'
    tool.x = e.clientX; tool.y = e.clientY; tool.vel = [0, 0, 0]; tool.t = performance.now()
  })
  // a drag's (or a hover's) velocity at the container's middle depth, in lava time
  function dragVel (dx, dy, dtMs) {
    const c = camera()
    const mid = geo.kind === 'cylinder' ? geo.dist : geo.L + geo.depth / 2
    const k = mid * 2 * c.tanHalf / canvas.getBoundingClientRect().height
    const dt = Math.max(1e-3, dtMs / 1000)
    return add(c.right.map(x => x * dx * k), c.up, -dy * k).map(x => x / dt / Math.max(0.05, opts.pace))
  }
  canvas.addEventListener('pointermove', e => {
    if (!tool.mode && e.pointerType === 'mouse') {
      const now = performance.now()
      if (hover.on) { const v = dragVel(e.clientX - hover.x, e.clientY - hover.y, now - hover.t); hover.vel = hover.vel.map((a, i) => a * 0.5 + v[i] * 0.5) }
      Object.assign(hover, { on: true, x: e.clientX, y: e.clientY, t: now })
    }
    if (!tool.mode) return
    const dx = e.clientX - tool.x
    const dy = e.clientY - tool.y
    const now = performance.now()
    if (tool.mode === 'orbit') {
      orbitCam.yaw -= dx * 0.008
      orbitCam.pitch = Math.max(-1.5, Math.min(1.5, orbitCam.pitch + dy * 0.006))
    } else {
      const v = dragVel(dx, dy, now - tool.t)
      tool.vel = tool.vel.map((a, i) => a * 0.5 + v[i] * 0.5)
    }
    tool.x = e.clientX; tool.y = e.clientY; tool.t = now
  })
  const lift = () => { tool.mode = null }
  canvas.addEventListener('pointerup', lift)
  canvas.addEventListener('pointercancel', lift)
  canvas.addEventListener('pointerleave', () => { hover.on = false })
  canvas.addEventListener('wheel', e => {
    if (!opts.peek) return
    e.preventDefault()
    orbitCam.dist *= Math.exp(e.deltaY * 0.0012)
  }, { passive: false })
  // Calm merge's reach round a touch (sim.js calmCells): Calm reach of its radius, and its speed (on
  // the screen, in wall seconds) times Calm lead ahead, so the lava is split before the pointer lands
  const reachOf = (v, radius) => radius * opts.calmReach + Math.hypot(...v) * opts.pace * opts.calmLead
  function touches (c) {
    const radius = geo.refH * opts.touch
    if (!tool.mode || tool.mode === 'orbit') {
      if (!hover.on || !opts.calm || opts.sim !== 'flip') return []
      const r = rayAt(c, hover.x, hover.y)
      const v = hover.vel.map(v => Math.max(-3000, Math.min(3000, v)))
      hover.vel = hover.vel.map(v => v * 0.8)
      return [{ o: r.o, d: r.d, v, radius, mode: 0, strength: 0, reach: reachOf(v, radius) }]
    }
    const r = rayAt(c, tool.x, tool.y)
    const t = { o: r.o, d: r.d, v: tool.vel.map(v => Math.max(-3000, Math.min(3000, v))), radius, mode: tool.mode === 'push' ? 1 : 2, strength: 1 }
    t.reach = reachOf(t.v, radius)
    tool.vel = tool.vel.map(v => v * 0.8)
    return [t]
  }

  // ---- panel (H hides it, and the readout, for a clean view)
  addEventListener('keydown', e => { if (e.code === 'KeyH' && !e.metaKey && !e.ctrlKey && !(e.target.closest && e.target.closest('#panel'))) document.body.classList.toggle('clean') })
  const panel = document.querySelector('#panel')
  panel.addEventListener('change', e => { if (e.target.tagName === 'SELECT') e.target.blur() })
  panel.addEventListener('click', e => { const b = e.target.closest('button'); if (b) b.blur() })
  const readout = document.querySelector('#readout')
  const controls = {}
  // Every control: its row, a way to show opts' value again (set), and where it applies (when, read by
  // showMode: a row that does nothing in the mode the lamp is in is hidden, and a group with nothing
  // left in it hides its heading). A hidden row's setting still comes from the link and goes into Share.
  function register (key, row, set, when) { controls[key] = { row, set, when } }
  function select (label, key, choices, onChange, title, when) {
    const row = document.createElement('label')
    row.className = 'row'
    if (title) row.title = title
    const name = document.createElement('span')
    name.textContent = label
    const s = document.createElement('select')
    s.autocomplete = 'off'
    for (const [value, text] of choices) {
      const o = document.createElement('option')
      o.value = String(value); o.textContent = text
      if (String(value) === String(opts[key])) o.selected = true
      s.append(o)
    }
    s.addEventListener('change', () => { opts[key] = typeof opts[key] === 'number' ? Number(s.value) : typeof opts[key] === 'boolean' ? s.value === 'true' : s.value; onChange && onChange() })
    row.append(name, s)
    panel.append(row)
    register(key, row, () => { s.value = String(opts[key]) }, when)
    return row
  }
  function slider (label, key, min, max, stepSize, onChange, title, when) {
    const row = document.createElement('label')
    row.className = 'row'
    if (title) row.title = title
    const name = document.createElement('span')
    name.textContent = label
    const out = document.createElement('output')
    const r = document.createElement('input')
    Object.assign(r, { autocomplete: 'off', type: 'range', min, max, step: stepSize, value: opts[key] })
    const show = () => { out.textContent = Number(opts[key]).toFixed(stepSize < 0.01 ? 3 : stepSize < 0.1 ? 2 : stepSize < 1 ? 1 : 0) }
    r.addEventListener('input', () => { opts[key] = Number(r.value); show(); if (onChange) showScene() })
    if (onChange) r.addEventListener('change', onChange)
    show()
    row.append(name, r, out)
    panel.append(row)
    register(key, row, () => { r.value = opts[key]; show() }, when)
    return row
  }
  function toggle (label, key, onChange, title, when) {
    const b = document.createElement('button')
    b.textContent = label
    if (title) b.title = title
    const show = () => { b.className = opts[key] ? 'on' : '' }
    b.addEventListener('click', () => { opts[key] = !opts[key]; show(); onChange && onChange() })
    show()
    register(key, b, show, when)
    return b
  }
  function buttons (...list) {
    const row = document.createElement('div')
    row.className = 'modes'
    row.append(...list)
    panel.append(row)
    return row
  }
  // The panel folds (Robert: "please make the settings groups collapsible, tehy're getting unwieldy
  // and hard to use", "would also be nice to be able to close the settings"): a click on a heading
  // folds its group, a shift click folds or opens them all, the x closes the panel and Settings
  // opens it again. What is folded is remembered in this browser; the lamp runs the same without it.
  // Folding is a class, not style.display, so it never fights the rows that show by mode.
  // FOLDED_FIRST: groups folded until opened, but only in a browser whose saved panel has never seen
  // them (seen: every heading there was when it was last saved), so a group opened stays open
  const FOLDED_FIRST = ['Advanced']
  const kept = (() => { try { return JSON.parse(localStorage.getItem('tank3d-panel')) || {} } catch { return {} } })()
  const shut = new Set(kept.shut || [])
  const seen = new Set(kept.seen || [])
  for (const name of FOLDED_FIRST) if (!seen.has(name)) shut.add(name)
  const headings = {}
  const keep = () => { try { localStorage.setItem('tank3d-panel', JSON.stringify({ shut: [...shut], seen: [...new Set([...seen, ...Object.keys(headings)])], closed: document.body.classList.contains('nopanel') })) } catch {} }
  function fold () {
    let folded = false
    for (const el of panel.children) {
      if (el.classList.contains('head')) { folded = shut.has(el.textContent); el.classList.toggle('shut', folded) } else if (!el.classList.contains('shutPanel')) el.classList.toggle('folded', folded)
    }
  }
  new MutationObserver(fold).observe(panel, { childList: true })
  const closePanel = on => { document.body.classList.toggle('nopanel', on); keep() }
  const shutPanel = document.createElement('button')
  shutPanel.className = 'shutPanel'; shutPanel.textContent = '×'; shutPanel.title = 'Close the settings (Settings, top right, opens them again; H hides everything)'
  shutPanel.addEventListener('click', () => closePanel(true))
  panel.append(shutPanel)
  const openPanel = document.createElement('button')
  openPanel.id = 'openPanel'; openPanel.textContent = 'Settings'
  openPanel.addEventListener('click', () => closePanel(false))
  document.body.append(openPanel)
  if (kept.closed) document.body.classList.add('nopanel')
  const heading = text => {
    const h = document.createElement('div'); h.className = 'head'; h.textContent = text; h.title = 'Click to fold this group, shift click for all'
    h.addEventListener('click', e => {
      const names = e.shiftKey ? [...panel.querySelectorAll('.head')].map(x => x.textContent) : [text]
      const to = !shut.has(text)
      for (const n of names) to ? shut.add(n) : shut.delete(n)
      keep(); fold()
    })
    panel.append(h)
    headings[text] = h
  }

  // ---- the rows, in the order Robert tunes: what fires and how often, how hot, how the lava moves,
  // the cells, the look, quality, the container, then Advanced (settled speed experiments and
  // debugging, folded). On top, unfolded, the three modes that decide which rows apply, and the buttons.
  const tank = () => opts.container !== 'cylinder'
  const cyl = () => opts.container === 'cylinder'
  const hx = () => opts.floor === 'honeycomb'
  const pots = () => opts.floor !== 'honeycomb'
  const flip = () => opts.sim === 'flip'
  const groupsFiring = () => pots() && opts.firing === 'groups'
  select('Shape', 'container', [['tank', 'Tank'], ['cylinder', 'Cylinder']], () => { rebuild(); showMode() }, 'The container: a glass tank behind the screen, or a cylinder seen from outside and turning (?container=)')
  select('Floor', 'floor', [['honeycomb', 'Honeycomb'], ['pots', 'Pots and bottles']], () => { rebuild(); showMode() }, 'The floor and the ceiling: the heating and the cooling honeycomb, every cell a well holding its own lava, lit alone or in clusters; or the pots and bottles as before (?floor=pots)')
  select('Sim', 'sim', [['relax', 'Relax'], ['flip', 'FLIP N RELAX']], () => showMode(), 'Relax: every particle relaxed, as the 2D lamp. FLIP N RELAX: a grid moves the bulk and the surface band relaxes, cheaper with many particles; its own knobs show in their group (?sim=flip)')
  // the Particles view (dots.js), its rows shown only with dots; V cycles it
  const dotted = () => opts.view !== 'lava'
  const VIEWS = [['lava', 'Lava'], ['dots', 'Dots'], ['both', 'Both']]
  const viewChanged = () => { dots.mark(); showMode() }
  select('View', 'view', VIEWS, viewChanged, 'Lava: the metaballs. Dots: every particle of the sim one dot, no lava surface (the field is not built, so it is cheaper). Both: the dots over the lava, dimmed. V cycles it (?view=lava, dots, both)')
  select('Dot colour', 'dotColour', [['temperature', 'Temperature'], ['kind', 'Kind'], ['speed', 'Speed'], ['origin', 'Origin']], viewChanged, 'Temperature: the theme\'s gradient, a dark dot lifted and rimmed so cold lava shows on a dark background. Kind: orange the pool (FLIP N RELAX: its band), blue the bulk, grey lava in a cell, yellow in a lit cell, cyan in a chilled ceiling cell, green merged. Speed: its move over the last step, slate still to white at Speed full. Origin: its height when the view was chosen or Mark pressed, 8 bands of the free lava\'s height then from blue at the bottom to magenta at the top, grey in a cell (?dotColour=)', dotted)
  slider('Dot size', 'dotSize', 1, 16, 0.5, null, 'Each dot\'s diameter in pixels at the container\'s middle, larger nearer and smaller farther (?dotSize=)', dotted)
  slider('Speed full', 'dotSpeed', 0.02, 1, 0.01, null, 'Dot colour Speed: a move of this many spacings in a step is the top of the ramp (?dotSpeed=)', () => dotted() && opts.dotColour === 'speed')
  slider('Slice', 'slice', 0, 1, 0.01, showMode, 'Draw only the dots within this share of the depth around Slice at, to see inside the lava; 0 draws them all. The tank\'s slice faces the glass, the cylinder\'s goes through the axis facing the camera (?slice=)', dotted)
  slider('Slice at', 'sliceAt', 0, 1, 0.01, null, 'Where the slice is, a share of the depth from the front glass (the cylinder: across it, 0.5 through the axis) (?sliceAt=)', () => dotted() && opts.slice > 0)
  const markB = document.createElement('button')
  markB.textContent = 'Mark'
  markB.title = 'Dot colour Origin: colour every particle by its height now, so its layers can be followed as they move'
  markB.addEventListener('click', () => dots.mark())
  register('_mark', markB, () => {}, () => dotted() && opts.dotColour === 'origin')
  buttons(markB)
  addEventListener('keydown', e => {
    if (e.code !== 'KeyV' || e.metaKey || e.ctrlKey || (e.target.closest && e.target.closest('#panel'))) return
    opts.view = VIEWS[(VIEWS.findIndex(v => v[0] === opts.view) + 1) % VIEWS.length][0]
    controls.view.set(); viewChanged()
  })
  const countRow = document.createElement('div')
  countRow.className = 'count'
  panel.append(countRow)
  const reset = document.createElement('button')
  reset.textContent = 'Reset'
  reset.title = 'Start the lava over (the same settings)'
  reset.addEventListener('click', rebuild)
  // Share (Robert: "we need the share settings button so I can give you links"): every setting that
  // differs from its default, as the ?name=value link the page already reads; copied, and put in the
  // address bar so the tab's history keeps it. The names starting with _ are notes for the reader
  // (particles, pixels, fps) and are ignored on load. Auto is always stated, since a bare
  // ?resolution= turns it off
  function shareLink () {
    const q = new URLSearchParams()
    for (const k of Object.keys(defaults)) {
      if (k === 'paused' || (k !== 'auto' && opts[k] === defaults[k])) continue
      if (k === 'theme' && !themes.some(t => t.name === opts.theme)) continue
      q.set(k, typeof defaults[k] === 'boolean' ? (opts[k] ? '1' : '0') : String(opts[k]))
    }
    q.set('_particles', String(sim.n)); q.set('_px', canvas.width + 'x' + canvas.height); q.set('_fps', auto.fps.toFixed(0))
    return location.origin + location.pathname + '?' + q
  }
  const share = document.createElement('button')
  share.textContent = 'Share'
  share.title = 'Copy a link to these settings (every setting that is not at its default), and put it in the address bar'
  share.addEventListener('click', () => {
    const link = shareLink()
    history.replaceState(null, '', link)
    const said = t => { share.textContent = t; setTimeout(() => { share.textContent = 'Share' }, 1500) }
    navigator.clipboard.writeText(link).then(() => said('Copied'), () => said('In the address bar'))
  })
  buttons(toggle('Peek', 'peek', () => { if (opts.peek) framePeek(); attachField(); showMode() }, 'Orbit outside the container to see its shape and the cells (drag orbits, wheel zooms, shift drag cuts)'), toggle('Pause', 'paused', null, 'Hold the lava still (the picture keeps drawing)'), reset, share)

  heading('Firing')
  select('Pattern', 'pattern', PATTERNS, null, 'Which cells fire, in what order (?pattern=): random, a cell at random with its cluster; spiral, along a spiral out from the middle and back, so the globs rise as a trail; ring, the rings round the middle outward; wave, the columns across the floor left to right and back; chase, round the rim; off, none (window.tank3d.sim.fire alone). Fire rate sets how often, for every pattern', hx)
  slider('Fire rate', 'fireRate', 0, 60, 0.5, null, 'Firings a minute, every pattern: up, more globs. A cell still lit is left out of a firing, so past about one firing a Burn the clusters crowd each other and add less (?fireRate=)', hx)
  slider('Cluster', 'cluster', 1, 19, 1, null, 'Cells lit together: a cell and its nearest neighbours, 1, 3 (three at a corner), 7 (a ring round it), 19 (two rings): up, bigger globs (?cluster=)', hx)
  select('Firing', 'firing', [['groups', 'Groups'], ['clocks', 'Clocks (each pot)']], showMode, 'Pots: groups, a pot and its neighbours lit together, Groups a Period; or clocks, each pot on its own clock, Pulses a Period (?firing=)', pots)
  slider('Period', 'period', 2, 60, 1, null, 'Pots: the seconds Groups, Drops and Pulses are counted over (the 2D lamp\'s Heat): up, everything fires less often (?period=)', pots)
  slider('Groups', 'groups', 0, 12, 0.25, null, 'Pots: floor groups fired a Period: up, more globs (?groups=)', groupsFiring)
  slider('Spread', 'spread', 0, 4, 0.05, null, 'Pots: a group\'s reach, the deviation of its normal in grid cells (Noise: about a pot\'s distance from its neighbour): up, bigger groups (?spread=)', groupsFiring)
  slider('Cap', 'cap', 1, 30, 1, null, 'Pots: the most pots in a group (?cap=)', groupsFiring)
  slider('Pulses', 'pulses', 0, 16, 0.25, null, 'Pots, clocks: lightings a Period, shared by the pots: up, more firings (?pulses=)', () => pots() && opts.firing === 'clocks')
  slider('Burn', 'duration', 1, 40, 1, null, 'How long a firing heats, seconds, its heat a sine over the time (at Vary 0 two thirds of this, at Vary 1 drawn from a third of it to all of it): up, hotter and bigger globs and more cells lit at once (?duration=)')
  slider('Vary', 'vary', 0, 1, 0.05, null, 'How much each firing\'s heat and burn are drawn at random: 0 each the same, so the same glob every time; 1 as the pots drew them (?vary=)', hx)
  slider('Chill rate', 'chillRate', 0, 60, 0.5, null, 'The cooling honeycomb: ceiling clusters chilled a minute, at random: up, more cold drops falling (?chillRate=)', hx)
  slider('Chill cluster', 'chillCluster', 1, 19, 1, null, 'The cooling honeycomb: ceiling cells chilled together (as Cluster): up, bigger drops (?chillCluster=)', hx)
  slider('Drops', 'drops', 0, 12, 0.25, null, 'Pots: ceiling groups chilled a Period (?drops=)', groupsFiring)
  slider('Chill', 'chill', 0, 4, 0.05, null, 'A chilling\'s strength, of a firing\'s heat: up, the ceiling\'s lava colder, heavier and quicker to drop (?chill=)', () => hx() || opts.firing === 'groups')

  heading('Heat')
  slider('Heat', 'heat', 0, 4, 0.05, null, 'All the heat put in: lit cells, the floor, a right drag. Up, hotter lava, globs leave sooner and bigger. The same at any Grain (it is scaled with the height in particles, as what floats is) (?heat=)')
  slider('Cooling', 'cooling', 0, 3, 0.05, null, 'How fast the lava loses its heat: up, globs fall back sooner and the pool stays cold (?cooling=)')
  slider('Conduct', 'conduction', 0, 0.3, 0.005, null, 'Heat shared between neighbouring lava a step: up, a glob\'s heat spreads into the pool round it, softer edges between hot and cold (?conduction=)')
  slider('Heat reach', 'cellReach', 0.25, 2, 0.05, null, 'How far up into the pool a lit cell\'s heat reaches, of a cell: up, more of the pool goes with the cells\' own lava, bigger globs; down, the glob is more nearly the cells\' own (at 0.5 a lone cell threw nothing) (?cellReach=)', hx)

  heading('Lava')
  slider('Gravity', 'gravity', 0.3, 2, 0.05, null, 'Up: cold lava sinks faster and it takes more heat to float (the temperature that floats goes up with it) (?gravity=)')
  slider('Viscosity', 'viscosity', 0, 100, 1, null, 'Up: thicker, slower, smoother lava; down, runnier and splashier (?viscosity=)')
  slider('Inertia', 'wobble', 0, 2, 0.01, null, 'Up: the lava keeps its motion longer, wobbles and overshoots; 0 it moves only as the heat says (?wobble=)')
  slider('Kick', 'kick', 0, 12, 0.1, null, 'The surface particles\' pull toward their neighbours, a surface tension: up, rounder blobs and beads (?kick=)')
  slider('Skin', 'kickSkin', 0.5, 3, 0.05, null, 'Which lava takes the Kick, by how crowded it is against the mean: 0.9, its surface only, so the Kick still rounds blobs and beads but hot lava threads up through cold, gathers at the top of the pool and pinches off; up toward 3, the inside too (3 is every particle, as before), and the pool holds a heated cell\'s lava down until the whole mass floats and lifts as a slab (?kickSkin=)')
  slider('Glass', 'glass', 0, 3, 0.05, null, 'The glass\'s push on the lava next to it: up, the lava kept off the glass; 0 the clamp alone (?glass=)')
  slider('Speed', 'pace', 0, 2, 0.05, null, 'Lava time against wall time: up, everything runs faster (more steps a frame, more GPU) (?pace=)')
  slider('Touch', 'touch', 0.02, 0.25, 0.005, null, 'The pointer\'s reach, of the height: up, a drag pushes or heats a wider column (?touch=)')
  slider('Pool', 'pool', 0.02, 0.5, 0.01, rebuild, 'Lava on the floor at the start, of the height (the cylinder: its frustum under the screen full, then this much more); starts the lava over (?pool=)')

  heading('FLIP N RELAX')
  slider('Band', 'band', 0.25, 3, 0.25, null, 'The surface band, in grid cells (2.45 spacings each): a particle is bulk (moved by the grid) only when the lava is full this far round it; the rest relax as in Relax. Up: more relaxed, a finer surface, slower (?band=)', flip)
  slider('FLIP', 'flip', 0, 1, 0.01, null, 'The bulk\'s FLIP share: up, each particle keeps its own velocity (lively, splashy); 0 takes the grid\'s (PIC, thick and calm) (?flip=)', flip)
  slider('Iterations', 'iters', 0, 80, 1, null, 'Pressure sweeps a step: up, the bulk holds its volume better (stiffer); down, cheaper and squashier (?iters=)', flip)
  slider('Packing', 'packing', 0, 2, 0.01, null, 'The share of a cell\'s crowding the grid pushes out a step, holding the bulk at Relax\'s packing: up, firmer bulk (?packing=)', flip)
  select('Pull', 'suck', [[true, 'both ways'], [false, 'out only']], null, 'Packing both ways (a thin cell pulled back together too) or only out of a crowded one (?suck=0 out only)', flip)
  slider('Band near', 'bandNear', 0.25, 2, 0.05, null, 'The band\'s near pressure, of Relax\'s: up, a stickier surface that beads more (?bandNear=)', flip)

  heading('Cells')
  slider('Cell size', 'cellSize', 3, 24, 0.5, rebuild, 'A cell across its flats, in hundredths of the screen\'s height (Grain 100\'s spacings): up, bigger cells, fewer of them, bigger globs. The same at any Grain (?cellSize=)', hx)
  slider('Cell depth', 'cellDepth', 1, 30, 0.5, rebuild, 'How deep each cell goes under the floor (and up over the ceiling), in hundredths of the height: up, more lava in reserve in each cell (?cellDepth=)', hx)
  slider('Cell wall', 'cellWall', 0, 4, 0.25, rebuild, 'The walls between cells, thick in hundredths of the height: up, thicker walls, less lava a cell (?cellWall=)', hx)
  slider('Rise', 'rise', 0, 1, 0.05, rebuild, 'The lamp profile: the honeycombs this share of the taper in from the frustums\' ends; 1 at the straight part (the frustums out of the sim, the cheap one); 0 at the ends, the frustums full of lava (?rise=)', () => hx() && cyl() && opts.taper > 0)
  buttons(toggle('Show cells', 'cellView', null, 'Peek: the cells\' walls drawn over the lava at the floor and the ceiling, a lit cell glowing (?cellView=0 off)', () => hx() && opts.peek))
  heading('Pots')
  select('Layout', 'layout', [['noise', 'Noise'], ['grid', 'Grid'], ['random', 'Random (first)']], () => { rebuild(); showMode() }, 'How the pots and bottles are laid out: blue noise, a grid, or the first random layout (?layout=)', pots)
  slider('Pots', 'count', 1, 80, 1, rebuild, 'Pots over the floor (and bottles over the ceiling); fewer are placed when they no longer fit (?count=)', () => pots() && opts.layout === 'noise')
  slider('Evenness', 'evenness', 1, 30, 1, rebuild, 'Places tried for each pot, the one farthest from its neighbours kept: 1 plain random (clumps and holes), up evener (?evenness=)', () => pots() && opts.layout === 'noise')
  slider('Min gap', 'minGap', 0, 6, 0.25, rebuild, 'The least room between two pots, in particle spacings (0: they may touch) (?minGap=)', () => pots() && opts.layout === 'noise')
  slider('Turn', 'turn', 0, 180, 5, rebuild, 'The most a pot is turned about the vertical either way, degrees (?turn=)', () => pots() && opts.layout === 'noise')
  slider('Grid x', 'cols', 1, 24, 1, rebuild, 'Pots across the floor (and bottles across the ceiling) (?cols=)', () => pots() && opts.layout === 'grid')
  slider('Grid z', 'rows', 1, 6, 1, rebuild, 'Rows of pots in depth; a pot stays in its row, so rows overlap on screen but never touch (?rows=)', () => pots() && opts.layout === 'grid')
  slider('Jitter', 'jitter', 0, 1, 0.05, rebuild, 'How far a pot moves in the room its cell leaves it (0 the middle) (?jitter=)', () => pots() && opts.layout === 'grid')
  slider('Pot lava', 'potLava', 100, 3000, 50, rebuild, 'What every pot and bottle holds, in particles (each form scaled to it) (?potLava=)', () => pots() && opts.layout !== 'random')
  buttons(toggle('Round', 'round', rebuild, 'Pots and bottles revolved round instead of extruded (?round=1)', pots))

  heading('Look')
  select('Theme', 'theme', themeList.map(t => [t.name, t.name]), applyBg, 'The colours: the lava\'s from cold to hot, and the background (?theme=)')
  slider('Depth shade', 'depthShade', 0, 0.6, 0.01, null, 'Lava farther back drawn darker: up, more depth (?depthShade=)')
  slider('Diffuse', 'diffuse', 0, 1, 0.01, null, 'The light\'s shading across the surface: up, more modelled, 0 flat colour (?diffuse=)')
  slider('Smooth', 'blur', 0, 8, 0.1, null, 'The field the surface is shaded from, blurred, in particle spacings: up, the particles\' bumps no longer show in the light (the shape is not blurred) (?blur=)')
  slider('Blend', 'blend', 0, 12, 0.1, null, 'The heat colour blurred, in particle spacings, never less than Smooth: up, hot and cold run together more (?blend=)')
  slider('Droplets', 'beads', 0, 2, 0.05, null, 'A lone particle drawn as a bead this many spacings across, a few together a little more: up, bigger droplets; 0 under four or five particles nothing is drawn (?beads=)')
  slider('Necks', 'necks', 0, 3, 0.05, () => showMode(), 'Stretched lava drawn as thick as it is: a particle with few neighbours (a neck, a thread, a thin sheet, a small piece) weighs up to 1 + this much more in the drawn field, so a neck thins smoothly to the pinch instead of fading to a hairline and flickering before it snaps. Up, thicker threads; 0 off, as before. Flat surfaces and lone droplets are not changed (?necks=)')
  slider('Neck size', 'neckSize', 8, 48, 1, null, 'Necks: the neighbours (lava within the sim\'s reach of 2.45 spacings) under which a particle counts as thin; the weight is full at a quarter of it. Up, thicker structures count too (a flat surface has 32 to 48, a blob\'s rim from about 24): past about 36 the rims of blobs swell (?neckSize=)', () => opts.necks > 0)

  heading('Quality')
  slider('Grain', 'grain', 40, 160, 1, () => { byHand('grain'); rebuild() }, 'Particles across the screen\'s height: up, finer lava and many more particles (Grain cubed), slower; the lamp moves the same (cells and heat follow it). Starts the lava over (?grain=)')
  slider('Resolution', 'resolution', 0.25, 1, 0.05, () => byHand('resolution'), 'The lava drawn at this share of the screen\'s pixels, then scaled up: 0.5 is a quarter of the pixels and about a quarter of the march (?resolution=)')
  select('Detail', 'detail', [[1, 'coarse'], [1.5, 'medium'], [2, 'fine']], () => { byHand('detail'); attachField() }, 'The drawn field\'s voxels a spacing: finer, sharper small features, slower (?detail=)')
  select('Upscale', 'upscale', [[0, 'bilinear'], [1, 'cubic'], [2, 'smooth edges']], null, 'How the lava drawn under Resolution 1 is scaled up: smooth edges (FXAA on the small image) hides the stairs best (?upscale=)', () => opts.resolution < 1)
  select('Anti-alias', 'aa', [[0, 'off'], [1, 'edges'], [2, 'supersampled'], [3, 'FXAA']], null, 'The lava\'s edges: edges (each edge pixel\'s coverage, about free), supersampled (no smoother, a millisecond more), FXAA (softer), off (stairs) (?aa=)')
  slider('Target', 'target', 15, 120, 1, null, 'Auto quality\'s frame rate, frames a second (?target=)', () => opts.auto)
  buttons(toggle('Auto quality', 'auto', () => { autoOn(); showMode() }, 'Hold Target fps: Resolution down first, then Detail, then Grain (a Grain change starts the lava again, so it is rare); up again when there is room. Moving Resolution, Detail or Grain by hand turns it off'))
  const autoLine = document.createElement('div')
  autoLine.className = 'count'
  panel.append(autoLine)

  heading('Container')
  slider('Depth z', 'depth', 0.03, 1, 0.01, rebuild, 'The tank\'s depth (z) as a share of the screen\'s height: up, room for lava side by side in depth (?depth=)', tank)
  slider('Eye height', 'eye', 0, 1, 0.05, rebuild, 'The camera\'s height, of the screen\'s: 0.5 centred; lower, the view\'s bottom flattens (0: level, so in Fit no lava hides under the view) and the top steepens (?eye=)', tank)
  slider('FOV', 'fov', 20, 60, 1, rebuild, 'Vertical field of view, degrees: up, more perspective (the near glass always fills the screen) (?fov=)', tank)
  slider('Cylinder FOV', 'cylFov', 10, 60, 1, rebuild, 'The cylinder\'s field of view, degrees: down, the camera farther back and the near lava less magnified against the far (?cylFov=)', cyl)
  slider('Spin rpm', 'spin', 0, 6, 0.05, null, 'The cylinder\'s turn, revolutions a minute (the camera goes round, the lava does not) (?spin=)', cyl)
  slider('Room', 'room', 0.6, 2, 0.05, rebuild, 'The cylinder\'s size in particles, times today\'s, the camera as far back again: up, the cells a smaller share of it, Room cubed times the particles (?room=)', cyl)
  slider('Taper height', 'taper', 0, 0.6, 0.01, rebuild, 'The lamp profile\'s frustums under and over the screen, each this share of the diameter tall (out of the front view, Peek shows them); 0 the plain cylinder (?taper=)', cyl)
  slider('Taper end', 'taperEnd', 0.2, 1, 0.01, rebuild, 'The floor\'s and the ceiling\'s width at the frustums\' ends, of the diameter (?taperEnd=)', () => cyl() && opts.taper > 0)
  slider('Seed', 'seed', 1, 999, 1, rebuild, 'The lava\'s start and the random draws (which cells fire; the pots\' layout) (?seed=)')
  const reroll = document.createElement('button')
  reroll.textContent = 'Reroll'
  reroll.title = 'A new Seed: a new start, new random firings (new pots and bottles)'
  reroll.addEventListener('click', () => { opts.seed = 1 + Math.floor(Math.random() * 999); controls.seed.set(); rebuild() })
  buttons(toggle('Fit to view', 'fit', rebuild, 'The tank as the view\'s truncated pyramid, so no lava hides outside the view (?fit=0 off)', tank), reroll)

  heading('Advanced')
  select('Normals', 'smooth', [[0, 'central'], [1, 'cubic']], null, 'The surface normal: cubic (the B-spline, smooth light), or central differences, which striped (?smooth=0)')
  select('Round droplets', 'roundDrops', [[0, 'off'], [1, 'on']], null, 'Small droplets cut from the cubic field, round; off, the trilinear field\'s diamonds and slivers (?roundDrops=0)')
  slider('Blob size', 'blob', 1, 3, 0.05, null, 'How far each particle\'s blob reaches in the drawn field (normalised, so the surface hardly moves: 1 to 3 changed 0.4% of the pixels): up, the particles\' bumps a little smoother (?blob=)')
  slider('Cell bulk', 'potBulk', 0, 4, 0.25, null, 'FLIP N RELAX, speed: the lava this many grid cells down in the cells (or the pots) may be bulk too, which is cheaper; 0 every cell\'s lava relaxes. Little to see: 0 to 1 moved 1.5k of 34k particles from band to bulk at Grain 60, 1 to 4 none (?potBulk=)', flip)
  select('Band by', 'bandBy', [['reach', 'reach'], ['cell', 'cell']], null, 'FLIP N RELAX: the band measured from the particle (reach, fractions of Band too) or from its cell (whole cells) (?bandBy=cell)', flip)
  select('Merge', 'merge', [[false, 'off'], [true, 'on']], null, 'FLIP N RELAX: the deep bulk merged Ratio particles to one, split back near the band (variable size particles; ?merge=1)', flip)
  const merging = () => flip() && opts.merge
  select('Ratio', 'mergeRatio', [[2, '2 to 1'], [4, '4 to 1'], [8, '8 to 1']], null, 'Merge: particles merged to one (?mergeRatio=)', merging)
  slider('Merge depth', 'mergeDepth', 0, 4, 1, null, 'Merge: particles merge this many cells and two more from the surface band, and split back at this many; deeper keeps more of the lava full size (?mergeDepth=)', merging)
  slider('Merge heat', 'mergeHeat', 0, 0.5, 0.01, null, 'Merge: only lava this close in temperature (of what floats) merges, so a hot thread keeps its lift (?mergeHeat=)', merging)
  select('Deep tier', 'tier', [[false, 'off'], [true, 'a cell as one']], null, 'Merge: the lava Tier depth cells or more inside the band merged a whole cell (about 17 particles) to one, split back a cell nearer the band (?tier=1)', merging)
  slider('Tier depth', 'tierDepth', 2, 6, 1, null, 'Deep tier: cells from the band where a cell\'s lava merges to one; split back at one less (?tierDepth=)', () => merging() && opts.tier)
  select('Calm merge', 'calm', [[false, 'off'], [true, 'on']], () => showMode(), 'Parked, not for tuning. FLIP N RELAX: the band merged too where the lava is calm, split back ahead of the pointer (?calm=1)', flip)
  const calming = () => flip() && opts.calm
  slider('Calm speed', 'calmSpeed', 0, 10, 0.1, null, 'Calm merge: lava slower than this, spacings a second, merges; twice it splits (?calmSpeed=)', calming)
  slider('Calm shear', 'calmShear', 0, 10, 0.1, null, 'Calm merge: no next cell\'s mean move off this cell\'s by more than this, spacings a second; twice it splits (?calmShear=)', calming)
  slider('Calm thick', 'calmThick', 0, 1, 0.05, null, 'Calm merge: the cells round full by this much on average, so a flat pool top merges and a thread stays fine (?calmThick=)', calming)
  slider('Calm reach', 'calmReach', 0.5, 6, 0.1, null, 'Calm merge: the lava within this many Touch radii of the pointer stays fine (?calmReach=)', calming)
  slider('Calm lead', 'calmLead', 0, 2, 0.05, null, 'Calm merge: the pointer\'s reach grows by its speed times this many seconds (?calmLead=)', calming)
  buttons(
    toggle('Fused', 'walkFuse', null, 'FLIP N RELAX: the band\'s first density summed while its neighbour list is built, one walk fewer a step, the same sums (?walkFuse=0 off)', flip),
    toggle('One walk', 'walkKV', null, 'FLIP N RELAX: the band\'s kick and viscosity in one walk, one fewer a step; the viscosity then sees the velocities from before the kick (?walkKV=1 on)', flip))
  slider('List reach', 'skin', 1, 1.1, 0.01, null, 'FLIP N RELAX: the band\'s neighbour list holds neighbours within this many kernel radii; 1 (was 1.05) about 13% shorter lists (?skin=)', flip)
  slider('Band iterations', 'bandIters', 1, 2, 1, null, 'FLIP N RELAX: the band\'s density relaxation passes a step; 2 is Relax\'s, 1 faster with a softer surface (?bandIters=1)', flip)
  buttons(
    toggle('Sparse field', 'sparse', null, 'The field built only near the lava (85% of the volume is empty water); the same field to the bit (?sparse=0 the old way, for A/B)'),
    toggle('Lean splat', 'leanSplat', null, 'With Sparse field: the splat leaves out an atomic add whose integer share is 0; the same field to the bit (?leanSplat=0 off)', () => opts.sparse),
    toggle('Profile', 'profile', () => { showMode(); showProfile() }, 'GPU time for every pass by name (WebGPU timestamps), the sim per step and the draw per frame, and the CPU side\'s encode and submit, over 120 frames (?profile=1; also window.tank3d.profile()). Off, one frame in four is timed by pass, for Auto quality'))
  slider('Skip levels', 'skipLevels', 1, 3, 1, null, 'The march crosses empty water in blocks of up to 4 voxels (1, the old way), 8 (2) or 16 (3): fewer steps for a ray through nothing; the picture the same (?skipLevels=)')
  select('Profile by', 'profileBy', [['dispatch', 'dispatch'], ['pass', 'pass']], null, 'Profile by dispatch: each dispatch of a lumped pass (the relax pass holds the neighbour list, two densities, two relaxes, two copies) begun as its own pass, so each has a time; by pass: the passes as they are, lumped (?profileBy=pass)', () => opts.profile)
  select('Debug view', 'debug', Object.entries(DEBUG_VIEWS).map(([k, v]) => [k, v[1]]), () => showDebug(), 'Work counters drawn in place of the lava, a GPU pprof of a kind (?debug=steps, total, paths, splat, band or hidden): march steps a pixel by kind, the total, which pixels take Round droplets\' cubic and Anti-alias\'s paths, the splat\'s writes per voxel along the ray, the sim\'s band, bulk and merged particles; hidden pieces, a ring round every small free piece of lava the sim has that the picture does not show (window.tank3d.hiddenScan()). Off: the plain pipelines, nothing counted. Numbers: window.tank3d.debugStats()')
  fold()
  const legend = document.createElement('div')
  Object.assign(legend.style, { position: 'fixed', right: '12px', bottom: '12px', maxWidth: 'min(420px, calc(100vw - 24px))', font: '11px ui-monospace, monospace', color: 'rgba(236, 236, 236, 0.9)', background: 'rgba(0, 0, 0, 0.6)', padding: '6px 8px', borderRadius: '6px', pointerEvents: 'none', display: 'none', whiteSpace: 'normal' })
  document.body.append(legend)
  // the Debug view hidden's rings and its last scan (hiddenScan, drawHidden)
  const hiddenOverlay = { canvas: null, last: null, busy: false, at: 0 }
  function showDebug () {
    const v = DEBUG_VIEWS[opts.debug] || DEBUG_VIEWS.off
    legend.style.display = v[0] || opts.debug === 'hidden' ? '' : 'none'
    legend.style.whiteSpace = 'normal'
    if (hiddenOverlay.canvas || opts.debug === 'hidden') drawHidden(hiddenOverlay.last)
    if (opts.debug === 'hidden' && !hiddenOverlay.last) legend.textContent = 'Debug view: hidden pieces. Scanning once a second (the lamp held for each scan)...'
    if (!v[0]) return
    legend.textContent = 'Debug view: ' + v[2]
    if (v[3]) {
      const bar = document.createElement('div')
      Object.assign(bar.style, { height: '8px', margin: '4px 0 2px', background: 'linear-gradient(90deg, #000, #1a33ff, #00e6ff, #fff21a, #ff260d, #fff)' })
      const ticks = document.createElement('div')
      Object.assign(ticks.style, { display: 'flex', justifyContent: 'space-between' })
      for (let k = 0; k <= 5; k++) { const t = document.createElement('span'); t.textContent = String(Math.round(v[3] * k / 5)) + (k === 5 ? '+' : ''); ticks.append(t) }
      legend.append(bar, ticks)
    }
  }
  showDebug()
  const help = document.querySelector('#help')
  // Each row by its when; a buttons row with none of its buttons shown, and a heading with nothing
  // shown under it, hidden too. Run after anything that changes a mode (the selects, Peek, Auto, a link)
  function showMode () {
    for (const c of Object.values(controls)) c.row.style.display = !c.when || c.when() ? '' : 'none'
    for (const row of panel.querySelectorAll('.modes')) row.style.display = [...row.children].some(b => b.style.display !== 'none') ? '' : 'none'
    let head = null
    let any = false
    const close = () => { if (head) head.style.display = any ? '' : 'none' }
    for (const el of panel.children) {
      if (el.classList.contains('head')) { close(); head = el; any = false } else if (head && el.style.display !== 'none') any = true
    }
    close()
    help.textContent = (opts.peek ? 'Peek: drag orbits, wheel zooms, shift drag cuts, right drag heats' : 'Drag: push the lava, right drag: heat') + ', H hides the panel'
  }
  function showScene () {
    if (!sim) return
    const caps = row => sim.layout.pots.filter(b => b.row === row && b.capacity).map(b => b.capacity)
    const range = a => a.length ? `, holding ${Math.round(Math.min(...a))} to ${Math.round(Math.max(...a))}` : ''
    const g = sim.layout.grid
    if (sim.layout.kind === 'honeycomb') {
      const L = sim.layout
      const cap = list => list.length ? `, ${Math.round(Math.min(...list.map(c => c.capacity)))} to ${Math.round(Math.max(...list.map(c => c.capacity)))} each` : ''
      countRow.textContent = `${sim.n.toLocaleString()} particles, ${sim.potParticles.toLocaleString()} in ${L.nFloor} floor cells${cap(L.floor)}, ${L.nCeil} ceiling cells (${L.floor.filter(c => c.rim).length} on the floor's rim)`
      return
    }
    countRow.textContent = `${sim.n.toLocaleString()} particles, ${sim.potParticles.toLocaleString()} in ${sim.layout.nFloor} floor pots${range(caps(1))}, ${sim.layout.nCeil} ceiling bottles${range(caps(0))}${g ? (g.kind === 'noise' ? `, noise of ${g.count}` : `, grid ${g.cols} by ${g.rows}`) : ''}${sim.layout.dropped ? `, ${sim.layout.dropped} left out (no room)` : ''}`
  }

  function resize () {
    const w = Math.max(1, Math.round(innerWidth))
    const h = Math.max(1, Math.round(innerHeight))
    const before = canvas.width / canvas.height
    canvas.width = w; canvas.height = h
    return Math.abs(w / h - before) > 0.005
  }
  let resizeTimer = 0
  // The view's width follows the window, so the tank does: a new aspect rebuilds it (debounced).
  addEventListener('resize', () => { if (resize()) { clearTimeout(resizeTimer); resizeTimer = setTimeout(rebuild, 300) } })
  resize()
  rebuild()
  showMode()

  // ---- loop
  const fireOpts = () => ({ reach: opts.cellReach, pattern: opts.pattern, rate: opts.fireRate, chillRate: opts.chillRate, cluster: opts.cluster, chillCluster: opts.chillCluster, vary: opts.vary, mode: opts.firing, heatSpots: opts.period, elementLife: opts.duration, elementRate: opts.pulses, groups: opts.groups, drops: opts.drops, spread: opts.spread, cap: opts.cap, chill: opts.chill })
  const simOpts = () => ({ heat: opts.heat, cooling: opts.cooling, gravity: opts.gravity, viscosity: opts.viscosity, wobble: opts.wobble, kick: opts.kick, kickSkin: opts.kickSkin, conduction: opts.conduction, near: opts.near, glass: opts.glass, fire: fireOpts(), hybrid: { on: opts.sim === 'flip', band: opts.band, flip: opts.flip, iters: opts.iters, packing: opts.packing, suck: opts.suck, bandNear: opts.bandNear, fast: opts.fastGrid, bandBy: opts.bandBy, potBulk: opts.potBulk, merge: opts.merge, ratio: opts.mergeRatio, mergeDepth: opts.mergeDepth, mergeHeat: opts.mergeHeat, tier: opts.tier, tierDepth: opts.tierDepth, calm: opts.calm, calmSpeed: opts.calmSpeed, calmShear: opts.calmShear, calmThick: opts.calmThick, walkFuse: opts.walkFuse, walkKV: opts.walkKV, skin: opts.skin, bandIters: opts.bandIters } })
  const debugView = () => (DEBUG_VIEWS[opts.debug] || DEBUG_VIEWS.off)[0]
  const fieldLook = (alpha = 1) => ({ blob: opts.blob, alpha, gravity: sim.gravity * opts.gravity, theme: theme(), iso: opts.iso, beads: opts.beads, floor: opts.dropFloor, smooth: opts.blur, blend: opts.blend, debug: debugView(), flip: opts.sim === 'flip', sparse: opts.sparse, leanSplat: opts.leanSplat, neck: opts.necks, neckN: opts.neckSize })
  const screenSize = () => ({ w: canvas.width, h: canvas.height, scale: opts.resolution })
  const viewOpts = () => ({ upscale: opts.upscale, aa: opts.aa, aaWidth: opts.aaWidth, iso: opts.iso, bg: theme().bgColor, wall: opts.wall, spec: opts.spec, rim: opts.rim, diffuse: opts.diffuse, edge: opts.edge, peek: opts.peek, depthShade: opts.depthShade, smooth: opts.smooth, roundDrops: opts.roundDrops, skipLevels: opts.skipLevels, debug: debugView(), debugScale: (DEBUG_VIEWS[opts.debug] || [])[3], honey: honeyView() })
  // Show cells (render.js cellsOver): the lattice, the sim's lines and the lit cells, in Peek
  const honeyView = () => opts.peek && opts.cellView && sim.layout.kind === 'honeycomb' ? { ...sim.layout.honey, lines: sim.geo.lines, lit: sim.litCells() } : null
  let last = performance.now()
  let frame = 0
  let running = true
  let hiddenBusy = false
  let lastHidden = 0
  // The next frame: the display's, or a timer's when the page is not being drawn (a hidden pane, a
  // background tab), so a measurement keeps running; one frame at a time either way. A timer's frame
  // steps the lava and draws nothing: the canvas's texture is only handed out while the page is
  // composited, and asking for it froze the page.
  // Robert: "the current version cuases chrome to completely freeze when I load it". The timer used
  // to race the display every 50 ms even on a visible page, and nothing waited for the GPU: a frame
  // slower than 50 ms queued more work every tick until Chrome's GPU process locked up. Now the timer
  // only runs while the page is hidden, and at most two frames of work are in flight.
  let pending = false
  let inFlight = 0
  function nextFrame () {
    if (pending) return
    pending = true
    const go = (now, timer) => { if (!pending) return; pending = false; tick(now, !timer) }
    requestAnimationFrame(go)
    if (document.visibilityState === 'hidden') setTimeout(() => go(performance.now(), true), 50)
  }
  function tick (now, draw = true) {
    if (!running) return
    if (inFlight >= 2) { setTimeout(() => nextFrame(), 4); return }
    const t0 = performance.now()
    const dtMs = Math.min(100, now - last)
    last = now
    prof.cpu('interval', dtMs)
    if (geo.kind === 'cylinder' && !opts.paused) spinAngle += 2 * Math.PI * opts.spin / 60 * dtMs / 1000
    const c = camera()
    if (!opts.paused) due += opts.pace * dtMs / 1000 * 60
    const steps = Math.min(3, Math.floor(due))
    if (steps === 3) due = Math.min(due, 3)
    due -= steps
    // a new Profile or Profile by starts the rows over (Auto's samples, by pass, are not the profile's)
    const mode = opts.profile ? opts.profileBy : 'off'
    if (mode !== profMode) { prof.clear(); profMode = mode }
    prof.note('steps', steps)
    // timed: every frame with Profile on; with it off, one in AUTO_EVERY by pass for Auto quality, else none
    const timedNow = opts.profile ? prof.begin(opts.profileBy) : opts.auto && frame % AUTO_EVERY === 0 && prof.begin('pass')
    const encoder = device.createCommandEncoder()
    encodeFrame(encoder, steps, c, draw ? ctx.getCurrentTexture().createView() : null, touches(c), timedNow ? prof : null)
    const t1 = performance.now()
    const commands = encoder.finish()
    device.queue.submit([commands])
    const t2 = performance.now()
    if (opts.profile) { prof.cpu('encode', t1 - t0); prof.cpu('submit', t2 - t1) }
    inFlight++
    device.queue.onSubmittedWorkDone().then(() => { inFlight-- }, () => { inFlight-- })
    prof.read(lastTimed)
    lastTimed = null
    frame++
    if (draw) auto.frames++
    if (now - auto.since >= 1000) autoTick(now)
    if (frame % 10 === 0) showReadout()
    // Debug view hidden: a scan a second at most, one at a time
    if (opts.debug === 'hidden' && draw && !hiddenOverlay.busy && now - hiddenOverlay.at > 1000) {
      hiddenOverlay.busy = true
      hiddenScan().then(r => { hiddenOverlay.last = r; drawHidden(r) }, e => console.error('tank3d hidden', e)).finally(() => { hiddenOverlay.busy = false; hiddenOverlay.at = performance.now() })
    }
    if (!hiddenBusy && now - lastHidden > 2000) {
      lastHidden = now
      hiddenBusy = true
      hidden().then(h => { hiddenNow = h }).finally(() => { hiddenBusy = false })
    }
    nextFrame()
  }
  // Render passes alone, for checking Profile's render rows (profile.js RENDER_BEGIN): the loop held, the
  // field built in a submission of its own, then k marches (and upscales) each in its own submission,
  // waited for one at a time (a bounded list), into a texture off screen. how: 'own' (that), 'after'
  // (each march in one submission with a field build before it, as a frame has it), 'batch' (the field
  // then k marches in one submission). Returns { ms, raw }: each pass's time as Profile now takes it,
  // and with the begin stamp as written. Measured on the M3 Pro (141k, 2560x1294 at Resolution 0.5),
  // march ms: own 0.85 to 0.92; after, raw 3.41 to 4.19 (the splat, the field and the march), taken 0.79
  // to 0.92; batch, raw 3.41, 4.46, 5.37, 6.42 (each march from the submission's start), taken 0.85.
  async function aloneTimes ({ k = 3, how = 'own' } = {}) {
    const keep = running
    running = false
    await device.queue.onSubmittedWorkDone()
    const tex = device.createTexture({ size: [canvas.width, canvas.height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT })
    const view = tex.createView()
    const c = camera()
    const look = fieldLook(Math.min(1, due))
    const march = (e, st) => renderer.drawView(e, view, c, viewOpts(), geo, { stamp: (name, r) => st(name, r) }, screenSize())
    const field = (e, st) => renderer.buildField(e, look, st ? { split: false, stamp: name => st(name) } : null)
    const fills = []
    if (how === 'own') { fills.push(e => field(e)); for (let j = 0; j < k; j++) fills.push(march) }
    else if (how === 'after') for (let j = 0; j < k; j++) fills.push((e, st) => { field(e, st); march(e, st) })
    else fills.push((e, st) => { field(e); for (let j = 0; j < k; j++) march(e, st) })
    try { return await prof.alone(fills) } finally {
      tex.destroy()
      if (keep) { running = true; last = performance.now(); nextFrame() }
    }
  }
  // A frame's work: steps of the lava and, with a view to draw to, the field and the march; the
  // profiler's timestamps when it times this frame (prof, else null), resolved at the end.
  let lastTimed = null
  let profMode = null
  // View (dots.js): Dots draws the march for the background, the glass and the cells alone, no field
  const dots = createDots(device, format)
  const dotLook = () => ({ size: opts.dotSize, colour: COLOURS[opts.dotColour] ?? 0, slice: opts.slice, sliceAt: opts.sliceAt, speed: opts.dotSpeed, spacing: SPACING, alpha: Math.min(1, due), gravity: sim.gravity * opts.gravity, theme: theme(), veil: opts.view === 'both' ? 0.6 : 0, flip: opts.sim === 'flip', mid: opts.peek ? orbitCam.dist : geo.kind === 'cylinder' ? geo.dist : geo.L + geo.depth / 2 })
  function encodeFrame (encoder, steps, c, view, list, p) {
    if (p) p.steps(steps)
    for (let k = 0; k < steps; k++) sim.step(encoder, FRAME, simOpts(), list, p)
    if (view && opts.view === 'dots') renderer.drawView(encoder, view, c, { ...viewOpts(), noLava: true }, geo, p, screenSize())
    else if (view) {
      renderer.buildField(encoder, fieldLook(Math.min(1, due)), p)
      // the handicap (for measuring): the draw done again, untimed, before the timed one
      for (let k = 1; k < opts.handicap; k++) { renderer.buildField(encoder, fieldLook(Math.min(1, due))); renderer.drawView(encoder, view, c, viewOpts(), geo, null, screenSize()) }
      renderer.drawView(encoder, view, c, viewOpts(), geo, p, screenSize())
    }
    if (view && opts.view !== 'lava') dots.draw(encoder, view, sim, c, dotLook(), geo, { w: canvas.width, h: canvas.height }, p)
    if (p) lastTimed = p.end(encoder)
  }
  function showReadout () {
    const f = renderer.field
    const interval = prof.mean('cpu/interval', 30) || 16
    const lines = [
      `${sim.n.toLocaleString()} particles, ${geo.describe}`,
      `field ${f.rx}x${f.ry}x${f.rz}, ${canvas.width}x${canvas.height} px, frame ${interval.toFixed(1)} ms (${(1000 / interval).toFixed(0)} fps), ${prof.mean('steps', 60).toFixed(2)} steps a frame, lava time ${sim.time.toFixed(1)} s`
    ]
    if (!canTime) lines.push('no timestamp queries on this adapter: CPU timings only')
    else if (prof.has('sim') || prof.has('draw')) lines.push(`GPU step ${prof.mean('sim', 30).toFixed(2)} ms, draw ${prof.mean('draw', 30).toFixed(2)} ms${opts.profile ? '' : ` (one frame in ${AUTO_EVERY} timed for Auto quality)`}${opts.profile ? '' : ', Profile for every pass'}`)
    else lines.push('GPU timings: Profile off (Profile in Quality, or ?profile=1)')
    lines.push(autoText())
    const h = hiddenNow
    if (h) lines.push(`out of view: ${(100 * h.outShare).toFixed(1)}% of the free lava (${h.out.toLocaleString()} of ${h.free.toLocaleString()}: ${h.below} below, ${h.above} above, ${h.side} at the sides), ${h.pots.toLocaleString()} in the pots`)
    readout.textContent = lines.join('\n')
    showProfile()
  }
  // The profiler's readout (Profile on): every row's mean, median and least over the window, the sim
  // per step, the rest per frame.
  const profileBox = document.querySelector('#profile')
  const PROFILE_WINDOW = 120
  profileBox.title = `GPU time from WebGPU timestamps, ms: mean, median and least over the last ${PROFILE_WINDOW} timed frames. Sim rows are per step (a frame's steps summed, divided by them), the draw's per frame. Timestamps are rounded (Chrome: 100 microseconds unless WebGPU developer features are on in chrome://flags; the first line shows the smallest step seen), so a pass shorter than a step reads 0 or one step: its mean over ${PROFILE_WINDOW} frames is right, its median and least are not. Which rows to trust: the compute rows (sim, draw/splat, draw/field) are each pass's own, and agree with saturated timing. The render rows (draw/march, draw/upscale) are timed from the end of the pass before them, since a render pass's begin stamp is written early (on this M3 Pro it took in the field build, so the march read three times its cost until 2026-11-19): right while every pass before them is timed (Handicap's untimed draws land in the march); window.tank3d.aloneTimes() checks them alone. With the GPU shared with other programs every pass reads long (their work lands between its timestamps): trust the least and ratios in one load. Passes summed should match the span; over it means passes overlapped. By dispatch: each dispatch of a lumped pass is its own pass (an extra pass begin and end each); by pass: today's passes, lumped. Spans: first start to last end, gaps (and other programs' work) included. CPU: this page's JavaScript to encode the frame, and the submit call.`
  function showProfile () {
    profileBox.style.display = opts.profile ? '' : 'none'
    if (!opts.profile) return
    const st = prof.stats(PROFILE_WINDOW)
    const fmt = v => v.toFixed(2).padStart(7)
    const row = (label, r, depth) => `${'  '.repeat(depth)}${label}`.padEnd(30) + (r ? `${fmt(r.mean)}${fmt(r.median)}${fmt(r.least)}` : '')
    const lines = []
    if (!canTime) lines.push('no timestamp-query on this adapter (Safari, phones):', 'CPU side timings only', '')
    else {
      lines.push(`Profile by ${opts.profileBy}, timestamps in steps of ${(prof.grain * 1000).toFixed(1)} us or less${prof.overflow ? `, ${prof.overflow} frames past the query set` : ''}`)
      lines.push('ms'.padEnd(30) + '   mean    med  least')
      // each row then its own rows under it, in the order first seen
      const tree = (name, depth) => {
        const r = st[name]
        if (!r || (depth > 0 && r.mean === 0)) return // read 0 all window: a pass that no longer runs
        lines.push(row(depth === 0 ? (name === 'sim' ? 'sim, a step' : 'draw, a frame') : name.slice(name.lastIndexOf('/') + 1), r, depth))
        for (const k of Object.keys(st)) if (k.startsWith(name + '/') && !k.slice(name.length + 1).includes('/')) tree(k, depth + 1)
      }
      tree('sim', 0); tree('draw', 0)
      lines.push(row('frame, passes summed', st['frame/passes'], 0))
      lines.push(row('frame span', st['frame/span'], 0))
      for (const k of ['sim', 'draw']) if (st['span/' + k]) lines.push(row(`${k} span (a frame)`, st['span/' + k], 1))
    }
    for (const [k, label] of [['cpu/encode', 'CPU encode'], ['cpu/submit', 'CPU submit'], ['cpu/interval', 'frame interval']]) if (st[k]) lines.push(row(label, st[k], 0))
    if (st.steps) lines.push(`steps a frame ${st.steps.mean.toFixed(2)}`)
    profileBox.textContent = lines.join('\n')
  }
  // window.tank3d.profile(): the same numbers as an object
  function profile (window = PROFILE_WINDOW) {
    return { on: opts.profile, by: opts.profileBy, timestamps: canTime, grain: prof.grain, timedFrames: prof.timedFrames, overflow: prof.overflow, window, particles: sim.n, sim: opts.sim, rows: prof.stats(window) }
  }
  // ---- Auto quality, the 2D lamp's Auto Pixels (src/app.js autoPixelsTick) grown to three knobs.
  // Robert, on 2D: "what if we do like a auto adjusting fps? Like goal is 35 fps, then we reduce
  // pixels until we hit the target fps or better"; and here: "automatic quality is definitely
  // something we need here ... especially with our surface smoothing work, I think it won't be that
  // noticeable." As in 2D: once a second the frame rate is counted; two seconds under Target steps
  // down, a second at half again over it steps up, a rung just stepped down from is not tried again
  // for half a minute (so it settles rather than hunts), and a hand on a knob turns it off. The ladder
  // is Resolution first (the march is most of the draw and follows the pixels), then Detail (the field's
  // voxels; the march's steps and the field's passes), then Grain, which builds the lamp again and so
  // starts the lava over: Grain steps only in the first RAMP seconds, or down after GRAIN_SLOW seconds
  // under Target at the bottom of the rest, and never up after the start.
  // With GPU timestamps the step is not one rung but to the highest rung the measured passes say
  // fits (the march by its pixels, the field and splat by voxels and particles, the sim by particles),
  // so a slow machine settles in a few seconds instead of a rung every two; a step up must fit too,
  // which is what lets it climb when the display caps the frame rate under half again over Target.
  // Without timestamps it walks the ladder a rung at a time on the frame rate alone.
  const RES_RUNGS = [1, 0.85, 0.7, 0.6, 0.5, 0.42, 0.35]
  const DETAIL_RUNGS = [2, 1.5, 1]
  const GRAIN_RUNGS = [0.85, 0.72] // of the hand's Grain
  const RAMP = 20
  const GRAIN_SLOW = 8
  const HEADROOM = 0.85 // of the GPU's second the model may plan for
  const NO_GAIN = 1.15 // a step down must raise the frame rate by this much to stay
  const HOLD = 60
  const AUTO_WINDOW = 12 // timed frames the model reads (one in AUTO_EVERY with Profile off: about a second)
  const hand = { detail: opts.detail, grain: opts.grain } // the top of the ladder (Resolution's is 1)
  // quiet: seconds not judged (the start's shader compiles, a new rung's textures and queue)
  const auto = { frames: 0, since: performance.now(), fps: 0, recent: [], slow: 0, fast: 0, failed: -1, failedUntil: 0, born: performance.now(), quiet: 2, log: [], lastDown: null, hold: 0, note: '', undos: 0, grainBarred: false }
  // The rungs, best first. After the start the Grain in use is the top (it is never stepped up again),
  // so Resolution and Detail climb back at it: built first with the hand's Grain on top throughout, a
  // lamp that had stepped down a Grain could never climb again, the Grain rung above being barred.
  function ladder (age) {
    const top = age < RAMP ? hand.grain : opts.grain
    const out = RES_RUNGS.map(r => ({ resolution: r, detail: hand.detail, grain: top }))
    const floor = out[out.length - 1].resolution
    let detail = hand.detail
    for (const d of DETAIL_RUNGS) if (d < hand.detail) out.push({ resolution: floor, detail: detail = d, grain: top })
    for (const g of GRAIN_RUNGS) { const grain = Math.round(hand.grain * g); if (grain < top) out.push({ resolution: floor, detail, grain }) }
    return out
  }
  const rungOf = l => { let k = l.findIndex(r => Math.abs(r.resolution - opts.resolution) < 1e-6 && r.detail === opts.detail && r.grain === opts.grain); if (k < 0) k = 0; return k }
  // A step's and a frame's GPU ms at rung r, from the passes measured at the rung now: the march by
  // its pixels and its steps through the field (Detail, Grain), the splat and field by voxels, the
  // sim by particles (Grain cubed).
  function cost (r) {
    const W = AUTO_WINDOW
    const step = prof.mean('sim', W)
    const g = r.grain / opts.grain
    const dt = r.detail / opts.detail
    const k = opts.handicap
    const march = k * prof.mean('draw/march', W) * (r.resolution / opts.resolution) ** 2 * dt * g
    const field = k * (prof.mean('draw/splat', W) + prof.mean('draw/field', W)) * dt ** 3 * g ** 3
    const pass = s => s < 1 || opts.aa === 3 // Anti-alias FXAA draws through the upscale at 1 too
    const up = pass(r.resolution) ? k * (pass(opts.resolution) ? prof.mean('draw/upscale', W) : 0.5) : 0
    return { step: step * g ** 3, draw: march + field + up }
  }
  const stepsPerSecond = fps => Math.min(opts.pace * 60, 3 * fps)
  const usePerSecond = (r, fps) => { const c = cost(r); return stepsPerSecond(fps) * c.step + fps * c.draw }
  // The frame rate rung r would run at, anchored to the frame rate now: the GPU time a second in use
  // now (in the timestamps' own units, so when another program shares the GPU and every pass reads
  // long, the ratio still holds) spent at r instead. Measured first as an absolute budget of 1000 ms a
  // second: with the GPU shared the timestamps took in the other program's time (an upscale pass read
  // 79 ms) and nothing ever fitted.
  function fpsAt (r, fps) {
    const c = cost(r)
    const budget = usePerSecond(rungNow(), fps)
    return Math.max(0, budget - stepsPerSecond(fps) * c.step) / c.draw
  }
  const rungNow = () => ({ resolution: opts.resolution, detail: opts.detail, grain: opts.grain })
  // a step up fits by the timestamps alone: the GPU's second at Target with room to spare
  const fits = r => usePerSecond(r, opts.target) <= HEADROOM * 1000
  function applyRung (r, why) {
    const was = { resolution: opts.resolution, detail: opts.detail, grain: opts.grain }
    opts.resolution = r.resolution; opts.detail = r.detail; opts.grain = r.grain
    for (const k of ['resolution', 'detail', 'grain']) controls[k].set()
    auto.log.push({ t: +((performance.now() - auto.born) / 1000).toFixed(1), fps: Math.round(auto.fps), why, ...r })
    if (auto.log.length > 50) auto.log.shift()
    auto.slow = 0; auto.fast = 0; auto.quiet = 2
    if (r.grain !== was.grain) rebuild()
    else if (r.detail !== was.detail) attachField()
    showMode()
  }
  function autoTick (now) {
    const fps = auto.frames * 1000 / (now - auto.since)
    auto.frames = 0; auto.since = now
    auto.fps = fps
    auto.recent = [...auto.recent.slice(-2), fps]
    const mean2 = () => auto.recent.slice(-2).reduce((a, b) => a + b, 0) / Math.min(2, auto.recent.length)
    // off, paused (nothing to hold) or hidden (the timer's frames draw nothing): no verdict
    if (!opts.auto || opts.paused || document.visibilityState === 'hidden') { auto.slow = 0; auto.fast = 0; auto.lastDown = null; return }
    if (auto.quiet > 0) { auto.quiet--; return }
    const age = (now - auto.born) / 1000
    const l = ladder(age)
    const k = rungOf(l)
    // A step down that bought too little (under NO_GAIN, or under a quarter of the gain the timestamps
    // foretold) is undone, and nothing steps down for HOLD seconds: the draw is not what holds the
    // frame rate back (the sim, the CPU, or another page or program on the GPU). Measured: with the GPU
    // kept at 100% by something else (another lamp tab, most likely), the lamp ran 4 to 8 fps at every
    // rung from Resolution 1 down to 0.35, Detail coarse and Grain 72, and without this the governor
    // took all of them in 14 seconds, starting the lava over twice for no frames at all. NO_GAIN
    // alone did not catch it: at 5 fps a second's count is noise of a fifth either way.
    if (auto.lastDown) {
      const d = auto.lastDown
      auto.lastDown = null
      const got = mean2()
      if (got < d.fps * NO_GAIN || (d.predicted && got < d.fps + 0.25 * (d.predicted - d.fps))) {
        // each undo holds twice as long as the last, and a Grain step undone is not tried again (each
        // try starts the lava over twice): at a fixed hold it would go down and back every minute
        auto.undos++
        auto.hold = now + HOLD * 1000 * 2 ** (auto.undos - 1)
        if (d.from.grain !== opts.grain) auto.grainBarred = true
        auto.note = `a step down bought too little (${d.fps.toFixed(0)} to ${got.toFixed(0)} fps${d.predicted ? `, ${d.predicted.toFixed(0)} expected` : ''}): held`
        applyRung(d.from, 'undo')
        return
      }
    }
    auto.slow = fps < opts.target ? auto.slow + 1 : 0
    auto.fast = fps > opts.target * 1.5 ? auto.fast + 1 : 0
    if (auto.slow >= 2 && k < l.length - 1 && now >= auto.hold) {
      // down: the highest rung under this one said to run at Target and a tenth, at least one; past
      // Grain only on a long deficit
      let next = k + 1
      if (canTime) while (next < l.length - 1 && fpsAt(l[next], fps) < opts.target * 1.1 && l[next + 1].grain === opts.grain) next++
      if (l[next].grain !== opts.grain && (auto.grainBarred || (age >= RAMP && auto.slow < GRAIN_SLOW))) return
      auto.failed = k; auto.failedUntil = now + 30000
      auto.lastDown = { from: l[k], fps: mean2(), predicted: canTime ? fpsAt(l[next], fps) : 0 }
      auto.note = ''
      applyRung(l[next], 'down')
      return
    }
    // up: a rung at a time, never to the rung just stepped down from (for half a minute): after a
    // second at half again over Target (2D's rule), or, with timestamps, when the rung above fits the
    // GPU's second at Target with room to spare (a display's cap can hold the frame rate under half
    // again over Target, at 60 Hz for any Target over 40)
    if (k > 0 && !(k - 1 === auto.failed && now < auto.failedUntil)) {
      if (auto.fast >= 1 || (canTime && fps >= opts.target * 0.95 && fits(l[k - 1]))) applyRung(l[k - 1], 'up')
    }
  }
  function autoText () {
    const d = { 1: 'coarse', 1.5: 'medium', 2: 'fine' }[opts.detail] || opts.detail
    return `${opts.auto ? 'auto quality' : 'quality (auto off)'}: ${auto.fps.toFixed(0)} fps of ${opts.target}, Resolution ${opts.resolution.toFixed(2)} (${Math.round(canvas.width * opts.resolution)}x${Math.round(canvas.height * opts.resolution)}), Detail ${d}, Grain ${opts.grain}${opts.handicap > 1 ? `, handicap ${opts.handicap}` : ''}${opts.auto && auto.note && performance.now() < auto.hold ? ', ' + auto.note : ''}`
  }
  setInterval(() => { autoLine.textContent = autoText() }, 1000)
  // A hand on Resolution, Detail or Grain: Auto off, and that value the top of the ladder when Auto is
  // turned on again.
  function byHand (key) {
    if (key in hand) hand[key] = opts[key]
    if (opts.auto) { opts.auto = false; controls.auto.set() }
    showMode()
  }
  function autoOn () {
    controls.auto.set()
    if (!opts.auto) return
    hand.detail = Math.max(hand.detail, opts.detail); hand.grain = Math.max(hand.grain, opts.grain)
    auto.slow = 0; auto.fast = 0; auto.failed = -1; auto.quiet = 1; auto.hold = 0; auto.lastDown = null; auto.undos = 0; auto.grainBarred = false
  }

  nextFrame()
  status.textContent = ''

  // ---- measuring
  // The lava outside the view: free lava (not in a pot) whose centre is outside the camera's view,
  // split by where it is hidden (under the screen's bottom edge, over its top, past its sides).
  async function hidden () {
    const s = sim
    const p = await s.read()
    if (s !== sim) return hiddenNow
    const c = camera()
    let pots = 0, free = 0, out = 0, below = 0, above = 0, side = 0
    for (let i = 0; i < s.n; i++) {
      const q = [p[4 * i], p[4 * i + 1], p[4 * i + 2]]
      if (q[1] < geo.floorAt(q[2]) - 0.5 || q[1] > geo.ceilAt(q[2]) + 0.5) { pots++; continue }
      free++
      if (inView(c, q)) continue
      out++
      const r = q.map((v, k) => v - c.pos[k])
      const z = r[0] * c.fwd[0] + r[1] * c.fwd[1] + r[2] * c.fwd[2]
      const y = r[0] * c.up[0] + r[1] * c.up[1] + r[2] * c.up[2]
      const ys = y - z * (c.shift || 0)
      if (ys < -z * c.tanHalf) below++; else if (ys > z * c.tanHalf) above++; else side++
    }
    return { time: +s.time.toFixed(1), n: s.n, pots, free, out, below, above, side, outShare: free ? out / free : 0 }
  }
  // Cost, saturated (pilot two's benchPasses): the loop held, k steps (or k fields, or k marches) in
  // one submission timed submit to done, untimed (the profiler gives every pass, live). The per pass
  // timestamps and benchDraw's least and median of the march are Profile's now (profile()).
  // draw: false times the step alone
  async function benchPasses ({ k = 20, warm = 10, draw = true } = {}) {
    const keepPace = opts.pace
    opts.pace = 2
    await new Promise(resolve => { const f = () => (sim.time >= warm ? resolve() : setTimeout(f, 50)); f() })
    opts.pace = keepPace
    running = false
    await device.queue.onSubmittedWorkDone()
    const c = camera()
    const tex = device.createTexture({ size: [canvas.width, canvas.height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT })
    const time = async fn => {
      const e0 = device.createCommandEncoder(); fn(e0, 2); device.queue.submit([e0.finish()]); await device.queue.onSubmittedWorkDone()
      const enc = device.createCommandEncoder(); fn(enc, k)
      const t0 = performance.now(); device.queue.submit([enc.finish()]); await device.queue.onSubmittedWorkDone()
      return +((performance.now() - t0) / k).toFixed(2)
    }
    const look = fieldLook()
    const f = renderer.field
    const row = { particles: sim.n, container: geo.describe, field: `${f.rx}x${f.ry}x${f.rz}`, px: `${canvas.width}x${canvas.height}` }
    row.step = await time((e, m) => { for (let j = 0; j < m; j++) sim.step(e, FRAME, simOpts(), []) })
    if (!draw) { tex.destroy(); running = true; last = performance.now(); nextFrame(); return row }
    row.fieldBuild = await time((e, m) => { for (let j = 0; j < m; j++) renderer.buildField(e, look) })
    row.resolution = opts.resolution
    row.march = await time((e, m) => { for (let j = 0; j < m; j++) renderer.drawView(e, tex.createView(), c, viewOpts(), geo, null, screenSize()) })
    row.frameAtPace = +(row.step * opts.pace + row.fieldBuild + row.march).toFixed(2)
    tex.destroy()
    running = true
    last = performance.now()
    nextFrame()
    return row
  }
  // Whole frames as the loop makes them (steps steps, the field, the march into a texture), the
  // profiler on or off as Profile is, the loop held, at most two in flight: the wall time a frame,
  // submit to done, over frames frames. For the profiler's overhead: alternate Profile on and off.
  async function benchFrames ({ frames = 120, steps = 1 } = {}) {
    running = false
    await device.queue.onSubmittedWorkDone()
    const c = camera()
    const tex = device.createTexture({ size: [canvas.width, canvas.height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT })
    const view = tex.createView()
    let busy = 0
    const one = () => {
      const t0 = performance.now()
      const p = opts.profile && prof.begin(opts.profileBy) ? prof : null
      const enc = device.createCommandEncoder()
      encodeFrame(enc, steps, c, view, [], p)
      const t1 = performance.now()
      device.queue.submit([enc.finish()])
      if (p) { prof.cpu('encode', t1 - t0); prof.cpu('submit', performance.now() - t1) }
      prof.read(lastTimed); lastTimed = null
      busy++
      return device.queue.onSubmittedWorkDone().then(() => { busy-- })
    }
    for (let j = 0; j < 4; j++) await one()
    const t0 = performance.now()
    const done = []
    for (let j = 0; j < frames; j++) {
      while (busy >= 2) await Promise.race(done.slice(-2))
      done.push(one())
    }
    await Promise.all(done)
    const ms = (performance.now() - t0) / frames
    tex.destroy()
    running = true
    last = performance.now()
    nextFrame()
    return { profile: opts.profile, by: opts.profileBy, particles: sim.n, steps, ms: +ms.toFixed(3) }
  }

  // Lava time as fast as the GPU goes, no drawing (for measuring with the page out of sight): the
  // loop held, 30 steps a submission (touchAt: lava time to a list of touches, for a scripted cut,
  // one step a submission then).
  async function advance (seconds, touchAt = null) {
    const keep = running
    running = false
    const end = sim.time + seconds
    while (sim.time < end) {
      const enc = device.createCommandEncoder()
      for (let k = 0; k < (touchAt ? 1 : 30); k++) sim.step(enc, FRAME, simOpts(), touchAt ? touchAt(sim.time) : [])
      device.queue.submit([enc.finish()])
      await device.queue.onSubmittedWorkDone()
    }
    if (keep) { running = true; last = performance.now(); nextFrame() }
    return sim.time
  }

  // Pieces of free lava (not in a pot), joined particle to particle within 1.5 spacings (the metaball
  // surface joins about that close). For each: its size, middle, lowest point above the floor under
  // it (free when over two spacings: pinched off the pool, rising or falling), top, z extent and mean
  // temperature (buoyant when over gravity: rising).
  // mass (sim.readMass): a merged particle counts as the lava it carries, and joins as far as its
  // footprint reaches (1.5 spacings times the cube root of its mass)
  function piecesOf (p, n, mass = null) {
    let big = 1
    if (mass) for (let i = 0; i < n; i++) big = Math.max(big, mass[i])
    const reachOf = i => mass && mass[i] > 1 ? Math.cbrt(mass[i]) : 1
    const link = 1.5 * SPACING * Math.cbrt(big)
    const base = 1.5 * SPACING
    const free = []
    for (let i = 0; i < n; i++) {
      const y = p[4 * i + 1]; const z = p[4 * i + 2]
      if (y < geo.floorAt(z) - 0.5 || y > geo.ceilAt(z) + 0.5) continue
      if (mass && !(mass[i] > 0)) continue
      free.push(i)
    }
    const parent = new Int32Array(free.length).map((_, k) => k)
    const find = k => { while (parent[k] !== k) { parent[k] = parent[parent[k]]; k = parent[k] } return k }
    const cells = new Map()
    const key = (a, b, c) => (a + 1024) * 4194304 + (b + 1024) * 2048 + (c + 1024)
    free.forEach((i, k) => {
      const c = [0, 1, 2].map(j => Math.floor(p[4 * i + j] / link))
      const kk = key(...c)
      let list = cells.get(kk)
      if (!list) cells.set(kk, list = [])
      list.push(k)
    })
    free.forEach((i, k) => {
      const c = [0, 1, 2].map(j => Math.floor(p[4 * i + j] / link))
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) {
        const list = cells.get(key(c[0] + a, c[1] + b, c[2] + d))
        if (!list) continue
        for (const m of list) {
          if (m <= k) continue
          const j = free[m]
          const dx = p[4 * i] - p[4 * j]; const dy = p[4 * i + 1] - p[4 * j + 1]; const dz = p[4 * i + 2] - p[4 * j + 2]
          const l = base * Math.max(reachOf(i), reachOf(j))
          if (dx * dx + dy * dy + dz * dz < l * l) { const ra = find(k); const rb = find(m); if (ra !== rb) parent[ra] = rb }
        }
      }
    })
    const groups = new Map()
    free.forEach((i, k) => {
      const r = find(k)
      let g = groups.get(r)
      if (!g) groups.set(r, g = { n: 0, x: 0, y: 0, z: 0, t: 0, lift: Infinity, top: -Infinity, z0: Infinity, z1: -Infinity, x0: Infinity, x1: -Infinity })
      const x = p[4 * i]; const y = p[4 * i + 1]; const z = p[4 * i + 2]
      const m = mass ? mass[i] : 1
      g.n += m; g.x += x * m; g.y += y * m; g.z += z * m; g.t += p[4 * i + 3] * m
      g.lift = Math.min(g.lift, y - geo.floorAt(z)); g.top = Math.max(g.top, y)
      g.z0 = Math.min(g.z0, z); g.z1 = Math.max(g.z1, z); g.x0 = Math.min(g.x0, x); g.x1 = Math.max(g.x1, x)
    })
    const out = []
    for (const g of groups.values()) {
      if (g.n < 20) continue
      out.push({ n: g.n, x: Math.round(g.x / g.n), y: Math.round(g.y / g.n), z: Math.round(g.z / g.n), t: Math.round(g.t / g.n), lift: Math.round(g.lift), top: Math.round(g.top), zSpan: Math.round(g.z1 - g.z0), x0: Math.round(g.x0), x1: Math.round(g.x1) })
    }
    out.sort((a, b) => b.n - a.n)
    return { free: free.length, pieces: out }
  }
  // The particles by class (FLIP N RELAX, for measuring Merge and Calm merge): live (a free slot is
  // not), the band (relaxed), unit bulk, and merged by mass; lava is the units they carry (sim.n)
  async function classes () {
    const s = sim
    const mass = await s.readMass()
    const h = s.readHybrid ? await s.readHybrid() : null
    const out = { nominal: s.n, live: 0, band: 0, bulk: 0, merged: {}, lava: 0 }
    for (let i = 0; i < s.n; i++) {
      const m = mass[i]
      if (!(m > 0)) continue
      out.live++; out.lava += m
      if (m > 1) { out.merged[m] = (out.merged[m] || 0) + 1; continue }
      if (h && h.flags[i] > 0.5) out.bulk++; else out.band++
    }
    out.liveShare = +(out.live / s.n).toFixed(3)
    out.bandShare = +(out.band / s.n).toFixed(3)
    return out
  }
  // A trial: a fresh lamp with `changes`, lava time run as fast as the GPU finishes it (ten steps a
  // submission, each waited for: never more than one submission in flight), sampled every `every`
  // lava seconds: the pieces, the counters, the lava out of view. Draws nothing.
  async function trial ({ changes = {}, seconds = 120, every = 2, chunk = 10 } = {}) {
    Object.assign(opts, changes)
    for (const k of Object.keys(changes)) if (controls[k]) controls[k].set()
    rebuild()
    running = false
    await device.queue.onSubmittedWorkDone()
    const s = sim
    const mid = geo.kind === 'cylinder' ? geo.height / 2 : geo.Hs / 2
    const g = s.gravity * opts.gravity
    const samples = []
    let prev = await s.readCounters()
    const t0 = performance.now()
    let stepMs = 0
    while (s.time < seconds - 1e-6) {
      const end = Math.min(seconds, s.time + every)
      while (s.time < end - 1e-6) {
        const enc = device.createCommandEncoder()
        for (let k = 0; k < chunk && s.time < end - 1e-6; k++) s.step(enc, FRAME, simOpts(), [])
        const a = performance.now()
        device.queue.submit([enc.finish()])
        await device.queue.onSubmittedWorkDone()
        stepMs += performance.now() - a
      }
      const c = await s.readCounters()
      const d = c.raw.map((v, k) => ((v - prev.raw[k]) >>> 0))
      const dt = c.time - prev.time
      prev = c
      const p = await s.read()
      const mass = s.readMass ? await s.readMass() : null
      const pc = piecesOf(p, s.n, mass)
      const h = await hidden()
      const rising = pc.pieces.filter(q => q.lift > 2 * SPACING && q.t > g)
      const atMiddle = pc.pieces.filter(q => q.lift > 2 * SPACING && q.top >= mid)
      // separate free pieces in front of each other: screen boxes overlapping (x and y), different z
      const fr = pc.pieces.filter(q => q.lift > 2 * SPACING)
      let screenPairs = 0
      for (let a = 0; a < fr.length; a++) for (let b = a + 1; b < fr.length; b++) {
        const A = fr[a]; const B = fr[b]
        if (Math.min(A.x1, B.x1) > Math.max(A.x0, B.x0) && Math.abs(A.y - B.y) < 2 * SPACING + 0.5 * Math.cbrt(Math.max(A.n, B.n)) * SPACING) screenPairs++
      }
      const freeLava = fr.reduce((t, q) => t + q.n, 0)
      samples.push({
        t: +c.time.toFixed(1),
        // per lava minute: heat (temperature units) in by the pots, the floor, out by chilling, cooling; particles out of and into the bottles and the pots
        perMin: { potHeat: Math.round(d[0] / 4 / dt * 60), floorHeat: Math.round(d[1] / 4 / dt * 60), chill: Math.round(d[2] / 4 / dt * 60), cool: Math.round(d[3] / 4 / dt * 60), bottleOut: Math.round(d[4] / dt * 60), bottleIn: Math.round(d[5] / dt * 60), potOut: Math.round(d[6] / dt * 60), potIn: Math.round(d[7] / dt * 60), fallDown: Math.round(d[8] / dt * 60), fallUp: Math.round(d[9] / dt * 60), riseUp: Math.round(d[10] / dt * 60), riseDown: Math.round(d[11] / dt * 60) },
        meanT: Math.round(Array.from({ length: s.n }, (_, i) => p[4 * i + 3] * (mass ? mass[i] : 1)).reduce((a, b) => a + b, 0) / s.n), // by mass (a merged particle carries its lava, a free slot none)
        inBottles: (() => { let k = 0; for (let i = 0; i < s.n; i++) if (p[4 * i + 1] > geo.ceilAt(p[4 * i + 2]) + 0.5) k++; return k })(),
        freePieces: fr.length,
        freeLava,
        atMiddle: atMiddle.map(q => q.n),
        rising: rising.slice(0, 3).map(q => ({ n: q.n, x: q.x, y: q.y, z: q.z, zSpan: q.zSpan })),
        deepShare: freeLava ? +(fr.filter(q => q.zSpan > 0.5 * (geo.depthSpan || 1)).reduce((t, q) => t + q.n, 0) / freeLava).toFixed(3) : 0,
        screenPairs,
        outShare: h ? +h.outShare.toFixed(3) : null
      })
    }
    const wall = performance.now() - t0
    running = true
    last = performance.now()
    nextFrame()
    return { n: s.n, potParticles: s.potParticles, nFloor: s.layout.nFloor, nCeil: s.layout.nCeil, grid: s.layout.grid, fired: s.fired.slice(), wallMs: Math.round(wall), gpuMsPerStep: +(stepMs / (seconds * 60)).toFixed(2), samples }
  }

  // A frame as a JPEG data URL (type: image/png for measuring), drawn into a texture and read back (for screenshots when the page is
  // not on screen).
  async function capture (quality = 0.9, type = 'image/jpeg') {
    const w = canvas.width
    const h = canvas.height
    const tex = device.createTexture({ size: [w, h], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC })
    const bpr = Math.ceil(w * 4 / 256) * 256
    const buf = device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const enc = device.createCommandEncoder()
    if (opts.view === 'dots') renderer.drawView(enc, tex.createView(), camera(), { ...viewOpts(), noLava: true }, geo, undefined, screenSize())
    else { renderer.buildField(enc, fieldLook()); renderer.drawView(enc, tex.createView(), camera(), viewOpts(), geo, undefined, screenSize()) }
    if (opts.view !== 'lava') dots.draw(enc, tex.createView(), sim, camera(), dotLook(), geo, { w, h })
    enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, [w, h])
    device.queue.submit([enc.finish()])
    await buf.mapAsync(GPUMapMode.READ)
    const src = new Uint8Array(buf.getMappedRange())
    const img = new ImageData(w, h)
    const bgra = format.startsWith('bgra')
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const a = y * bpr + x * 4
      const b = (y * w + x) * 4
      img.data[b] = src[a + (bgra ? 2 : 0)]; img.data[b + 1] = src[a + 1]; img.data[b + 2] = src[a + (bgra ? 0 : 2)]; img.data[b + 3] = 255
    }
    buf.unmap(); buf.destroy(); tex.destroy()
    const c2 = document.createElement('canvas')
    c2.width = w; c2.height = h
    c2.getContext('2d').putImageData(img, 0, 0)
    return c2.toDataURL(type, quality)
  }

  // The Debug view's numbers for one frame drawn now (the loop held for it): the march's steps a pixel
  // (mean and percentiles, by kind), the share of pixels that hit lava and that took each path; the
  // splat's writes (a particle, a voxel) and where they land; the field's voxels and 4 voxel blocks as
  // empty, near the surface or solid inside. view: the Debug view to draw with (its counters are the
  // same whichever is drawn; default steps)
  async function debugStats ({ view = 'steps' } = {}) {
    const keep = running
    running = false
    await device.queue.onSubmittedWorkDone()
    const w = canvas.width; const h = canvas.height
    const tex = device.createTexture({ size: [w, h], format, usage: GPUTextureUsage.RENDER_ATTACHMENT })
    const mode = DEBUG_VIEWS[view][0] || 1
    const enc = device.createCommandEncoder()
    renderer.buildField(enc, { ...fieldLook(), debug: mode })
    renderer.drawView(enc, tex.createView(), camera(), { ...viewOpts(), debug: mode, debugStats: true }, geo, null, screenSize())
    device.queue.submit([enc.finish()])
    await device.queue.onSubmittedWorkDone()
    tex.destroy()
    const r = await renderer.readDebug()
    const fld = await renderer.readField()
    if (keep) { running = true; last = performance.now(); nextFrame() }
    const st = r.stats
    const px = st[0]
    const pct = (off, len, q) => { let acc = 0; for (let k = 0; k < len; k++) { acc += st[off + k]; if (acc >= q * px) return k } return len - 1 }
    const per = v => +(v / px).toFixed(2)
    const march = {
      pixels: px, hitShare: +(st[1] / px).toFixed(3),
      stepsMean: per(st[2]), stepsP50: pct(16, 1024, 0.5), stepsP95: pct(16, 1024, 0.95), stepsP99: pct(16, 1024, 0.99),
      skipsMean: per(st[3]), skipsP95: pct(1040, 256, 0.95), fineMean: per(st[4]), fineP95: pct(1296, 256, 0.95), bisectMean: per(st[5]), aaMean: per(st[6]), shadesMean: per(st[7]),
      cubicShare: +(st[8] / px).toFixed(4), chordShare: +(st[9] / px).toFixed(4), peakShare: +(st[10] / px).toFixed(4), edgeShare: +(st[11] / px).toFixed(4),
      // the same as pixels: a few droplets are a few hundred of a million pixels, which the shares
      // round to 0 (the Round droplets path drew 15,901 pixels after a pool slice, a share of 0.0048)
      cubicPixels: st[8], chordPixels: st[9], peakPixels: st[10], edgePixels: st[11]
    }
    // the field: a voxel's 3 by 3 by 3 min and max against the iso, and its depth inside (6 neighbour erosions survived, to 8)
    const { rx, ry, rz } = r
    const N = rx * ry * rz
    const iso = opts.iso
    const d = fld.data
    const sep = (src, op) => {
      let a = src
      for (const [stride, len] of [[1, rx], [rx, ry], [rx * ry, rz]]) {
        const b = new Float32Array(N)
        for (let i = 0; i < N; i++) { const c = Math.floor(i / stride) % len; let v = a[i]; if (c > 0) v = op(v, a[i - stride]); if (c < len - 1) v = op(v, a[i + stride]); b[i] = v }
        a = b
      }
      return a
    }
    const mn = sep(d, Math.min); const mx = sep(d, Math.max)
    let empty = 0; let solid = 0; let zero = 0
    for (let i = 0; i < N; i++) { if (r.counts[i] === 0) zero++; if (mx[i] < iso) empty++; else if (mn[i] >= iso) solid++ }
    const depth = new Uint8Array(N)
    for (let i = 0; i < N; i++) depth[i] = d[i] >= iso ? 1 : 0
    for (let k = 1; k < 8; k++) {
      const nxt = depth.slice()
      for (let i = 0; i < N; i++) {
        if (depth[i] < k) continue
        const x = i % rx; const y = Math.floor(i / rx) % ry; const z = Math.floor(i / (rx * ry))
        const ok = x > 0 && x < rx - 1 && y > 0 && y < ry - 1 && z > 0 && z < rz - 1 && depth[i - 1] >= k && depth[i + 1] >= k && depth[i - rx] >= k && depth[i + rx] >= k && depth[i - rx * ry] >= k && depth[i + rx * ry] >= k
        if (ok) nxt[i] = k + 1
      }
      depth.set(nxt)
    }
    let writes = 0; let touched = 0; const byDepth = new Array(9).fill(0); const perVoxel = []
    for (let i = 0; i < N; i++) { const c = r.counts[i]; if (!c) continue; writes += c; touched++; byDepth[depth[i]] += c; perVoxel.push(c) }
    perVoxel.sort((a, b) => a - b)
    const deeper = k => +(byDepth.slice(k).reduce((a, b) => a + b, 0) / writes).toFixed(3)
    // 4 voxel blocks as the march's skip sees them (the coarse max over the block and one voxel round)
    const cx = Math.ceil(rx / 4); const cy = Math.ceil(ry / 4); const cz = Math.ceil(rz / 4)
    let bEmpty = 0; let bSolid = 0
    for (let bz = 0; bz < cz; bz++) for (let by = 0; by < cy; by++) for (let bx = 0; bx < cx; bx++) {
      let m = 0; let lo = Infinity
      for (let z = bz * 4 - 1; z <= bz * 4 + 4; z++) for (let y = by * 4 - 1; y <= by * 4 + 4; y++) for (let x = bx * 4 - 1; x <= bx * 4 + 4; x++) {
        const v = d[Math.min(rx - 1, Math.max(0, x)) + rx * (Math.min(ry - 1, Math.max(0, y)) + ry * Math.min(rz - 1, Math.max(0, z)))]
        if (v > m) m = v; if (v < lo) lo = v
      }
      if (m < iso - 0.1) bEmpty++; else if (lo >= iso) bSolid++
    }
    const B = cx * cy * cz
    const share = v => +(v / N).toFixed(3)
    return {
      px: `${w}x${h}`, resolution: opts.resolution, sim: opts.sim, particles: sim.n, field: `${rx}x${ry}x${rz}`, march,
      splat: { writesPerParticle: +(writes / sim.n).toFixed(1), atomicsPerParticle: +(4 * writes / sim.n).toFixed(1), voxelsTouched: share(touched), particlesPerVoxelMean: +(writes / touched).toFixed(1), particlesPerVoxelP95: perVoxel[Math.floor(0.95 * perVoxel.length)], writesInsideBy: { 1: deeper(1), 2: deeper(2), 3: deeper(3), 4: deeper(4), 6: deeper(6), 8: deeper(8) } },
      voxels: { empty: share(empty), nearSurface: share(N - empty - solid), solid: share(solid), unwritten: share(zero) },
      blocks: { count: B, skipped: +(bEmpty / B).toFixed(3), solid: +(bSolid / B).toFixed(3), surface: +((B - bEmpty - bSolid) / B).toFixed(3) }
    }
  }

  // ---- Hidden pieces (Debug view hidden). Robert: "violently cut up a hot blob and watch the small
  // particles disappear and reaapper as they recombine." Every free piece of the lava the sim has
  // (particles joined within 1.5 spacings, as piecesOf) under maxN particles, and whether the picture
  // shows it: the frame drawn as the lamp draws it, then again with those pieces' particles taken out of
  // the field (moved under the world for the one draw, put back after, the loop held throughout), and the
  // pixels that changed counted inside each piece's footprint on the screen (a disc round each of its
  // particles, a bead's radius and a pixel). Judged by the whole footprint, not one pixel:
  // - hidden: under minPx pixels changed. Then the ray to it is walked through the field (read back): if
  //   the field reaches the iso in front of it, it is behind other lava and rightly not seen (behind);
  //   else the renderer did not draw it (a miss, what Robert saw).
  // - faint: drawn, but over under a third of a bead's area (a speck, a sliver).
  // - unjudged: a footprint mostly taken by nearer pieces; and a piece within 4 px of the screen's edge is
  //   left out.
  // Nothing here runs unless asked (Debug view hidden, or window.tank3d.hiddenScan()), and it changes no
  // pipeline. alpha: where the draw puts each particle between its last two steps (the loop's due).
  const HIDDEN_SIZES = [[1, 1], [2, 3], [4, 9], [10, 29], [30, 99], [100, 299]]
  function smallPieces (p, n, mass, maxN) {
    const link = 1.5 * SPACING
    const free = []
    for (let i = 0; i < n; i++) {
      const y = p[4 * i + 1]; const z = p[4 * i + 2]
      if (y < geo.floorAt(z) - 0.5 || y > geo.ceilAt(z) + 0.5) continue
      if (!(mass[i] > 0)) continue
      free.push(i)
    }
    const parent = new Int32Array(free.length).map((_, k) => k)
    const find = k => { while (parent[k] !== k) { parent[k] = parent[parent[k]]; k = parent[k] } return k }
    const cells = new Map()
    const key = (a, b, c) => (a + 1024) * 4194304 + (b + 1024) * 2048 + (c + 1024)
    const cellOf = i => [Math.floor(p[4 * i] / link), Math.floor(p[4 * i + 1] / link), Math.floor(p[4 * i + 2] / link)]
    free.forEach((i, k) => { const kk = key(...cellOf(i)); let l = cells.get(kk); if (!l) cells.set(kk, l = []); l.push(k) })
    const l2 = link * link
    free.forEach((i, k) => {
      const c = cellOf(i)
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) {
        const list = cells.get(key(c[0] + a, c[1] + b, c[2] + d))
        if (!list) continue
        for (const m of list) {
          if (m <= k) continue
          const j = free[m]
          const dx = p[4 * i] - p[4 * j]; const dy = p[4 * i + 1] - p[4 * j + 1]; const dz = p[4 * i + 2] - p[4 * j + 2]
          if (dx * dx + dy * dy + dz * dz < l2) { const ra = find(k); const rb = find(m); if (ra !== rb) parent[ra] = rb }
        }
      }
    })
    const groups = new Map()
    free.forEach((i, k) => { const r = find(k); let g = groups.get(r); if (!g) groups.set(r, g = []); g.push(i) })
    const out = []
    for (const g of groups.values()) if (g.length < maxN) out.push(g)
    return out
  }
  async function hiddenScan ({ maxN = 300, thresh = 12, minPx = 3, alpha = 1, peaks = false } = {}) {
    const keep = running
    running = false
    await device.queue.onSubmittedWorkDone()
    const t0 = performance.now()
    const s = sim
    try {
      const n = s.n
      const p = await s.read()
      const prev = await s.read(s.prevOffset)
      const dens = await s.readBuffer('F', s.densOffset, n * 4, Float32Array) // the density the splat's beads read
      const mass = await s.readMass()
      const pieces = smallPieces(p, n, mass, maxN)
      // the rest of the free lava, hashed by 4 spacing cells, for each piece's distance to big lava (Round
      // droplets' gate turns its cubic off near big lava)
      const inSmall = new Uint8Array(n)
      for (const g of pieces) for (const i of g) inSmall[i] = 1
      const CELL = 4 * SPACING
      const bigCells = new Map()
      const ckey = (a, b, d) => (a + 1024) * 4194304 + (b + 1024) * 2048 + (d + 1024)
      for (let i = 0; i < n; i++) {
        if (inSmall[i] || !(mass[i] > 0)) continue
        const y = p[4 * i + 1]; const z = p[4 * i + 2]
        if (y < geo.floorAt(z) - 0.5 || y > geo.ceilAt(z) + 0.5) continue
        const k = ckey(Math.floor(p[4 * i] / CELL), Math.floor(y / CELL), Math.floor(z / CELL))
        let l = bigCells.get(k); if (!l) bigCells.set(k, l = []); l.push(i)
      }
      const nearBig = i => {
        const c0 = [0, 1, 2].map(j => Math.floor(p[4 * i + j] / CELL))
        let best = Infinity
        for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) {
          const l = bigCells.get(ckey(c0[0] + a, c0[1] + b, c0[2] + d)); if (!l) continue
          for (const j of l) best = Math.min(best, Math.hypot(p[4 * i] - p[4 * j], p[4 * i + 1] - p[4 * j + 1], p[4 * i + 2] - p[4 * j + 2]))
        }
        return best / SPACING
      }
      const c = camera()
      const w = canvas.width; const h = canvas.height
      const g = s.gravity * opts.gravity
      const D = geo.depthSpan || geo.depth || 1
      // canvas pixels, and a bead's radius there (half a spacing)
      const proj = q => {
        const r = [q[0] - c.pos[0], q[1] - c.pos[1], q[2] - c.pos[2]]
        const z = r[0] * c.fwd[0] + r[1] * c.fwd[1] + r[2] * c.fwd[2]
        if (z <= 1e-3) return null
        const x = r[0] * c.right[0] + r[1] * c.right[1] + r[2] * c.right[2]
        const y = r[0] * c.up[0] + r[1] * c.up[1] + r[2] * c.up[2]
        const uu = x / (z * c.tanHalf * c.aspect)
        const vv = (y / z - (c.shift || 0)) / c.tanHalf
        return [(uu + 1) / 2 * w, (1 - vv) / 2 * h, 0.5 * SPACING / (z * c.tanHalf) * h / 2]
      }
      // where the draw puts a particle: between where it was before the last step and where it is, by alpha
      const drawnAt = i => [0, 1, 2].map(j => prev[4 * i + j] + (p[4 * i + j] - prev[4 * i + j]) * alpha)
      const info = pieces.map(members => {
        let x = 0, y = 0, z = 0, T = 0, mx = 0, dmin = Infinity, near = Infinity
        for (const i of members) {
          near = Math.min(near, nearBig(i))
          const q3 = drawnAt(i)
          x += q3[0]; y += q3[1]; z += q3[2]; T += p[4 * i + 3]
          mx = Math.max(mx, Math.hypot(p[4 * i] - prev[4 * i], p[4 * i + 1] - prev[4 * i + 1], p[4 * i + 2] - prev[4 * i + 2]) / FRAME / SPACING)
          dmin = Math.min(dmin, dens[i])
        }
        const k = members.length
        const mid = [x / k, y / k, z / k]
        const sc = proj(mid)
        // a bead's area on the screen for k particles (half a spacing times the cube root of k, the radius)
        const rp = sc ? sc[2] * Math.cbrt(k) : 0
        return { members, n: k, mid, near, expect: Math.PI * rp * rp, heat: T / k / (2 * g), speed: mx, dens: dmin, depth: (mid[2] - (geo.box ? geo.box.lo[2] : 0)) / D, sx: sc ? sc[0] : -1, sy: sc ? sc[1] : -1, inView: !!sc && inView(c, mid), foot: 0, changed: 0 }
      }).filter(q => q.inView && q.sx >= 4 && q.sy >= 4 && q.sx <= w - 4 && q.sy <= h - 4)
      const out = { time: +s.time.toFixed(2), pieces: info.length, hidden: 0, misses: 0, behind: 0, faint: 0, unjudged: 0, list: info }
      if (!info.length) { out.ms = Math.round(performance.now() - t0); return out }
      // the frame as drawn, then without the pieces
      const bpr = Math.ceil(w * 4 / 256) * 256
      const draw = async () => {
        const tex = device.createTexture({ size: [w, h], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC })
        const buf = device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
        const enc = device.createCommandEncoder()
        renderer.buildField(enc, fieldLook(alpha))
        renderer.drawView(enc, tex.createView(), c, viewOpts(), geo, null, screenSize())
        enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, [w, h])
        device.queue.submit([enc.finish()])
        await buf.mapAsync(GPUMapMode.READ)
        const px = new Uint8Array(buf.getMappedRange().slice(0))
        buf.unmap(); buf.destroy(); tex.destroy()
        return px
      }
      const A = await draw()
      // peaks: each piece's highest voxel of the field within a voxel of its particles
      if (peaks) {
        const fa = await renderer.readField()
        for (const q of info) {
          let m = 0
          for (const i of q.members) {
            const gv = drawnAt(i).map((v, j) => Math.round((v - fa.origin[j]) / fa.vox - 0.5))
            for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) {
              const x = gv[0] + a; const y = gv[1] + b; const z = gv[2] + d
              if (x < 0 || y < 0 || z < 0 || x >= fa.rx || y >= fa.ry || z >= fa.rz) continue
              m = Math.max(m, fa.data[x + fa.rx * (y + fa.ry * z)])
            }
          }
          q.peak = m
        }
      }
      // the positions and where each was before the last step (the draw mixes the two by alpha), kept and put back
      const prevAt = s.prevOffset
      const keepPos = device.createBuffer({ size: 2 * n * 16, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST })
      { const e = device.createCommandEncoder(); e.copyBufferToBuffer(s.posBuf, 0, keepPos, 0, n * 16); e.copyBufferToBuffer(s.posBuf, prevAt, keepPos, n * 16, n * 16); device.queue.submit([e.finish()]) }
      const gone = p.slice(0, n * 4)
      const goneP = prev.slice(0, n * 4)
      for (const q of info) for (const i of q.members) { gone[4 * i] = goneP[4 * i] = 0; gone[4 * i + 1] = goneP[4 * i + 1] = -1e7; gone[4 * i + 2] = goneP[4 * i + 2] = 0 }
      device.queue.writeBuffer(s.posBuf, 0, gone)
      device.queue.writeBuffer(s.posBuf, prevAt, goneP)
      let B
      try { B = await draw() } finally {
        const e = device.createCommandEncoder(); e.copyBufferToBuffer(keepPos, 0, s.posBuf, 0, n * 16); e.copyBufferToBuffer(keepPos, n * 16, s.posBuf, prevAt, n * 16); device.queue.submit([e.finish()])
        await device.queue.onSubmittedWorkDone(); keepPos.destroy()
      }
      // footprints, nearest piece first where two overlap
      const label = new Int32Array(w * h).fill(-1)
      const order = info.map((q, k) => k).sort((a, b) => info[a].mid[2] - info[b].mid[2])
      for (const k of order) for (const i of info[k].members) {
        const sc = proj(drawnAt(i))
        if (!sc) continue
        const r = Math.max(2, sc[2]) + 1
        const x0 = Math.max(0, Math.floor(sc[0] - r)); const x1 = Math.min(w - 1, Math.ceil(sc[0] + r))
        const y0 = Math.max(0, Math.floor(sc[1] - r)); const y1 = Math.min(h - 1, Math.ceil(sc[1] + r))
        for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) {
          if ((xx - sc[0]) ** 2 + (yy - sc[1]) ** 2 > r * r) continue
          const a = yy * w + xx
          if (label[a] < 0) label[a] = k
        }
      }
      for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
        const k = label[yy * w + xx]
        if (k < 0) continue
        const q = info[k]
        const o = yy * bpr + xx * 4
        q.foot++
        if (Math.max(Math.abs(A[o] - B[o]), Math.abs(A[o + 1] - B[o + 1]), Math.abs(A[o + 2] - B[o + 2])) > thresh) q.changed++
      }
      for (const q of info) {
        q.unjudged = q.foot < 0.3 * q.expect
        q.hidden = !q.unjudged && q.changed < minPx
        q.faint = !q.unjudged && !q.hidden && q.changed < 0.35 * q.expect
      }
      // the hidden: lava in front of each? The field without the pieces (the last draw's), trilinear as the
      // march cuts it, on the ray from the glass to 1.5 spacings in front of the piece
      if (info.some(q => q.hidden)) {
        const fld = await renderer.readField()
        const fieldAt = (x, y, z) => {
          const gx = (x - fld.origin[0]) / fld.vox - 0.5; const gy = (y - fld.origin[1]) / fld.vox - 0.5; const gz = (z - fld.origin[2]) / fld.vox - 0.5
          const i0 = Math.floor(gx); const j0 = Math.floor(gy); const k0 = Math.floor(gz)
          let v = 0
          for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) for (let d = 0; d < 2; d++) {
            const i = Math.min(fld.rx - 1, Math.max(0, i0 + a)); const j = Math.min(fld.ry - 1, Math.max(0, j0 + b)); const k = Math.min(fld.rz - 1, Math.max(0, k0 + d))
            v += (a ? gx - i0 : 1 - gx + i0) * (b ? gy - j0 : 1 - gy + j0) * (d ? gz - k0 : 1 - gz + k0) * fld.data[i + fld.rx * (j + fld.ry * k)]
          }
          return v
        }
        for (const q of info) {
          if (!q.hidden) continue
          const dv = [0, 1, 2].map(j => q.mid[j] - c.pos[j]); const L = Math.hypot(...dv); const u3 = dv.map(x => x / L)
          const s0 = geo.kind === 'cylinder' ? 0 : Math.max(0, -c.pos[2] / u3[2])
          let m = 0
          for (let tt = s0; tt < L - 1.5 * SPACING; tt += fld.vox * 0.5) m = Math.max(m, fieldAt(c.pos[0] + u3[0] * tt, c.pos[1] + u3[1] * tt, c.pos[2] + u3[2] * tt))
          q.behind = m >= opts.iso
        }
      }
      for (const q of info) {
        if (q.unjudged) out.unjudged++
        else if (q.hidden) { out.hidden++; if (q.behind) out.behind++; else out.misses++ } else if (q.faint) out.faint++
      }
      // misses / pieces by size, heat, speed, distance to big lava and depth; each bin [pieces, misses, behind, faint]
      const tally = (fn, bins) => {
        const t = {}
        for (const b of bins) t[b] = [0, 0, 0, 0]
        for (const q of info) { if (q.unjudged) continue; const b = fn(q); if (!(b in t)) continue; t[b][0]++; if (q.hidden) t[b][q.behind ? 2 : 1]++; else if (q.faint) t[b][3]++ }
        return t
      }
      out.bySize = tally(q => { const r = HIDDEN_SIZES.find(([a, b]) => q.n >= a && q.n <= b); return `${r[0]}-${r[1]}` }, HIDDEN_SIZES.map(([a, b]) => `${a}-${b}`))
      out.byHeat = tally(q => q.heat < 0.25 ? 'cold' : q.heat < 0.5 ? 'cool' : q.heat < 0.75 ? 'warm' : 'hot', ['cold', 'cool', 'warm', 'hot'])
      out.bySpeed = tally(q => q.speed < 5 ? '<5' : q.speed < 20 ? '5-20' : q.speed < 60 ? '20-60' : '60+', ['<5', '5-20', '20-60', '60+'])
      out.byNear = tally(q => q.near < 2 ? '<2' : q.near < 4 ? '2-4' : q.near < 8 ? '4-8' : '8+', ['<2', '2-4', '4-8', '8+'])
      out.byDepth = tally(q => q.depth < 1 / 3 ? 'front' : q.depth < 2 / 3 ? 'middle' : 'back', ['front', 'middle', 'back'])
      out.ms = Math.round(performance.now() - t0)
      return out
    } finally {
      if (keep) { running = true; last = performance.now(); nextFrame() }
    }
  }
  // the Debug view's rings, over the lamp where each piece was at the scan: red a miss (the sim has it,
  // nothing is in front of it, the picture lacks it), orange hidden behind other lava, yellow faint, faint
  // green drawn; and the counts in the legend
  function drawHidden (r) {
    let cv = hiddenOverlay.canvas
    if (!cv) {
      cv = hiddenOverlay.canvas = document.createElement('canvas')
      Object.assign(cv.style, { position: 'fixed', inset: '0', width: '100vw', height: '100vh', pointerEvents: 'none' })
      document.body.insertBefore(cv, document.querySelector('#help'))
    }
    cv.style.display = opts.debug === 'hidden' ? '' : 'none'
    if (opts.debug !== 'hidden') return
    cv.width = canvas.width; cv.height = canvas.height
    const g = cv.getContext('2d')
    g.clearRect(0, 0, cv.width, cv.height)
    if (!r || !r.list) return
    for (const q of r.list) {
      if (q.unjudged) continue
      g.beginPath(); g.arc(q.sx, q.sy, 10 + 2 * Math.cbrt(q.n), 0, 2 * Math.PI)
      const [colour, width] = q.hidden ? (q.behind ? ['rgba(255, 150, 40, 0.9)', 2] : ['rgba(255, 30, 30, 1)', 3]) : q.faint ? ['rgba(255, 235, 60, 0.9)', 2] : ['rgba(60, 255, 120, 0.35)', 1]
      g.strokeStyle = colour; g.lineWidth = width
      g.stroke()
    }
    const row = (name, t) => `${name}: ` + Object.entries(t || {}).map(([k, v]) => `${k} ${v[1]}/${v[0]}`).join(', ')
    legend.textContent = 'Debug view: hidden pieces, scanned once a second (the lamp held for each scan). Rings: red, a miss (a free piece the sim has, nothing in front of it, not in the picture); orange, behind other lava; yellow, faint (under a third of a bead\'s area); faint green, drawn.\n' +
      `lava time ${r.time} s: ${r.pieces} pieces under 300 particles in view, ${r.misses} missed, ${r.behind} behind lava, ${r.faint} faint${r.unjudged ? `, ${r.unjudged} not judged (overlapping)` : ''}; scan ${r.ms} ms. Misses / pieces:\n` +
      [row('size', r.bySize), row('heat', r.byHeat), row('speed, spacings a second', r.bySpeed), row('spacings from big lava', r.byNear), row('depth', r.byDepth)].join('\n')
    legend.style.whiteSpace = 'pre-wrap'
  }

  // ---- Necks (Robert: "when the lava stretches, we get that too low of particle density problem and
  // nothing renders"). The lava's thin parts, from the sim: free lava (out of the cells) with under thinN
  // lava within the sim's radius (2.45 spacings; the bulk has about 70, a flat surface 32 to 48), joined
  // within the radius on two opposite sides (two neighbours at least 120 degrees apart), so a neck, a thread
  // or a thin sheet still held together by the sim, not a tip. The candidates are the particles the sim
  // itself counts under thinN (NCOUNT; FLIP N RELAX's bulk reads 99), so a scan is under a second at 600k.
  // For each in view (margin px off the screen's edges): whether the picture shows lava there (the frame
  // drawn as the lamp draws it, the background swapped for magenta, lava wherever a pixel is off it, a 3 by
  // 3 window: missed if none), the field there (read back, trilinear, as the march cuts it), and the drawn
  // radius round it (the nearest pixel without lava, in spacings: a lone droplet's bead is 0.5; under 0.25
  // is a hairline). Gaps: every neighbour within the radius, the screen segment to it sampled a pixel at a
  // time, the share without lava, as length in spacings. The neck's pixels (a disc a bead wide round each)
  // and the mask are kept under keep, so the next scan under the same key a step later counts flicker:
  // neck pixels that changed between lava and not. look, view: overrides for the draw, for A/B on the same
  // particles (look: { neck: 0 } is the lamp without Necks). Nothing here runs unless asked.
  async function neckScan ({ thinN = 24, alpha = 1, look = {}, view = {}, keep = null, field = true, margin = 24 } = {}) {
    const wasRunning = running
    running = false
    await device.queue.onSubmittedWorkDone()
    const t0 = performance.now()
    const s = sim
    try {
      const n = s.n
      const p = await s.read()
      const prev = await s.read(s.prevOffset)
      const mass = await s.readMass()
      const count = await s.readBuffer('F', s.countOffset, n * 4, Float32Array)
      const R = SIM_DEFAULTS.radius
      const at = i => [0, 1, 2].map(j => prev[4 * i + j] + (p[4 * i + j] - prev[4 * i + j]) * alpha)
      const free = []
      for (let i = 0; i < n; i++) {
        const y = p[4 * i + 1]; const z = p[4 * i + 2]
        if (y < geo.floorAt(z) - 0.5 || y > geo.ceilAt(z) + 0.5 || !(mass[i] > 0)) continue
        free.push(i)
      }
      const cells = new Map()
      const key = (a, b, c) => (a + 1024) * 4194304 + (b + 1024) * 2048 + (c + 1024)
      const cellOf = i => [Math.floor(p[4 * i] / R), Math.floor(p[4 * i + 1] / R), Math.floor(p[4 * i + 2] / R)]
      for (const i of free) { const k = key(...cellOf(i)); let l = cells.get(k); if (!l) cells.set(k, l = []); l.push(i) }
      const c = camera()
      const w = canvas.width; const h = canvas.height
      // canvas pixels, and half a spacing there
      const proj = q => {
        const r = [q[0] - c.pos[0], q[1] - c.pos[1], q[2] - c.pos[2]]
        const z = r[0] * c.fwd[0] + r[1] * c.fwd[1] + r[2] * c.fwd[2]
        if (z <= 1e-3) return null
        const x = r[0] * c.right[0] + r[1] * c.right[1] + r[2] * c.right[2]
        const y = r[0] * c.up[0] + r[1] * c.up[1] + r[2] * c.up[2]
        return [((x / (z * c.tanHalf * c.aspect)) + 1) / 2 * w, (1 - (y / z - (c.shift || 0)) / c.tanHalf) / 2 * h, 0.5 * SPACING / (z * c.tanHalf) * h / 2]
      }
      const neck = []
      for (const i of free) {
        if (count[i] >= thinN) continue
        const c0 = cellOf(i)
        const links = []
        for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let d = -1; d <= 1; d++) {
          const l = cells.get(key(c0[0] + a, c0[1] + b, c0[2] + d)); if (!l) continue
          for (const j of l) {
            if (j === i) continue
            const v = [p[4 * j] - p[4 * i], p[4 * j + 1] - p[4 * i + 1], p[4 * j + 2] - p[4 * i + 2]]
            const r = Math.hypot(...v)
            if (r < R) links.push({ j, u: v.map(x => x / r) })
          }
        }
        let both = false
        for (let a = 0; a < links.length && !both; a++) for (let b = a + 1; b < links.length; b++) { const u = links[a].u; const v = links[b].u; if (u[0] * v[0] + u[1] * v[1] + u[2] * v[2] < -0.5) { both = true; break } }
        if (!both) continue
        const q = at(i)
        if (!inView(c, q)) continue
        const sc = proj(q)
        if (!sc || sc[0] < margin || sc[1] < margin || sc[0] > w - margin || sc[1] > h - margin) continue
        neck.push({ i, q, sc, links })
      }
      // the frame, background magenta
      const bpr = Math.ceil(w * 4 / 256) * 256
      const tex = device.createTexture({ size: [w, h], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC })
      const buf = device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
      const enc = device.createCommandEncoder()
      renderer.buildField(enc, { ...fieldLook(alpha), ...look })
      renderer.drawView(enc, tex.createView(), c, { ...viewOpts(), bg: { r: 255, g: 0, b: 255 }, ...view }, geo, null, screenSize())
      enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: bpr }, [w, h])
      device.queue.submit([enc.finish()])
      await buf.mapAsync(GPUMapMode.READ)
      const px = new Uint8Array(buf.getMappedRange().slice(0))
      buf.unmap(); buf.destroy(); tex.destroy()
      const bgra = format.startsWith('bgra')
      const mask = new Uint8Array(w * h)
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const o = y * bpr + x * 4
        mask[y * w + x] = Math.max(255 - px[o + (bgra ? 2 : 0)], px[o + 1], 255 - px[o + (bgra ? 0 : 2)]) > 40 ? 1 : 0
      }
      const lavaNear = (x, y) => { const X = Math.round(x); const Y = Math.round(y); for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const xx = X + a; const yy = Y + b; if (xx >= 0 && yy >= 0 && xx < w && yy < h && mask[yy * w + xx]) return true } return false }
      const fld = field ? await renderer.readField() : null
      const fieldAt = q => {
        const gx = (q[0] - fld.origin[0]) / fld.vox - 0.5; const gy = (q[1] - fld.origin[1]) / fld.vox - 0.5; const gz = (q[2] - fld.origin[2]) / fld.vox - 0.5
        const i0 = Math.floor(gx); const j0 = Math.floor(gy); const k0 = Math.floor(gz)
        let v = 0
        for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) for (let d = 0; d < 2; d++) {
          const i = Math.min(fld.rx - 1, Math.max(0, i0 + a)); const j = Math.min(fld.ry - 1, Math.max(0, j0 + b)); const k = Math.min(fld.rz - 1, Math.max(0, k0 + d))
          v += (a ? gx - i0 : 1 - gx + i0) * (b ? gy - j0 : 1 - gy + j0) * (d ? gz - k0 : 1 - gz + k0) * fld.data[i + fld.rx * (j + fld.ry * k)]
        }
        return v
      }
      const out = { step: Math.round(s.time / FRAME), necks: neck.length, missed: 0, missedUnderIso: 0, gapSp: 0, gapLinks: 0, links: 0, fields: [], drawnR: [], list: [] }
      const neckPx = new Set()
      const seen = new Set()
      for (const e of neck) {
        const shown = lavaNear(e.sc[0], e.sc[1])
        const r = Math.max(1.5, e.sc[2])
        for (let yy = Math.floor(e.sc[1] - r); yy <= Math.ceil(e.sc[1] + r); yy++) for (let xx = Math.floor(e.sc[0] - r); xx <= Math.ceil(e.sc[0] + r); xx++) if ((xx - e.sc[0]) ** 2 + (yy - e.sc[1]) ** 2 <= r * r && xx >= 0 && yy >= 0 && xx < w && yy < h) neckPx.add(yy * w + xx)
        const f = fld ? fieldAt(e.q) : null
        if (fld) out.fields.push(f)
        // the drawn radius: the nearest pixel without lava, square rings out to 3 spacings
        const X = Math.round(e.sc[0]); const Y = Math.round(e.sc[1]); const maxR = Math.ceil(6 * e.sc[2])
        let rr = 0
        for (; rr <= maxR; rr++) {
          let open = false
          for (let a = -rr; a <= rr && !open; a++) for (const [xx, yy] of [[X + a, Y - rr], [X + a, Y + rr], [X - rr, Y + a], [X + rr, Y + a]]) if (xx >= 0 && yy >= 0 && xx < w && yy < h && !mask[yy * w + xx]) { open = true; break }
          if (open) break
        }
        out.drawnR.push(rr / (2 * e.sc[2]))
        out.list.push({ i: e.i, x: Math.round(e.sc[0]), y: Math.round(e.sc[1]), count: count[e.i], field: f, shown })
        if (!shown) { out.missed++; if (fld && f < opts.iso) out.missedUnderIso++ }
        for (const { j } of e.links) {
          const pair = Math.min(e.i, j) + ':' + Math.max(e.i, j)
          if (seen.has(pair)) continue
          seen.add(pair)
          const q2 = at(j); const s2 = proj(q2)
          if (!s2) continue
          const L = Math.hypot(q2[0] - e.q[0], q2[1] - e.q[1], q2[2] - e.q[2]) / SPACING
          const steps = Math.max(2, Math.ceil(Math.hypot(s2[0] - e.sc[0], s2[1] - e.sc[1])))
          let miss = 0
          for (let t = 0; t <= steps; t++) if (!lavaNear(e.sc[0] + (s2[0] - e.sc[0]) * t / steps, e.sc[1] + (s2[1] - e.sc[1]) * t / steps)) miss++
          out.links++
          if (miss) { out.gapLinks++; out.gapSp += L * miss / (steps + 1) }
        }
      }
      const was = keep && window['__neckScan ' + keep]
      if (was && was.w === w && was.h === h && was.step !== out.step) {
        let flips = 0; let of = 0
        for (const a of new Set([...neckPx, ...was.neckPx])) { of++; if (mask[a] !== was.mask[a]) flips++ }
        out.flicker = flips; out.flickerOf = of; out.flickerFrom = was.step
      }
      if (keep) window['__neckScan ' + keep] = { w, h, mask, neckPx, step: out.step }
      out.mask = mask
      const q = (a, f) => { if (!a.length) return null; const b = Float32Array.from(a).sort(); return +b[Math.min(b.length - 1, Math.floor(f * b.length))].toFixed(2) }
      out.summary = { step: out.step, necks: out.necks, missed: out.missed, underIso: out.missedUnderIso, gapLinks: out.gapLinks, links: out.links, gapSp: +out.gapSp.toFixed(1), fieldP05: q(out.fields, 0.05), fieldP50: q(out.fields, 0.5), lowField: out.fields.filter(f => f < 0.6).length, drawnRP10: q(out.drawnR, 0.1), drawnRP50: q(out.drawnR, 0.5), hairline: out.drawnR.filter(x => x < 0.25).length, flicker: out.flicker, flickerOf: out.flickerOf }
      out.ms = Math.round(performance.now() - t0)
      return out
    } finally {
      if (wasRunning) { running = true; last = performance.now(); nextFrame() }
    }
  }
  // Steps the lava to step N exactly (lava time N / 60), nothing drawn, at most 30 steps a submission,
  // each waited for; touchAt(step): the touches for a scripted pull (one step a submission then)
  async function stepTo (N, touchAt = null) {
    const keep = running
    running = false
    while (Math.round(sim.time / FRAME) < N) {
      const enc = device.createCommandEncoder()
      const k = touchAt ? 1 : Math.min(30, N - Math.round(sim.time / FRAME))
      for (let j = 0; j < k; j++) sim.step(enc, FRAME, simOpts(), touchAt ? touchAt(Math.round(sim.time / FRAME)) : [])
      device.queue.submit([enc.finish()])
      await device.queue.onSubmittedWorkDone()
    }
    if (keep) { running = true; last = performance.now(); nextFrame() }
    return Math.round(sim.time / FRAME)
  }

  window.tank3d = {
    neckScan,
    stepTo,
    hiddenScan,
    advance,
    debugStats,
    capture,
    trial,
    piecesOf,
    profile,
    benchFrames,
    aloneTimes,
    classes,
    device,
    opts, defaults, hidden, benchPasses, orbitCam, camera, renderer,
    get sim () { return sim },
    get geo () { return geo },
    auto,
    set (changes, rebuildAfter = true) {
      Object.assign(opts, changes)
      for (const k of ['resolution', 'detail', 'grain']) if (k in changes && !('auto' in changes)) byHand(k)
      if ('auto' in changes) autoOn()
      if ('detail' in changes && !rebuildAfter) attachField()
      for (const k of Object.keys(changes)) if (controls[k]) controls[k].set()
      if (changes.theme) applyBg()
      if ('debug' in changes) showDebug()
      if ('peek' in changes) { if (opts.peek) framePeek(); attachField() }
      if (rebuildAfter) rebuild()
      showMode()
    },
    stop () { running = false },
    resume () { if (!running) { running = true; last = performance.now(); nextFrame() } }
  }
}
