// The second 3D lava pilot: wiring, camera, pointer, panel, timing and measurement. See sim.js
// for how the 2D lamp's liquid was ported and render.js for the metaballs.
//
// Robert, of pilot one: "lol like yeah, literally, looks like poo. We should render it in a box or
// sphere that we can navigate around. The walls should be the background color, the lava should
// be the usual color gradient." Then: "then we could like, simulate standing in a lava lamp. could
// put it on vr". So the camera goes anywhere, inside the container too: orbit, pan, zoom through
// the wall, or fly; and a frame is one buildField and one drawView per eye.
// Then: "It needs ot make it like, way bigger. Like the lava should be all around the camera and be
// way bigger. like similar perspective of the character in minecraft. It should be in like a
// largeish room that is filled wall to wall with lava and it takes a while to move across the
// room." So the default scene is a room at Minecraft scale (a block is a metre, the eye 1.6 m up,
// a walk 4.3 m/s), the lava's spacing a fifth of a block, each particle drawn as a cube ("start
// at like 5x minecraft resolution ... then we could just try to metaball the cubes"), with the
// metaballs a switch away. The count is not set but follows from the room ("i like room % and
// room size as scaling factors"): room volume times Lava % over the spacing cubed.
import { createSim, PHASES as SIM_PHASES, SIM_DEFAULTS } from './sim.js'
import { createRenderer, RENDER_PHASES } from './render.js'
import { themes, readThemeLink } from './themes.js'
import { SHAPES, shapeById, containerOf, crossSection, sd as shapeSd, floorY as shapeFloorY } from './shapes.js'

const PHASES = [...SIM_PHASES, ...RENDER_PHASES]
const FRAME = 1 / 60 // the lamp's step, sim.step(FRAME) in app.js

// Robert, after trying it: "I'm not a huge fan of running through the lava. I do really like the
// way room looks in orbit mode though . This is how the box and sphere should look I think. We
// could probably do some more shapes. I also really like the way the lava touch works while
// walking thouhg, tis' really satisfying to cut the lava in 3d. I would like to be able to do that
// in orbit mode". His screenshot (checkpoint 258) was the room at Size 24 (1224 x 612 x 1224 sim
// units, 72,000 particles), Neon, Blocks, in Orbit. So Orbit is the default camera, every shape
// is that room's recipe from one set of knobs (shapes.js), and the walking cut is in Orbit under
// the pointer.
const defaults = {
  shape: 'room', // shapes.js SHAPES: room, box, sphere, cylinder, lamp, capsule, hourglass, dome
  render: 'cubes', // cubes or metaballs
  camMode: 'orbit', // orbit (the main view) or walk (first person, pointer lock)
  // Measured first, the room alone, saturated at 2560 x 1238: 24 m at 25% lava (216,000 particles)
  // a step 13.8 ms and a frame with the cubes 17.2; 20 m (125,000) 8.0 and 9.9; 16 m (64,000) 4.2
  // and 5.1.
  // The shared recipe. Size: the container's widest span across (the room's width; its height is
  // half that). 24, as in Robert's screenshot; the 32 m room was the first default.
  roomSize: 24,
  // the height (metres) gravity, max heat and cooling scale with, the same in every shape and size
  // (it was each container's own height: see sim.js createSim)
  refM: 12,
  cellDiv: 1, // grid cells a radius across (sim.js createSim); 2 measured no faster
  reorder: 30, // every this many steps the particles are put in cell order (sim.js gather1 to put3)
  shuffle: false, // bench only: spawn in a random order, as the lava is once it has mixed
  merged: true, // viscosity and conduction in one neighbour walk
  cubeList: true, // the cubes drawn from a list of exposed faces (render.js faces)
  // The pool: Robert, of the 20 m room at 25% lava: "ther'e sjust not enough room for the lava to
  // flow ... the lava is like, probably up to the users waist at the start, then the big globs are
  // like as big as the user, or maybe up to 3 times as big". So the lava is a pool poolDepth deep
  // over the floor and the room is far bigger than it.
  poolDepth: 1, // metres
  heaters: 6, // hot spots on the floor
  heaterSize: 3, // metres across
  roomFloorHeat: 0.2, // the floor's idle contact heat (2D: 0.2)
  fov: 70, // vertical, degrees, walking (Minecraft's 70); orbiting uses 40
  sens: 0.1, // degrees of turn a pixel of mouse movement
  invertY: false,
  spacingM: 0.2, // metres between particles: a fifth of a Minecraft block
  walkSpeed: 4.3, // m/s swimming (Minecraft's walk)
  glide: 0.35, // seconds the swimmer takes to come up to speed or to a stop
  shove: 1, // how much of the player's velocity the lava it moves through takes
  eyeHeight: 1.6,
  cube: 1, // a cube's size over the spacing
  snap: true, // cubes on the grid of their size: blocks, the Minecraft look; off, each on its particle
  particles: 50000,
  theme: 'Thermal',
  // the lava's share of the container's volume, at the spacing it settles to. 0.2 first: the lava
  // beaded into one lump in the middle of the floor (it does not wet the floor, and in 2D the side
  // walls hold the pool as a layer); at 0.35 it lies as a pool wall to wall and lifts blobs out of
  // it. Pieces over 120 lava seconds, sampled every 4: 0.2 gave a mean of 1.27 to 2.0 (two runs),
  // one piece 23 and 9 of 30 samples; 0.35 gave 1.5, one piece 18 of 30, the largest down to 0.60
  fill: 0.35,
  heat: 1,
  cooling: 1,
  topCool: 0,
  gravity: 1,
  viscosity: SIM_DEFAULTS.viscosity,
  wobble: SIM_DEFAULTS.wobble,
  kick: SIM_DEFAULTS.kick,
  conduction: SIM_DEFAULTS.conduction,
  near: 1,
  settle: 1,
  pace: 0.45, // the lamp's default Pace: steps per 60 Hz frame
  blob: 1.7,
  iso: 0.5,
  detail: 2, // field voxels a spacing for the metaballs in the box and sphere; the room uses roomDetail
  // In the room a spacing a voxel: at 2 the 20 m room's field was 208 x 108 x 208 and took 9.5 ms
  // to build, 7.4 to march (24 m: 15.8 and 9.1); at 1 an eighth of the voxels, and the blobs are
  // metres across, many voxels each.
  roomDetail: 1, // now every shape: they are all room sized
  pixelScale: 1,
  spec: 0.18,
  rim: 0.25,
  diffuse: 0.4,
  wall: 0.16,
  edge: 0.018,
  paused: false,
  fly: false,
  measure: true,
  offscreen: false,
  repeat: 1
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
  device.addEventListener('uncapturederror', e => { console.error('lava3d2', e.error.message); status.textContent = e.error.message })

  const canvas = document.querySelector('canvas')
  const ctx = canvas.getContext('webgpu')
  const format = navigator.gpu.getPreferredCanvasFormat()
  ctx.configure({ device, format, alphaMode: 'opaque' })

  const opts = { ...defaults }
  const linked = readThemeLink()
  const themeList = linked ? [{ ...linked, name: linked.name + ' (link)' }, ...themes] : themes
  if (linked) opts.theme = themeList[0].name
  const theme = () => themeList.find(t => t.name === opts.theme) || themes[0]
  function applyBg () {
    const b = theme().bgColor
    document.body.style.background = `rgb(${b.r},${b.g},${b.b})`
    const light = 0.2126 * b.r + 0.7152 * b.g + 0.0722 * b.b > 128
    document.body.classList.toggle('light', light)
  }
  applyBg()

  const renderer = createRenderer(device, format)
  let sim = null
  // The container from the count: the lava at its rest spacing (SIM_DEFAULTS.spacingRatio, measured)
  // fills opts.fill of it. The box is three quarters as wide and deep as it is tall; the sphere's
  // diameter is the height.
  const spacing = () => SIM_DEFAULTS.radius / SIM_DEFAULTS.spacingRatio
  // sim units a metre: the liquid's own spacing (10.2 units) is spacingM metres
  const perMetre = () => spacing() / opts.spacingM
  // The count from the recipe: Pool metres of lava over the shape's widest cross section.
  const roomCount = (shape = opts.shape) => Math.round(crossSection(shape, opts.roomSize) * opts.poolDepth / opts.spacingM ** 3)
  const container = (shape = opts.shape) => ({ id: shape, ...containerOf(shape, opts.roomSize * perMetre()) })
  let due = 0
  let stepped = 0
  const history = []
  function rebuild () {
    // swimming, a new scene (or size, or Reset) keeps the swimmer where they are, in metres, held in
    // the new shape's box; otherwise the camera starts over
    const swimEye = sim && opts.camMode === 'swim' ? camera().pos.map(x => x / perMetre()) : null
    if (sim) sim.destroy()
    const n = roomCount()
    sim = createSim(device, { n, cellDiv: opts.cellDiv, merged: opts.merged, reorder: opts.reorder, shuffle: opts.shuffle, shape: container(), heaters: { count: opts.heaters, size: opts.heaterSize * perMetre(), ground: shapeById(opts.shape).ground }, floorHeat: opts.roomFloorHeat, refHeight: opts.refM * perMetre() })
    sim.scene = opts.shape
    renderer.attach(sim, spacing(), opts.roomDetail)
    due = 0
    stepped = 0
    history.length = 0
    if (swimEye) {
      const eye = swimEye.map(x => x * perMetre())
      holdInBox(eye)
      player.vel = [0, 0, 0]
      player.moved = [0, 0, 0]
      cam.target = add(eye, offsetDir(), -cam.dist)
    } else frameCam()
  }

  // ---- timing: timestamp queries per phase when the adapter has them
  const timing = { pass: Object.fromEntries(PHASES.map(p => [p, 0])), cpuFrame: 16, stepsPerFrame: 0 }
  let querySet, resolveBuf, readBuf, readBusy = false
  const frameListeners = new Set()
  if (canTime) {
    querySet = device.createQuerySet({ type: 'timestamp', count: PHASES.length * 2 })
    resolveBuf = device.createBuffer({ size: PHASES.length * 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
    readBuf = device.createBuffer({ size: PHASES.length * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
  }
  const timed = name => {
    if (!canTime) return {}
    const k = PHASES.indexOf(name)
    return { timestampWrites: { querySet, beginningOfPassWriteIndex: 2 * k, endOfPassWriteIndex: 2 * k + 1 } }
  }
  const untimed = () => ({})

  // ---- camera: a target, a distance, yaw and pitch. The eye can be anywhere: zooming in past the
  // nearest distance carries the target forward, so the eye passes through the wall; fly mode
  // turns about the eye and moves it with the keys.
  const cam = { target: [0, 0, 0], dist: 1, yaw: 0.6, pitch: 0.25, fov: 40 * Math.PI / 180 }
  const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s]
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const norm = a => { const l = Math.hypot(...a); return a.map(x => x / l) }
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  // Swim's bounds (Robert: "we should be in a bounding box maybe twice the size so we can fly out and
  // look at the whole thing"), first twice the container on each axis, now the cube below.
  // holdInBox clamps an eye into it and stops the swimmer on the axes it hit.
  // A cube for every shape (Robert: "it should always be a square regardless of the lamp shape, and it
  // should actually be bigger also, like big enough that we can zoom far enough away that the lamp only
  // fills ~1/2 the height of the screen"): centred on the container, its half side the container's
  // largest span over the tangent of half the swim FOV, plus half that span, so from the box's face the
  // container takes about half the screen's height.
  const swimHalf = () => { const m = Math.max(sim.width, sim.height, sim.depth); return m / Math.tan(opts.fov * Math.PI / 360) + m / 2 }
  const swimBox = () => { const h = swimHalf(); const cy = sim.height / 2; return { lo: [-h, cy - h, -h], hi: [h, cy + h, h] } }
  function holdInBox (eye) {
    const { lo, hi } = swimBox()
    for (let i = 0; i < 3; i++) {
      if (eye[i] < lo[i]) { eye[i] = lo[i]; if (player.vel[i] < 0) player.vel[i] = 0 }
      if (eye[i] > hi[i]) { eye[i] = hi[i]; if (player.vel[i] > 0) player.vel[i] = 0 }
    }
    return eye
  }
  function frameCam (fromOrbit = false) {
    if (opts.camMode === 'swim') {
      // Outside the container looking at its middle, from the side the orbit was looking from (or
      // the orbit's starting side, from View), nine tenths of the way out to the swim box. It was
      // the room's spawn for every shape: on the floor 1.62 m up near one wall, which in the
      // sphere, the capsule and the lamp is under the pool (their 1 m of lava over the widest
      // span stands 3 to 3.6 m deep in a bowl or a narrow base), so Swim began buried in lava.
      if (!fromOrbit) { cam.yaw = 0.6; cam.pitch = 0.25 }
      player.vel = [0, 0, 0]
      player.moved = [0, 0, 0]
      const mid = [0, sim.height / 2, 0]
      const e = offsetDir()
      const half = [swimHalf(), swimHalf(), swimHalf()]
      const out = Math.min(...[0, 1, 2].map(i => Math.abs(e[i]) > 1e-6 ? half[i] / Math.abs(e[i]) : Infinity)) * 0.9
      cam.dist = 0.05 * perMetre()
      cam.target = add(add(mid, e, out), e, -cam.dist)
      return
    }
    cam.yaw = 0.6; cam.pitch = 0.25
    cam.target = [0, sim.height * 0.45, 0]
    // as the room was framed (2.35 heights off), farther for a tall shape and for a window narrower
    // than about 4:3 (a portrait window cut the room's sides off)
    cam.dist = Math.max(sim.height, sim.width * (shapeById(opts.shape).round ? 0.68 : 0.5)) * 2.35 * Math.max(1, 1.3 * canvas.height / canvas.width)
  }
  const offsetDir = () => [Math.cos(cam.pitch) * Math.sin(cam.yaw), Math.sin(cam.pitch), Math.cos(cam.pitch) * Math.cos(cam.yaw)]
  function camera (aspect = canvas.width / canvas.height) {
    const e = offsetDir()
    const pos = add(cam.target, e, cam.dist)
    const fwd = e.map(x => -x)
    const right = norm(cross(fwd, [0, 1, 0]))
    const up = cross(right, fwd)
    const fov = opts.camMode === 'swim' ? opts.fov * Math.PI / 180 : cam.fov
    return { pos, fwd, right, up, tanHalf: Math.tan(fov / 2), aspect }
  }
  function rayAt (c, x, y) {
    const rect = canvas.getBoundingClientRect()
    const u = ((x - rect.left) / rect.width) * 2 - 1
    const v = 1 - ((y - rect.top) / rect.height) * 2
    const d = norm([0, 1, 2].map(i => c.fwd[i] + u * c.tanHalf * c.aspect * c.right[i] + v * c.tanHalf * c.up[i]))
    return { o: c.pos, d }
  }
  function orbit (dx, dy) {
    if (opts.camMode === 'swim' || opts.fly) {
      // look: turn about the eye
      // Mouse right turns right, mouse up looks up, as Minecraft (pitch here is down positive); it
      // was the other way up and 0.29 degrees a pixel (Robert: "the look is inverted on the mouse
      // with is awful. The look is way too sensitive")
      const pos = camera().pos
      const k = opts.sens * Math.PI / 180
      cam.yaw -= dx * k
      cam.pitch = Math.max(-1.55, Math.min(1.55, cam.pitch + dy * k * (opts.invertY ? -1 : 1)))
      cam.target = add(pos, offsetDir(), -cam.dist)
    } else {
      cam.yaw -= dx * 0.008
      cam.pitch = Math.max(-1.55, Math.min(1.55, cam.pitch + dy * 0.006))
    }
  }
  function pan (dx, dy) {
    const c = camera()
    const k = 2 * cam.dist * c.tanHalf / canvas.getBoundingClientRect().height
    cam.target = add(add(cam.target, c.right, -dx * k), c.up, dy * k)
  }
  function zoom (f) {
    const minDist = sim.height * 0.04
    const maxDist = sim.height * 8
    const c = camera()
    const want = cam.dist * f
    if (f < 1 && want < minDist) {
      // carry the target forward by what the distance cannot take
      const travel = cam.dist - want
      const newDist = Math.max(minDist, Math.min(cam.dist, want))
      cam.target = add(cam.target, c.fwd, travel - (cam.dist - newDist))
      cam.dist = newDist
    } else cam.dist = Math.min(maxDist, want)
  }
  // Held keys by physical key, not by the character typed (Robert: "sometimes, when exiting the locked
  // cursor, the direction gets stuck held down"): a key's character can differ between its press and
  // its release (shift, option), which left the press in the set; a Mac sends no release for keys let
  // go while command is down; and a release can be lost while the page lets go of the pointer. So keys
  // are named from e.code, and everything held is dropped on command's release, on leaving pointer
  // lock, when the page is hidden and when the window loses focus.
  const keyName = e => {
    const c = e.code || ''
    if (c.startsWith('Key')) return c.slice(3).toLowerCase()
    if (c === 'Space') return ' '
    if (c.startsWith('Shift')) return 'shift'
    if (c.startsWith('Arrow')) return 'arrow' + c.slice(5).toLowerCase()
    return (e.key || '').toLowerCase()
  }
  const keys = new Set()
  addEventListener('keydown', e => {
    if (e.target.closest && e.target.closest('#panel')) return
    if (e.metaKey) return
    keys.add(keyName(e))
    if (e.code === 'Space' && opts.camMode === 'swim') e.preventDefault()
  })
  addEventListener('keyup', e => { if (e.key === 'Meta') keys.clear(); else keys.delete(keyName(e)) })
  addEventListener('blur', () => keys.clear())
  document.addEventListener('visibilitychange', () => keys.clear())
  document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement) keys.clear() })
  // The player, swimming. Walking first (Minecraft's walk, gravity, a 1.25 m jump, F to fly);
  // Robert: "I want walk mode still, but Irealized the issue is that I don't want to be stuck ot he
  // ground. should be more like swimming in the ocean in minecraft without any bouyuancy for me".
  // So no gravity and no buoyancy: W swims where the eye looks (up and down too), A and D strafe,
  // space rises, shift sinks, and the body eases toward that velocity over Glide seconds (a
  // water-like start and stop), staying where it stops. It swims through the walls (see below);
  // Minecraft's body (0.6 m wide, 1.8 m tall, the eye 1.62 m over the
  // feet) is the capsule that pushes the lava; the lava does not push the player. Orbit: no body;
  // WASD QE move the target.
  const player = { vel: [0, 0, 0], moved: [0, 0, 0] }
  const EYE = 1.62
  function flyKeys (dt) {
    const c = camera()
    if (opts.camMode !== 'swim') {
      player.moved = [0, 0, 0]
      if (!keys.size) return
      const speed = sim.height * 0.45 * (keys.has('shift') ? 3 : 1) * dt
      let move = [0, 0, 0]
      if (keys.has('w') || keys.has('arrowup')) move = add(move, c.fwd)
      if (keys.has('s') || keys.has('arrowdown')) move = add(move, c.fwd, -1)
      if (keys.has('d') || keys.has('arrowright')) move = add(move, c.right)
      if (keys.has('a') || keys.has('arrowleft')) move = add(move, c.right, -1)
      if (keys.has('e') || keys.has(' ')) move = add(move, [0, 1, 0])
      if (keys.has('q')) move = add(move, [0, -1, 0])
      if (Math.hypot(...move) > 0) cam.target = add(cam.target, norm(move), speed)
      return
    }
    const m = perMetre()
    let want = [0, 0, 0]
    if (keys.has('w') || keys.has('arrowup')) want = add(want, c.fwd)
    if (keys.has('s') || keys.has('arrowdown')) want = add(want, c.fwd, -1)
    if (keys.has('d') || keys.has('arrowright')) want = add(want, c.right)
    if (keys.has('a') || keys.has('arrowleft')) want = add(want, c.right, -1)
    if (keys.has(' ') || keys.has('e')) want = add(want, [0, 1, 0])
    if (keys.has('shift') || keys.has('q')) want = add(want, [0, -1, 0])
    const wl = Math.hypot(...want)
    if (wl > 0) want = want.map(x => x / wl * opts.walkSpeed)
    const ease = Math.min(1, dt / Math.max(0.02, opts.glide))
    player.vel = player.vel.map((v, i) => v + (want[i] - v) * ease)
    const eye0 = c.pos
    let eye = add(eye0, player.vel, dt * m)
    // Through the container's walls, floor and ceiling (Robert: "we should not be limited by the
    // walls and floors and ceiling. instead we should be in a bounding box maybe twice the size so we
    // can fly out and look at the whole thing"): held only in the swim cube (swimBox). Outside the
    // container the body touches no lava.
    holdInBox(eye)
    const d = sub(eye, eye0)
    cam.target = add(cam.target, d)
    player.moved = add(player.moved, d)
  }
  // The body for the sim: the capsule round the eye, moving as the eye moved since the last step.
  let playerT = 0
  function playerBody (stepDt) {
    if (opts.camMode !== 'swim' || !(opts.shove > 0)) { player.moved = [0, 0, 0]; return null }
    const m = perMetre()
    const eye = camera().pos
    const now = performance.now()
    const real = Math.max(1e-3, (now - playerT) / 1000)
    playerT = now
    // the eye's move over the real time since the last step, as a speed in lava time (the lava runs
    // at pace lava seconds a real second)
    const v = player.moved.map(x => x / real / Math.max(0.05, opts.pace))
    player.moved = [0, 0, 0]
    const r = 0.3 * m
    return { a: [eye[0], eye[1] - (EYE - 0.3) * m, eye[2]], b: [eye[0], eye[1] + 0.18 * m - r, eye[2]], radius: r, v: v.map(x => Math.max(-3000, Math.min(3000, x))), shove: opts.shove }
  }

  // ---- pointer. Orbit: drag cuts (push, Walk's hold click: the lava along the ray under the
  // pointer is pushed out from it, at any depth), right drag (or control drag) heats, option or
  // middle drag orbits, shift drag pans, the wheel or a pinch zooms; on a trackpad a two finger drag
  // orbits (shift with it pans). Touch: one finger cuts, two fingers orbit and pinch. Walk: click
  // to look, hold click pushes, right click heats, at the screen's centre.
  const pointers = new Map()
  const tool = { mode: null, x: 0, y: 0, vel: [0, 0, 0] }
  let pinch = null
  canvas.addEventListener('contextmenu', e => e.preventDefault())
  canvas.addEventListener('mousedown', e => { if (e.button === 1) e.preventDefault() }) // no autoscroll
  const locked = () => document.pointerLockElement === canvas
  document.addEventListener('pointerlockchange', () => { lockedAt = performance.now(); document.body.classList.toggle('locked', locked()); if (!locked()) tool.mode = null })
  let lockedAt = 0
  document.addEventListener('mousemove', e => {
    if (!locked()) return
    // the first moves after the lock engages can carry the whole jump of the pointer: skipped, and
    // any single move clamped
    if (performance.now() - lockedAt < 120) return
    orbit(Math.max(-120, Math.min(120, e.movementX)), Math.max(-120, Math.min(120, e.movementY)))
  })
  document.addEventListener('mousedown', e => {
    if (!locked()) return
    tool.mode = e.button === 2 || e.altKey ? 'heat' : 'push'
    const r = canvas.getBoundingClientRect()
    tool.x = r.left + r.width / 2; tool.y = r.top + r.height / 2
    tool.vel = [0, 0, 0]
  })
  document.addEventListener('mouseup', () => { if (locked()) tool.mode = null })
  canvas.addEventListener('pointerdown', e => {
    if (locked()) return
    const walk = opts.camMode === 'swim'
    if (walk && e.pointerType === 'mouse' && e.button === 0 && !e.shiftKey && !e.altKey && canvas.requestPointerLock) {
      // Click to look about (Esc lets go); a failed lock leaves drag to look
      try { const p = canvas.requestPointerLock(); if (p && p.catch) p.catch(() => {}) } catch (err) {}
    }
    try { canvas.setPointerCapture(e.pointerId) } catch (err) {}
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()]
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }
      tool.mode = null
      return
    }
    if (walk) tool.mode = e.button === 2 || e.ctrlKey ? 'pan' : e.shiftKey ? 'push' : e.altKey ? 'heat' : 'orbit'
    else if (e.pointerType === 'touch') tool.mode = 'push'
    else tool.mode = e.button === 1 || e.altKey ? 'orbit' : e.shiftKey ? 'pan' : e.button === 2 || e.ctrlKey ? 'heat' : e.button === 0 ? 'push' : null
    tool.x = e.clientX; tool.y = e.clientY
    tool.vel = [0, 0, 0]
  })
  canvas.addEventListener('pointermove', e => {
    const p = pointers.get(e.pointerId)
    if (!p) return
    p.x = e.clientX; p.y = e.clientY
    if (pointers.size === 2 && pinch) {
      const [a, b] = [...pointers.values()]
      const d = Math.hypot(a.x - b.x, a.y - b.y)
      const mx = (a.x + b.x) / 2
      const my = (a.y + b.y) / 2
      if (d > 0 && pinch.d > 0) zoom(pinch.d / d)
      // two fingers: orbit, as a trackpad's two finger drag (walking: pan, as before)
      if (opts.camMode === 'swim') pan(mx - pinch.mx, my - pinch.my); else orbit(mx - pinch.mx, my - pinch.my)
      pinch = { d, mx, my }
      return
    }
    const dx = e.clientX - tool.x
    const dy = e.clientY - tool.y
    if (tool.mode === 'orbit') orbit(dx, dy)
    else if (tool.mode === 'pan') pan(dx, dy)
    // push and heat: the ray follows the pointer; as in Walk the tool has no velocity of its own,
    // the cut is the ray sweeping through the lava
    tool.x = e.clientX; tool.y = e.clientY
  })
  const lift = e => {
    pointers.delete(e.pointerId)
    if (pointers.size < 2) pinch = null
    // from two fingers to one: nothing until the last lifts (no stray cut)
    if (pointers.size === 0 || pointers.size === 1) tool.mode = null
  }
  canvas.addEventListener('pointerup', lift)
  canvas.addEventListener('pointercancel', lift)
  // The wheel: a mouse wheel zooms, a trackpad's pinch (the wheel with control) zooms, a trackpad's
  // two finger drag orbits (with shift, pans). A mouse is told from a trackpad by the gesture's first
  // event: a mouse notch has wheelDeltaY in whole 120s (or line deltas); a trackpad's is -3 deltaY.
  let wheelKind = null
  let wheelT = 0
  canvas.addEventListener('wheel', e => {
    e.preventDefault()
    // walking, the wheel sets the walk speed (Minecraft's 4.3 m/s to start)
    if (opts.camMode === 'swim') { opts.walkSpeed = Math.max(0.25, Math.min(60, opts.walkSpeed * Math.exp(-e.deltaY * 0.002))); if (sliders.walkSpeed) { sliders.walkSpeed.r.value = opts.walkSpeed; sliders.walkSpeed.show() } return }
    const now = performance.now()
    if (now - wheelT > 250) wheelKind = e.deltaMode !== 0 || (e.wheelDeltaY && e.wheelDeltaY % 120 === 0 && !e.deltaX) ? 'mouse' : 'pad'
    wheelT = now
    if (e.ctrlKey) zoom(Math.exp(e.deltaY * 0.01))
    else if (wheelKind === 'mouse') zoom(Math.exp(e.deltaY * 0.0012))
    else if (e.shiftKey) pan(-e.deltaX, -e.deltaY)
    else orbit(-e.deltaX, -e.deltaY)
  }, { passive: false })

  // ---- panel
  const panel = document.querySelector('#panel')
  // A choice made or a button pressed gives the keyboard back to the lamp: the keys are ignored
  // while the panel has focus, so after picking a scene W did nothing until the canvas was clicked
  // (and an arrow key on the focused Scene changed the shape). Sliders keep it for their arrows.
  panel.addEventListener('change', e => { if (e.target.tagName === 'SELECT') e.target.blur() })
  panel.addEventListener('click', e => { const b = e.target.closest('button'); if (b) b.blur() })
  const readout = document.querySelector('#readout')
  function select (label, key, choices, onChange) {
    const row = document.createElement('label')
    row.className = 'row'
    const name = document.createElement('span')
    name.textContent = label
    const s = document.createElement('select')
    s.autocomplete = 'off' // a reload must not restore an old choice behind opts' back
    for (const [value, text] of choices) {
      const o = document.createElement('option')
      o.value = String(value); o.textContent = text
      if (String(value) === String(opts[key])) o.selected = true
      s.append(o)
    }
    s.addEventListener('change', () => { opts[key] = typeof opts[key] === 'number' ? Number(s.value) : s.value; onChange && onChange() })
    row.append(name, s)
    panel.append(row)
    row.select = s
    return row
  }
  const sliders = {}
  function slider (label, key, min, max, stepSize, onChange) {
    const row = document.createElement('label')
    row.className = 'row'
    const name = document.createElement('span')
    name.textContent = label
    const out = document.createElement('output')
    const r = document.createElement('input')
    Object.assign(r, { autocomplete: 'off', type: 'range', min, max, step: stepSize, value: opts[key] })
    const show = () => { out.textContent = Number(opts[key]).toFixed(stepSize < 0.1 ? 2 : stepSize < 1 ? 1 : 0) }
    r.addEventListener('input', () => { opts[key] = Number(r.value); show(); if (onChange) showScene() })
    if (onChange) r.addEventListener('change', onChange)
    show()
    row.append(name, r, out)
    panel.append(row)
    sliders[key] = { r, show }
    return row
  }
  function toggle (label, key, onChange) {
    const b = document.createElement('button')
    b.textContent = label
    const show = () => { b.className = opts[key] ? 'on' : '' }
    b.addEventListener('click', () => { opts[key] = !opts[key]; show(); onChange && onChange() })
    show()
    return b
  }
  const scene = select('Scene', 'shape', SHAPES.map(x => [x.id, x.name]), () => { rebuild(); showScene() })
  select('Render', 'render', [['cubes', 'Cubes'], ['metaballs', 'Metaballs']])
  const roomRows = []
  roomRows.push(slider('Size m', 'roomSize', 8, 48, 1, rebuild))
  roomRows.push(slider('Pool m', 'poolDepth', 0.2, 4, 0.1, rebuild))
  roomRows.push(slider('Heaters', 'heaters', 1, 24, 1, rebuild))
  roomRows.push(slider('Heater m', 'heaterSize', 1, 8, 0.5, rebuild))
  roomRows.push(select('Spacing', 'spacingM', [[0.1, '0.1 m'], [0.15, '0.15 m'], [0.2, '0.2 m'], [0.25, '0.25 m'], [0.3, '0.3 m'], [0.4, '0.4 m'], [0.5, '0.5 m']], rebuild))
  const countRow = document.createElement('div')
  countRow.className = 'count'
  panel.append(countRow)
  function showScene () {
    if (detailRow) detailRow.select.value = String(opts.roomDetail)
    const c = containerOf(opts.shape, opts.roomSize)
    const m = x => +x.toFixed(1)
    countRow.textContent = `${roomCount().toLocaleString()} particles: ${m(c.width)} m across, ${m(c.height)} m tall, ${opts.poolDepth} m of pool, ${opts.spacingM} m apart`
  }
  const themeRow = select('Theme', 'theme', themeList.map(t => [t.name, t.name]), applyBg)
  slider('Heat', 'heat', 0, 6, 0.05)
  slider('Cooling', 'cooling', 0, 3, 0.05)
  slider('Top cool', 'topCool', 0, 4, 0.1)
  slider('Gravity', 'gravity', 0.3, 2, 0.05)
  slider('Viscosity', 'viscosity', 0, 100, 1)
  slider('Inertia', 'wobble', 0, 2, 0.01)
  slider('Blob size', 'blob', 1, 3, 0.05)
  slider('Speed', 'pace', 0, 2, 0.05)
  slider('Swim m/s', 'walkSpeed', 0.25, 30, 0.05)
  slider('Glide s', 'glide', 0.02, 2, 0.01)
  slider('Shove', 'shove', 0, 3, 0.05)
  slider('FOV', 'fov', 40, 110, 1)
  slider('Look', 'sens', 0.02, 0.5, 0.01)
  // the metaball field's voxels a spacing: one knob, read as roomDetail in the room
  const detailRow = select('Detail', 'roomDetail', [[1, 'coarse'], [1.5, 'medium'], [2, 'fine'], [3, 'finest']], () => renderer.attach(sim, spacing(), opts.roomDetail))
  select('Pixels', 'pixelScale', [[0.5, '0.5x'], [0.75, '0.75x'], [1, '1x'], [devicePixelRatio, devicePixelRatio + 'x']], resize)
  const buttons = document.createElement('div')
  buttons.className = 'modes'
  const flyB = document.createElement('button')
  const help = document.querySelector('#help')
  function showMode () {
    flyB.textContent = opts.camMode === 'swim' ? 'Swim' : 'Orbit'
    canvas.style.cursor = opts.camMode === 'swim' ? 'grab' : 'crosshair'
    help.textContent = opts.camMode === 'swim'
      ? 'Swim: click to look (Esc lets go), hold click: push, right click: heat, W where you look, A D strafe, space up, shift down, wheel: swim speed'
      : 'Drag: cut the lava, right drag: heat, option or middle drag: orbit, shift drag: pan, wheel or pinch: zoom, trackpad two fingers: orbit. Touch: one finger cuts, two orbit and pinch'
  }
  function setCamMode (mode) {
    opts.camMode = mode
    showMode()
    flyB.className = mode === 'swim' ? 'on' : ''
    if (mode !== 'swim' && document.pointerLockElement) document.exitPointerLock()
  }
  flyB.title = 'Orbit, or swim (first person: click to look, WASD, space and shift)'
  flyB.addEventListener('click', () => { setCamMode(opts.camMode === 'swim' ? 'orbit' : 'swim'); frameCam(true) })
  setCamMode(opts.camMode)
  const pauseB = toggle('Pause', 'paused')
  const snapB = toggle('Grid', 'snap')
  const invertB = toggle('Inv Y', 'invertY')
  invertB.title = 'Invert the mouse look up and down'
  snapB.title = 'Cubes on a grid (blocks) or each on its particle'
  const reset = document.createElement('button')
  reset.textContent = 'Reset'
  reset.addEventListener('click', rebuild)
  const home = document.createElement('button')
  home.textContent = 'View'
  home.title = 'Back to the outside view'
  home.title = 'Back to the start of this camera'
  home.addEventListener('click', () => frameCam())
  buttons.append(flyB, snapB, invertB, pauseB, home, reset)
  panel.append(buttons)

  function resize () {
    const s = opts.pixelScale
    canvas.width = Math.max(1, Math.round(innerWidth * s))
    canvas.height = Math.max(1, Math.round(innerHeight * s))
  }
  addEventListener('resize', resize)
  resize()
  rebuild()
  showScene()

  // ---- loop
  const simOpts = () => ({ spots: opts.spots ?? undefined, heat: opts.heat, cooling: opts.cooling, topCool: opts.topCool, gravity: opts.gravity, viscosity: opts.viscosity, wobble: opts.wobble, kick: opts.kick, conduction: opts.conduction, near: opts.near, settle: opts.settle })
  const viewOpts = () => ({ list: opts.cubeList, mode: opts.render, cube: opts.cube, snap: opts.snap, iso: opts.iso, bg: theme().bgColor, wall: opts.wall, spec: opts.spec, rim: opts.rim, diffuse: opts.diffuse, edge: opts.edge })
  let last = performance.now()
  let frame = 0
  let running = true
  let lastMeasure = 0
  let measuring = false
  function touches (c) {
    if (!tool.mode || tool.mode === 'orbit' || tool.mode === 'pan') return []
    const r = rayAt(c, tool.x, tool.y)
    // the radius Walk's cut had in Robert's 24 m room (0.06 of its 12 m height, 0.72 m), the same in
    // every shape and camera
    const t = { o: r.o, d: r.d, v: tool.vel.map(v => Math.max(-2000, Math.min(2000, v))), radius: sim.refHeight * 0.06, mode: tool.mode === 'push' ? 1 : 2, strength: 1 }
    tool.vel = tool.vel.map(v => v * 0.6)
    return [t]
  }
  // offscreen: march into a texture of the canvas size instead of the canvas, for timing (a render
  // pass on the canvas has its timestamps include the wait for the canvas texture, pilot one found)
  let offscreen = null
  function target () {
    if (!opts.offscreen) return ctx.getCurrentTexture().createView()
    if (!offscreen || offscreen.width !== canvas.width || offscreen.height !== canvas.height) {
      if (offscreen) offscreen.destroy()
      offscreen = device.createTexture({ size: [canvas.width, canvas.height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT })
    }
    return offscreen.createView()
  }
  function tick (now) {
    if (!running) return
    const dtMs = Math.min(100, now - last)
    last = now
    timing.cpuFrame = timing.cpuFrame * 0.9 + dtMs * 0.1
    flyKeys(dtMs / 1000)
    const c = camera()
    const encoder = device.createCommandEncoder()
    // the lamp's pace: steps due at pace per 60 Hz frame, at most three a frame
    if (!opts.paused) due += opts.pace * dtMs / 1000 * 60
    const steps = Math.min(3, Math.floor(due))
    if (steps === 3) due = Math.min(due, 3)
    due -= steps
    const list = touches(c)
    for (let rep = 1; rep < opts.repeat; rep++) {
      // measuring: the whole frame K times over, one step each, the GPU kept busy (see bench)
      sim.step(encoder, FRAME, simOpts(), list)
      renderer.buildField(encoder, { blob: opts.blob, alpha: 1, gravity: sim.gravity * opts.gravity, theme: theme() })
      renderer.drawView(encoder, target(), c, viewOpts(), { size: [canvas.width, canvas.height] })
    }
    const benchStep = opts.repeat > 1 ? 1 : 0
    if (steps > 0 || benchStep > 0) sim.setPlayer(playerBody())
    for (let k = 0; k < Math.max(steps, benchStep); k++) sim.step(encoder, FRAME, simOpts(), list, k === Math.max(steps, benchStep) - 1 ? timed : untimed)
    stepped += steps
    timing.stepsPerFrame = timing.stepsPerFrame * 0.95 + steps * 0.05
    // the cubes need no field: only the look (the gradient and the ease between steps)
    const look = { blob: opts.blob, alpha: Math.min(1, due), gravity: sim.gravity * opts.gravity, theme: theme() }
    if (opts.render === 'cubes') { if (opts.snap) renderer.buildCubes(encoder, look, timed); else renderer.setLook(look) } else renderer.buildField(encoder, look, timed)
    renderer.drawView(encoder, target(), c, viewOpts(), { size: [canvas.width, canvas.height], passes: timed })
    const read = canTime && !readBusy
    const simTimed = steps > 0 || benchStep > 0
    if (read) {
      encoder.resolveQuerySet(querySet, 0, PHASES.length * 2, resolveBuf, 0)
      encoder.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, PHASES.length * 16)
    }
    device.queue.submit([encoder.finish()])
    if (read) {
      readBusy = true
      readBuf.mapAsync(GPUMapMode.READ).then(() => {
        const q = new BigInt64Array(readBuf.getMappedRange())
        const sample = { simTimed }
        PHASES.forEach((p, k) => {
          if (!simTimed && SIM_PHASES.includes(p)) return
          const ms = Number(q[2 * k + 1] - q[2 * k]) / 1e6
          if (!(ms >= 0 && ms < 1000)) return
          sample[p] = ms
          timing.pass[p] = timing.pass[p] * 0.9 + ms * 0.1
        })
        readBuf.unmap()
        readBusy = false
        for (const f of frameListeners) f(sample)
      }).catch(() => { readBusy = false })
    }
    frame++
    if (frame % 10 === 0) showReadout()
    // the pieces are counted on a metaball field read back to the page: at 1.2 million particles
    // (0.1 m) that is an 18 million voxel field splatted and copied out every 3 s, so only to 300k
    if (opts.measure && sim.n <= 300000 && !measuring && now - lastMeasure > 3000) {
      lastMeasure = now
      measuring = true
      pieces().then(p => { history.push({ t: +(sim.time).toFixed(1), ...p }); if (history.length > 400) history.shift() }).finally(() => { measuring = false })
    }
    requestAnimationFrame(tick)
  }
  function showReadout () {
    const simMs = SIM_PHASES.reduce((s, p) => s + timing.pass[p], 0)
    const drawMs = RENDER_PHASES.reduce((s, p) => s + timing.pass[p], 0)
    const f = renderer.field
    const h = history[history.length - 1]
    const lines = [
      `${sim.n.toLocaleString()} particles in a ${sim.shape} ${Math.round(sim.width)} x ${Math.round(sim.height)} x ${Math.round(sim.depth)}, field ${f.rx}x${f.ry}x${f.rz}, ${canvas.width}x${canvas.height} px`,
      `frame ${timing.cpuFrame.toFixed(1)} ms (${(1000 / timing.cpuFrame).toFixed(0)} fps), ${timing.stepsPerFrame.toFixed(2)} steps a frame, lava time ${sim.time.toFixed(1)} s`
    ]
    if (canTime) {
      lines.push(`GPU step ${simMs.toFixed(2)} ms: ` + SIM_PHASES.map(p => `${p} ${timing.pass[p].toFixed(2)}`).join(', '))
      lines.push(`GPU draw ${drawMs.toFixed(2)} ms: ` + RENDER_PHASES.map(p => `${p} ${timing.pass[p].toFixed(2)}`).join(', '))
    } else lines.push('no timestamp queries on this adapter')
    if (h) lines.push(`pieces ${h.pieces} (${h.free} free of the floor), largest ${h.largest}, of 1% or more ${h.big}`)
    const eye = camera().pos
    const inside = shapeSd(container(sim.scene), ...eye) < 0
    if (inside) lines.push('eye inside the container')
    readout.textContent = lines.join('\n')
  }
  requestAnimationFrame(tick)
  status.textContent = ''

  // ---- measuring

  // Separate pieces of lava, as drawn: the field's voxels at or over the iso level, joined face to
  // face. A piece counts from 0.1% of the lava's voxels (smaller is a stray or two); free means its
  // lowest voxel is more than two spacings above the floor under it (a blob that has pinched off
  // the pool, rising or falling); largest is the biggest piece's share.
  async function pieces () {
    if (opts.render === 'cubes') {
      // the pieces are counted on the metaball field, built for the count when the cubes are shown
      const enc = device.createCommandEncoder()
      renderer.buildField(enc, { blob: opts.blob, alpha: 1, gravity: sim.gravity * opts.gravity, theme: theme() })
      device.queue.submit([enc.finish()])
    }
    const f = await renderer.readField()
    const { density, rx, ry, rz } = f
    const iso = opts.iso
    const label = new Int32Array(density.length)
    const stack = new Int32Array(density.length)
    let solid = 0
    for (let k = 0; k < density.length; k++) if (density[k] >= iso) solid++
    const out = []
    const plane = rx * ry
    const originY = -2 * spacing()
    const box = container(sim.scene)
    const floorAt = (x, z) => shapeFloorY(box, x, z)
    let id = 0
    for (let k0 = 0; k0 < density.length; k0++) {
      if (label[k0] || density[k0] < iso) continue
      id++
      let sp = 0
      stack[sp++] = k0
      label[k0] = id
      let count = 0
      let lift = Infinity
      while (sp) {
        const k = stack[--sp]
        count++
        const x = k % rx
        const y = Math.floor(k / rx) % ry
        const z = Math.floor(k / plane)
        const wx = (x + 0.5) * f.vox - sim.width / 2 - 2 * spacing()
        const wz = (z + 0.5) * f.vox - sim.depth / 2 - 2 * spacing()
        const above = originY + (y + 0.5) * f.vox - floorAt(wx, wz)
        if (above < lift) lift = above
        if (x > 0 && !label[k - 1] && density[k - 1] >= iso) { label[k - 1] = id; stack[sp++] = k - 1 }
        if (x < rx - 1 && !label[k + 1] && density[k + 1] >= iso) { label[k + 1] = id; stack[sp++] = k + 1 }
        if (y > 0 && !label[k - rx] && density[k - rx] >= iso) { label[k - rx] = id; stack[sp++] = k - rx }
        if (y < ry - 1 && !label[k + rx] && density[k + rx] >= iso) { label[k + rx] = id; stack[sp++] = k + rx }
        if (z > 0 && !label[k - plane] && density[k - plane] >= iso) { label[k - plane] = id; stack[sp++] = k - plane }
        if (z < rz - 1 && !label[k + plane] && density[k + plane] >= iso) { label[k + plane] = id; stack[sp++] = k + plane }
      }
      if (count >= Math.max(20, solid * 0.001)) out.push({ share: count / solid, lift })
    }
    out.sort((a, b) => b.share - a.share)
    return {
      pieces: out.length,
      free: out.filter(p => p.lift > 2 * spacing()).length,
      big: out.filter(p => p.share >= 0.01).length,
      largest: out.length ? +out[0].share.toFixed(3) : 0,
      shares: out.slice(0, 8).map(p => +p.share.toFixed(3))
    }
  }

  // The liquid: the spacing it settles to (from the mean kernel density: sum of g² over a lattice
  // of spacing s is 2π (R/s)³ / 15), heat and share by height, speed.
  async function stats () {
    const p = await sim.read(0)
    const v = await sim.read(2)
    const d = await sim.readDensity()
    const n = sim.n
    let dsum = 0
    const ds = []
    for (let i = 0; i < n; i++) { dsum += d[i]; if (i % 7 === 0) ds.push(d[i]) }
    ds.sort((a, b) => a - b)
    const med = ds[ds.length >> 1]
    const ratio = Math.cbrt(15 * med / (2 * Math.PI))
    const bins = 10
    const count = new Array(bins).fill(0)
    const heat = new Array(bins).fill(0)
    for (let i = 0; i < n; i++) {
      const b = Math.max(0, Math.min(bins - 1, Math.floor(p[i * 4 + 1] / sim.height * bins)))
      count[b]++; heat[b] += p[i * 4 + 3]
    }
    const speeds = []
    for (let i = 0; i < n; i += 7) speeds.push(Math.hypot(v[i * 4], v[i * 4 + 1], v[i * 4 + 2]))
    speeds.sort((a, b) => a - b)
    const g = sim.gravity * opts.gravity
    return {
      time: +sim.time.toFixed(1),
      meanDensity: +(dsum / n).toFixed(2),
      medianDensity: +med.toFixed(2),
      spacing: +(SIM_DEFAULTS.radius / ratio).toFixed(2),
      radiusOverSpacing: +ratio.toFixed(2),
      share: count.map(c => +(c / n).toFixed(3)),
      heatOverGravity: heat.map((h, i) => count[i] ? +(h / count[i] / g).toFixed(2) : null),
      speedOverGravity: { median: +(speeds[speeds.length >> 1] / g).toFixed(2), p90: +(speeds[Math.floor(speeds.length * 0.9)] / g).toFixed(2), max: +(speeds[speeds.length - 1] / g).toFixed(2) },
      ...(await pieces())
    }
  }

  // Pieces over lava time: a fresh lamp with changes, pieces counted every `every` seconds of
  // lava time for `seconds`, run as fast as the GPU allows (the pace lifted, measured in steps).
  async function trial (changes = {}, { seconds = 60, every = 5, pace = 2.5 } = {}) {
    Object.assign(opts, changes)
    const keepPace = opts.pace
    rebuild()
    opts.pace = pace
    const rows = []
    window.lava3d2.lastTrial = rows
    for (let t = every; t <= seconds; t += every) {
      await new Promise(resolve => { const f = () => (sim.time >= t ? resolve() : setTimeout(f, 50)); f() })
      const s = await pieces()
      rows.push({ t, ...s })
    }
    opts.pace = keepPace
    return rows
  }

  // Frame cost per pass for each particle count. With repeat K the GPU is kept busy (it clocks
  // down at light load and the timestamps then run long: pilot one measured that), a step and a
  // draw each of the K; the frame interval over K is a frame's cost, the per phase timestamps (of
  // the last of the K) the shares.
  async function bench (counts = [20000, 50000, 100000], { settle = 60, frames = 90, repeat = 1 } = {}) {
    const keep = opts.repeat
    opts.repeat = repeat
    const out = []
    for (const n of counts) {
      opts.particles = n
      rebuild()
      const samples = []
      await new Promise(resolve => {
        let seen = 0
        const f = s => { if (!s.simTimed) return; seen++; if (seen > settle) samples.push(s); if (samples.length >= frames) { frameListeners.delete(f); resolve() } }
        frameListeners.add(f)
      })
      const row = { particles: n, container: `${Math.round(sim.width)}x${Math.round(sim.height)}x${Math.round(sim.depth)}`, voxels: `${renderer.field.rx}x${renderer.field.ry}x${renderer.field.rz}`, px: `${canvas.width}x${canvas.height}` }
      let step = 0
      let draw = 0
      for (const p of PHASES) {
        const v = samples.map(s => s[p]).filter(x => x !== undefined).sort((a, b) => a - b)
        row[p] = v.length ? +v[Math.floor(v.length / 2)].toFixed(3) : null
        if (SIM_PHASES.includes(p)) step += row[p] || 0; else draw += row[p] || 0
      }
      row.step = +step.toFixed(2)
      row.draw = +draw.toFixed(2)
      row.frameInterval = +timing.cpuFrame.toFixed(2)
      row.repeat = repeat
      row.frameCost = +(timing.cpuFrame / repeat).toFixed(2)
      out.push(row)
    }
    opts.repeat = keep
    return out
  }

  // Cost per pass, measured saturated: the frame loop is held, then k steps (or k field builds, or
  // k views marched into a texture of the canvas size) go in one submission, timed from submit to
  // done, so the GPU is busy throughout and does not clock down. (The per pass timestamps of a
  // light frame read long, as pilot one found, and bench's repeat only queued frames faster than
  // the GPU ran them: readbacks fell to 2 a second and the tab was lost once.) The step's phases
  // are the timestamps of the last of the k steps, taken while busy. Warmed up first: warm lava
  // seconds at full speed, so the lava is moving.
  async function benchPasses (shapes = [opts.shape], { k = 20, warm = 20 } = {}) {
    const out = []
    const keepShape = opts.shape
    for (const shape of shapes) {
      opts.shape = shape
      const n = roomCount()
      rebuild()
      const keepPace = opts.pace
      opts.pace = 3
      await new Promise(resolve => { const f = () => (sim.time >= warm ? resolve() : setTimeout(f, 50)); f() })
      opts.pace = keepPace
      running = false
      while (readBusy) await new Promise(resolve => setTimeout(resolve, 10))
      await device.queue.onSubmittedWorkDone()
      const c = camera()
      const time = async (fn, stamped = false) => {
        const enc0 = device.createCommandEncoder(); fn(enc0, 2, false); device.queue.submit([enc0.finish()]); await device.queue.onSubmittedWorkDone()
        const enc = device.createCommandEncoder(); fn(enc, k, stamped)
        if (stamped && canTime) { enc.resolveQuerySet(querySet, 0, PHASES.length * 2, resolveBuf, 0); enc.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, PHASES.length * 16) }
        const t0 = performance.now(); device.queue.submit([enc.finish()]); await device.queue.onSubmittedWorkDone()
        return +((performance.now() - t0) / k).toFixed(2)
      }
      const fieldOpts = { blob: opts.blob, alpha: 1, gravity: sim.gravity * opts.gravity, theme: theme() }
      const keepOff = opts.offscreen
      opts.offscreen = true
      const row = { particles: n, shape, container: Math.round(sim.width) + 'x' + Math.round(sim.height) + 'x' + Math.round(sim.depth), voxels: renderer.field.rx + 'x' + renderer.field.ry + 'x' + renderer.field.rz, px: canvas.width + 'x' + canvas.height }
      row.step = await time((e, m, stamped) => { for (let j = 0; j < m; j++) sim.step(e, FRAME, simOpts(), [], stamped && j === m - 1 ? timed : untimed) }, true)
      if (canTime) {
        await readBuf.mapAsync(GPUMapMode.READ)
        const q = new BigInt64Array(readBuf.getMappedRange())
        for (const p of SIM_PHASES) { const kq = PHASES.indexOf(p); row['step.' + p] = +(Number(q[2 * kq + 1] - q[2 * kq]) / 1e6).toFixed(2) }
        readBuf.unmap()
      }
      row.field = await time((e, m) => { for (let j = 0; j < m; j++) renderer.buildField(e, fieldOpts) })
      row.march = await time((e, m) => { for (let j = 0; j < m; j++) renderer.drawView(e, target(), c, { ...viewOpts(), mode: 'metaballs' }, { size: [canvas.width, canvas.height] }) })
      row.cubes = await time((e, m) => { for (let j = 0; j < m; j++) { renderer.buildCubes(e, fieldOpts); renderer.drawView(e, target(), c, { ...viewOpts(), mode: 'cubes' }, { size: [canvas.width, canvas.height] }) } })
      // a frame at the lamp's pace at 60 Hz: pace steps and one view (metaballs: field and march)
      row.frameAtPace = +(row.step * opts.pace + row.field + row.march).toFixed(2)
      row.frameAtPaceCubes = +(row.step * opts.pace + row.cubes).toFixed(2)
      opts.offscreen = keepOff
      out.push(row)
      running = true
      last = performance.now()
      requestAnimationFrame(tick)
    }
    opts.shape = keepShape
    return out
  }

  window.lava3d2 = {
    opts, cam, timing, history, frameListeners, benchPasses, player, place (eye, yaw, pitch) { cam.yaw = yaw; cam.pitch = pitch; cam.target = add(eye, offsetDir(), -cam.dist) }, themes: themeList, bench, rebuild, stats, pieces, trial, defaults,
    get sim () { return sim },
    camera,
    zoom,
    setTheme (name) { opts.theme = name; applyBg(); themeRow.select.value = name },
    setShape (id) { opts.shape = id; scene.select.value = id; rebuild(); showScene() },
    stop () { running = false },
    resume () { if (!running) { running = true; last = performance.now(); requestAnimationFrame(tick) } }
  }
}
