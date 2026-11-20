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
import { createSim, PHASES as SIM_PHASES, SIM_DEFAULTS, FIRE_DEFAULTS } from './sim.js'
import { createRenderer, RENDER_PHASES } from './render.js'
import { themes, readThemeLink } from './themes.js'
import { buildGeometry, inView, SPACING } from './geometry.js'
import { layoutPots, layoutGrid, layoutNoise, NOISE_DRAWS } from './pots.js'

const PHASES = [...SIM_PHASES, ...RENDER_PHASES]
const FRAME = 1 / 60

const defaults = {
  container: 'tank', // tank or cylinder
  depth: 0.25, // the tank's depth, of the screen's height
  fov: 36, // vertical, degrees: the camera is (height / 2) / tan(18 degrees) = 1.54 heights in front of the glass
  grain: 100, // particle spacings across the screen's height (the cylinder's height)
  // the lava lying on the floor at the start, of the height, over the full floor pots. 0.16 first: in the
  // rectangular tank the floor is 0.08 of the height under the screen's edge at the glass, and the pool
  // showed as a sliver along the bottom
  pool: 0.2,
  under: 2, // Fit: the floor this many spacings under the screen's bottom edge, the pool that much deeper (geometry.js); 0: the pots' rims showed as notches along the bottom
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
  duration: FIRE_DEFAULTS.elementLife, // the 2D lamp's Burn, seconds (a life is a third of it to it)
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
  conduction: SIM_DEFAULTS.conduction,
  near: 1,
  glass: SIM_DEFAULTS.wallNear,
  pace: 0.45, // the 2D lamp's default Pace
  blob: 1.7,
  iso: 0.5,
  detail: 1.5,
  beads: 1, // droplets drawn as beads however small (render.js DROP); 0: under four or five particles they vanished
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
  paused: false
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
  function attachField () { renderer.attach(sim, SPACING, opts.detail, opts.peek ? sim.grid : geo.box) }
  function rebuild () {
    if (sim) sim.destroy()
    geo = buildGeometry(opts, aspect())
    const potGeo = { ...geo.potGeo, floorMin: geo.floorMin, ceilMax: geo.ceilMax, floorAt: geo.floorAt, ceilAt: geo.ceilAt }
    const layout = opts.layout === 'random'
      ? layoutPots(potGeo, { seed: opts.seed, round: opts.round })
      : opts.layout === 'grid'
        ? layoutGrid(potGeo, { seed: opts.seed, round: opts.round, cols: opts.cols, rows: opts.rows, jitter: opts.jitter, capacity: opts.potLava })
        : layoutNoise(potGeo, { seed: opts.seed, round: opts.round, count: opts.count, candidates: opts.evenness, minGap: opts.minGap, turn: opts.turn, capacity: opts.potLava })
    sim = createSim(device, { geo, layout, pool: opts.pool, round: opts.round, seed: opts.seed })
    attachField()
    due = 0
    hiddenNow = null
    showScene()
  }

  // ---- timing
  const timing = { pass: Object.fromEntries(PHASES.map(p => [p, 0])), cpuFrame: 16, stepsPerFrame: 0 }
  let querySet, resolveBuf, readBuf, readBusy = false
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
    return { o: c.pos, d: norm([0, 1, 2].map(i => c.fwd[i] + u * c.tanHalf * c.aspect * c.right[i] + v * c.tanHalf * c.up[i])) }
  }

  // ---- pointer. Front: drag pushes the lava along the ray under the pointer (pilot two's cut) and
  // carries it with the drag, right (or control) drag heats. Peek: drag orbits, shift drag cuts,
  // the wheel zooms.
  const tool = { mode: null, x: 0, y: 0, vel: [0, 0, 0], t: 0 }
  canvas.addEventListener('contextmenu', e => e.preventDefault())
  canvas.addEventListener('pointerdown', e => {
    try { canvas.setPointerCapture(e.pointerId) } catch (err) {}
    const heat = e.button === 2 || e.ctrlKey || e.altKey
    tool.mode = opts.peek ? (e.shiftKey ? 'push' : heat ? 'heat' : 'orbit') : heat ? 'heat' : 'push'
    tool.x = e.clientX; tool.y = e.clientY; tool.vel = [0, 0, 0]; tool.t = performance.now()
  })
  canvas.addEventListener('pointermove', e => {
    if (!tool.mode) return
    const dx = e.clientX - tool.x
    const dy = e.clientY - tool.y
    const now = performance.now()
    if (tool.mode === 'orbit') {
      orbitCam.yaw -= dx * 0.008
      orbitCam.pitch = Math.max(-1.5, Math.min(1.5, orbitCam.pitch + dy * 0.006))
    } else {
      // the drag as a velocity at the container's middle depth, in lava time
      const c = camera()
      const mid = geo.kind === 'cylinder' ? geo.dist : geo.L + geo.depth / 2
      const k = mid * 2 * c.tanHalf / canvas.getBoundingClientRect().height
      const dt = Math.max(1e-3, (now - tool.t) / 1000)
      const v = add(c.right.map(x => x * dx * k), c.up, -dy * k).map(x => x / dt / Math.max(0.05, opts.pace))
      tool.vel = tool.vel.map((a, i) => a * 0.5 + v[i] * 0.5)
    }
    tool.x = e.clientX; tool.y = e.clientY; tool.t = now
  })
  const lift = () => { tool.mode = null }
  canvas.addEventListener('pointerup', lift)
  canvas.addEventListener('pointercancel', lift)
  canvas.addEventListener('wheel', e => {
    if (!opts.peek) return
    e.preventDefault()
    orbitCam.dist *= Math.exp(e.deltaY * 0.0012)
  }, { passive: false })
  function touches (c) {
    if (!tool.mode || tool.mode === 'orbit') return []
    const r = rayAt(c, tool.x, tool.y)
    const t = { o: r.o, d: r.d, v: tool.vel.map(v => Math.max(-3000, Math.min(3000, v))), radius: geo.refH * opts.touch, mode: tool.mode === 'push' ? 1 : 2, strength: 1 }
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
  function select (label, key, choices, onChange) {
    const row = document.createElement('label')
    row.className = 'row'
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
    s.addEventListener('change', () => { opts[key] = typeof opts[key] === 'number' ? Number(s.value) : s.value; onChange && onChange() })
    row.append(name, s)
    panel.append(row)
    controls[key] = { row, set: () => { s.value = String(opts[key]) } }
    return row
  }
  function slider (label, key, min, max, stepSize, onChange, title) {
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
    controls[key] = { row, set: () => { r.value = opts[key]; show() } }
    return row
  }
  function toggle (label, key, onChange, title) {
    const b = document.createElement('button')
    b.textContent = label
    if (title) b.title = title
    const show = () => { b.className = opts[key] ? 'on' : '' }
    b.addEventListener('click', () => { opts[key] = !opts[key]; show(); onChange && onChange() })
    show()
    controls[key] = { row: b, set: show }
    return b
  }
  const heading = text => { const h = document.createElement('div'); h.className = 'head'; h.textContent = text; panel.append(h) }
  heading('Container')
  select('Shape', 'container', [['tank', 'Tank'], ['cylinder', 'Cylinder']], () => { rebuild(); showMode() })
  slider('Depth z', 'depth', 0.03, 1, 0.01, rebuild, 'The tank\'s depth (z) as a share of the screen\'s height')
  slider('FOV', 'fov', 20, 60, 1, rebuild, 'Vertical field of view, degrees; the z = 0 glass always fills the screen')
  slider('Grain', 'grain', 40, 160, 1, rebuild, 'Particle spacings across the screen\'s height')
  slider('Pool', 'pool', 0.02, 0.5, 0.01, rebuild, 'Lava on the floor at the start, of the height')
  slider('Spin rpm', 'spin', 0, 6, 0.05, null, 'The cylinder\'s turn (the camera goes round, the lava does not)')
  slider('Seed', 'seed', 1, 999, 1, rebuild, 'The pots\' layout and the lava\'s start')
  const countRow = document.createElement('div')
  countRow.className = 'count'
  panel.append(countRow)
  const boxRow = document.createElement('div')
  boxRow.className = 'modes'
  const reroll = document.createElement('button')
  reroll.textContent = 'Reroll'
  reroll.title = 'New pots and bottles: a new seed'
  reroll.addEventListener('click', () => { opts.seed = 1 + Math.floor(Math.random() * 999); controls.seed.set(); rebuild() })
  const reset = document.createElement('button')
  reset.textContent = 'Reset'
  reset.addEventListener('click', rebuild)
  boxRow.append(toggle('Round', 'round', rebuild, 'Pots and bottles revolved round instead of extruded'), toggle('Fit to view', 'fit', rebuild, 'The tank as the view\'s truncated pyramid, so no lava hides outside the view'), toggle('Peek', 'peek', () => { if (opts.peek) framePeek(); attachField(); showMode() }, 'Orbit outside the container to see its shape and the pots'), toggle('Pause', 'paused'), reroll, reset)
  panel.append(boxRow)
  heading('Pots')
  select('Layout', 'layout', [['noise', 'Noise'], ['grid', 'Grid'], ['random', 'Random (first)']], () => { rebuild(); showMode() })
  slider('Pots', 'count', 1, 80, 1, rebuild, 'Pots over the floor (and bottles over the ceiling); fewer are placed when they no longer fit')
  slider('Evenness', 'evenness', 1, 30, 1, rebuild, 'Places tried for each pot, the one farthest from its neighbours kept: 1 plain random (clumps and holes), more evener')
  slider('Min gap', 'minGap', 0, 6, 0.25, rebuild, 'The least room between two pots, in particle spacings (0: they may touch)')
  slider('Turn', 'turn', 0, 180, 5, rebuild, 'The most a pot is turned about the vertical either way, degrees')
  slider('Grid x', 'cols', 1, 24, 1, rebuild, 'Pots across the floor (and bottles across the ceiling)')
  slider('Grid z', 'rows', 1, 6, 1, rebuild, 'Rows of pots in depth; a pot stays in its row, so rows overlap on screen but never touch')
  slider('Jitter', 'jitter', 0, 1, 0.05, rebuild, 'How far a pot moves in the room its cell leaves it (0 the middle)')
  slider('Pot lava', 'potLava', 100, 3000, 50, rebuild, 'What every pot and bottle holds, in particles (each form scaled to it)')
  heading('Firing')
  select('Firing', 'firing', [['groups', 'Groups'], ['clocks', 'Clocks (each pot)']], showMode)
  slider('Period', 'period', 2, 60, 1, null, 'The 2D lamp\'s Heat: seconds the rates are counted over')
  slider('Duration', 'duration', 1, 40, 1, null, 'The 2D lamp\'s Burn: a firing lasts a third of it to it')
  slider('Groups', 'groups', 0, 12, 0.25, null, 'Floor groups fired a period')
  slider('Drops', 'drops', 0, 12, 0.25, null, 'Ceiling groups chilled a period')
  slider('Spread', 'spread', 0, 4, 0.05, null, 'A group\'s reach: the normal\'s deviation in grid cells (Noise: in about a pot\'s distance from its neighbour)')
  slider('Cap', 'cap', 1, 30, 1, null, 'The most pots in a group')
  slider('Chill', 'chill', 0, 4, 0.05, null, 'A chilled bottle\'s cooling, of a lit pot\'s heat')
  slider('Pulses', 'pulses', 0, 16, 0.25, null, 'Clocks: lightings a period, shared by the pots')
  heading('Look')
  select('Theme', 'theme', themeList.map(t => [t.name, t.name]), applyBg)
  slider('Blob size', 'blob', 1, 3, 0.05)
  slider('Depth shade', 'depthShade', 0, 0.6, 0.01)
  slider('Diffuse', 'diffuse', 0, 1, 0.01)
  select('Detail', 'detail', [[1, 'coarse'], [1.5, 'medium'], [2, 'fine']], attachField)
  select('Normals', 'smooth', [[0, 'central'], [1, 'cubic']])
  slider('Smooth', 'blur', 0, 8, 0.1, null, 'The field the surface is shaded from, blurred: radius in particle spacings, so the particles\' bumps no longer show in the light (the 2D lamp\'s Smooth); the shape is not blurred; 0 none')
  slider('Blend', 'blend', 0, 12, 0.1, null, 'The heat colour blurred, radius in particle spacings, never less than Smooth (the 2D lamp\'s Blend)')
  slider('Droplets', 'beads', 0, 2, 0.05, null, 'A lone particle drawn as a bead this many spacings across, a few together a little more; 0: under four or five particles nothing is drawn')
  heading('Lava')
  slider('Heat', 'heat', 0, 4, 0.05)
  slider('Cooling', 'cooling', 0, 3, 0.05)
  slider('Gravity', 'gravity', 0.3, 2, 0.05)
  slider('Viscosity', 'viscosity', 0, 100, 1)
  slider('Inertia', 'wobble', 0, 2, 0.01)
  slider('Kick', 'kick', 0, 12, 0.1)
  slider('Conduct', 'conduction', 0, 0.3, 0.005)
  slider('Glass', 'glass', 0, 3, 0.05, null, 'The glass particles\' push (wallNear); 0 is the clamp alone')
  slider('Speed', 'pace', 0, 2, 0.05)
  slider('Touch', 'touch', 0.02, 0.25, 0.005)
  const help = document.querySelector('#help')
  function showMode () {
    controls.depth.row.style.display = opts.container === 'cylinder' ? 'none' : ''
    controls.fit.row.style.display = opts.container === 'cylinder' ? 'none' : ''
    controls.spin.row.style.display = opts.container === 'cylinder' ? '' : 'none'
    for (const k of ['cols', 'rows', 'jitter']) controls[k].row.style.display = opts.layout === 'grid' ? '' : 'none'
    for (const k of ['count', 'evenness', 'minGap', 'turn']) controls[k].row.style.display = opts.layout === 'noise' ? '' : 'none'
    controls.potLava.row.style.display = opts.layout === 'random' ? 'none' : ''
    for (const k of ['groups', 'drops', 'spread', 'cap', 'chill']) controls[k].row.style.display = opts.firing === 'groups' ? '' : 'none'
    controls.pulses.row.style.display = opts.firing === 'clocks' ? '' : 'none'
    help.textContent = (opts.peek ? 'Peek: drag orbits, wheel zooms, shift drag cuts, right drag heats' : 'Drag: push the lava, right drag: heat') + ', H hides the panel'
  }
  function showScene () {
    if (!sim) return
    const caps = row => sim.layout.pots.filter(b => b.row === row && b.capacity).map(b => b.capacity)
    const range = a => a.length ? `, holding ${Math.round(Math.min(...a))} to ${Math.round(Math.max(...a))}` : ''
    const g = sim.layout.grid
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
  const fireOpts = () => ({ mode: opts.firing, heatSpots: opts.period, elementLife: opts.duration, elementRate: opts.pulses, groups: opts.groups, drops: opts.drops, spread: opts.spread, cap: opts.cap, chill: opts.chill })
  const simOpts = () => ({ heat: opts.heat, cooling: opts.cooling, gravity: opts.gravity, viscosity: opts.viscosity, wobble: opts.wobble, kick: opts.kick, conduction: opts.conduction, near: opts.near, glass: opts.glass, fire: fireOpts() })
  const fieldLook = (alpha = 1) => ({ blob: opts.blob, alpha, gravity: sim.gravity * opts.gravity, theme: theme(), iso: opts.iso, beads: opts.beads, smooth: opts.blur, blend: opts.blend })
  const viewOpts = () => ({ iso: opts.iso, bg: theme().bgColor, wall: opts.wall, spec: opts.spec, rim: opts.rim, diffuse: opts.diffuse, edge: opts.edge, peek: opts.peek, depthShade: opts.depthShade, smooth: opts.smooth })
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
    const dtMs = Math.min(100, now - last)
    last = now
    timing.cpuFrame = timing.cpuFrame * 0.9 + dtMs * 0.1
    if (geo.kind === 'cylinder' && !opts.paused) spinAngle += 2 * Math.PI * opts.spin / 60 * dtMs / 1000
    const c = camera()
    const encoder = device.createCommandEncoder()
    if (!opts.paused) due += opts.pace * dtMs / 1000 * 60
    const steps = Math.min(3, Math.floor(due))
    if (steps === 3) due = Math.min(due, 3)
    due -= steps
    const list = touches(c)
    for (let k = 0; k < steps; k++) sim.step(encoder, FRAME, simOpts(), list, k === steps - 1 ? timed : untimed)
    timing.stepsPerFrame = timing.stepsPerFrame * 0.95 + steps * 0.05
    if (draw) {
      renderer.buildField(encoder, fieldLook(Math.min(1, due)), timed)
      renderer.drawView(encoder, ctx.getCurrentTexture().createView(), c, viewOpts(), geo, timed)
    }
    const read = canTime && !readBusy
    if (read) {
      encoder.resolveQuerySet(querySet, 0, PHASES.length * 2, resolveBuf, 0)
      encoder.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, PHASES.length * 16)
    }
    device.queue.submit([encoder.finish()])
    inFlight++
    device.queue.onSubmittedWorkDone().then(() => { inFlight-- }, () => { inFlight-- })
    if (read) {
      readBusy = true
      const simTimed = steps > 0
      readBuf.mapAsync(GPUMapMode.READ).then(() => {
        const q = new BigInt64Array(readBuf.getMappedRange())
        PHASES.forEach((p, k) => {
          if (!simTimed && SIM_PHASES.includes(p)) return
          const ms = Number(q[2 * k + 1] - q[2 * k]) / 1e6
          if (ms >= 0 && ms < 1000) timing.pass[p] = timing.pass[p] * 0.9 + ms * 0.1
        })
        readBuf.unmap()
        readBusy = false
      }).catch(() => { readBusy = false })
    }
    frame++
    if (frame % 10 === 0) showReadout()
    if (!hiddenBusy && now - lastHidden > 2000) {
      lastHidden = now
      hiddenBusy = true
      hidden().then(h => { hiddenNow = h }).finally(() => { hiddenBusy = false })
    }
    nextFrame()
  }
  function showReadout () {
    const simMs = SIM_PHASES.reduce((s, p) => s + timing.pass[p], 0)
    const drawMs = RENDER_PHASES.reduce((s, p) => s + timing.pass[p], 0)
    const f = renderer.field
    const lines = [
      `${sim.n.toLocaleString()} particles, ${geo.describe}`,
      `field ${f.rx}x${f.ry}x${f.rz}, ${canvas.width}x${canvas.height} px, frame ${timing.cpuFrame.toFixed(1)} ms (${(1000 / timing.cpuFrame).toFixed(0)} fps), ${timing.stepsPerFrame.toFixed(2)} steps a frame, lava time ${sim.time.toFixed(1)} s`
    ]
    if (canTime) {
      lines.push(`GPU step ${simMs.toFixed(2)} ms: ` + SIM_PHASES.map(p => `${p} ${timing.pass[p].toFixed(2)}`).join(', '))
      lines.push(`GPU draw ${drawMs.toFixed(2)} ms: ` + RENDER_PHASES.map(p => `${p} ${timing.pass[p].toFixed(2)}`).join(', '))
    } else lines.push('no timestamp queries on this adapter')
    const h = hiddenNow
    if (h) lines.push(`out of view: ${(100 * h.outShare).toFixed(1)}% of the free lava (${h.out.toLocaleString()} of ${h.free.toLocaleString()}: ${h.below} below, ${h.above} above, ${h.side} at the sides), ${h.pots.toLocaleString()} in the pots`)
    readout.textContent = lines.join('\n')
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
      if (y < -z * c.tanHalf) below++; else if (y > z * c.tanHalf) above++; else side++
    }
    return { time: +s.time.toFixed(1), n: s.n, pots, free, out, below, above, side, outShare: free ? out / free : 0 }
  }
  // Cost per pass, saturated (pilot two's benchPasses): the loop held, k steps (or k fields, or k
  // marches) in one submission timed submit to done, the phases from the last step's timestamps.
  async function benchPasses ({ k = 20, warm = 10 } = {}) {
    const keepPace = opts.pace
    opts.pace = 2
    await new Promise(resolve => { const f = () => (sim.time >= warm ? resolve() : setTimeout(f, 50)); f() })
    opts.pace = keepPace
    running = false
    while (readBusy) await new Promise(resolve => setTimeout(resolve, 10))
    await device.queue.onSubmittedWorkDone()
    const c = camera()
    const tex = device.createTexture({ size: [canvas.width, canvas.height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT })
    const time = async (fn, stamped = false) => {
      const e0 = device.createCommandEncoder(); fn(e0, 2, false); device.queue.submit([e0.finish()]); await device.queue.onSubmittedWorkDone()
      const enc = device.createCommandEncoder(); fn(enc, k, stamped)
      if (stamped && canTime) { enc.resolveQuerySet(querySet, 0, PHASES.length * 2, resolveBuf, 0); enc.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, PHASES.length * 16) }
      const t0 = performance.now(); device.queue.submit([enc.finish()]); await device.queue.onSubmittedWorkDone()
      return +((performance.now() - t0) / k).toFixed(2)
    }
    const look = fieldLook()
    const f = renderer.field
    const row = { particles: sim.n, container: geo.describe, field: `${f.rx}x${f.ry}x${f.rz}`, px: `${canvas.width}x${canvas.height}` }
    row.step = await time((e, m, stamped) => { for (let j = 0; j < m; j++) sim.step(e, FRAME, simOpts(), [], stamped && j === m - 1 ? timed : untimed) }, true)
    if (canTime) {
      await readBuf.mapAsync(GPUMapMode.READ)
      const q = new BigInt64Array(readBuf.getMappedRange())
      for (const p of SIM_PHASES) { const kq = PHASES.indexOf(p); row['step.' + p] = +(Number(q[2 * kq + 1] - q[2 * kq]) / 1e6).toFixed(2) }
      readBuf.unmap()
    }
    row.fieldBuild = await time((e, m) => { for (let j = 0; j < m; j++) renderer.buildField(e, look) })
    row.march = await time((e, m) => { for (let j = 0; j < m; j++) renderer.drawView(e, tex.createView(), c, viewOpts(), geo) })
    row.frameAtPace = +(row.step * opts.pace + row.fieldBuild + row.march).toFixed(2)
    tex.destroy()
    running = true
    last = performance.now()
    nextFrame()
    return row
  }

  // Lava time as fast as the GPU goes, no drawing (for measuring with the page out of sight): the
  // loop held, 30 steps a submission.
  async function advance (seconds) {
    const keep = running
    running = false
    const end = sim.time + seconds
    while (sim.time < end) {
      const enc = device.createCommandEncoder()
      for (let k = 0; k < 30; k++) sim.step(enc, FRAME, simOpts(), [])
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
  function piecesOf (p, n) {
    const link = 1.5 * SPACING
    const free = []
    for (let i = 0; i < n; i++) {
      const y = p[4 * i + 1]; const z = p[4 * i + 2]
      if (y < geo.floorAt(z) - 0.5 || y > geo.ceilAt(z) + 0.5) continue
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
    const l2 = link * link
    free.forEach((i, k) => {
      const c = [0, 1, 2].map(j => Math.floor(p[4 * i + j] / link))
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
    free.forEach((i, k) => {
      const r = find(k)
      let g = groups.get(r)
      if (!g) groups.set(r, g = { n: 0, x: 0, y: 0, z: 0, t: 0, lift: Infinity, top: -Infinity, z0: Infinity, z1: -Infinity, x0: Infinity, x1: -Infinity })
      const x = p[4 * i]; const y = p[4 * i + 1]; const z = p[4 * i + 2]
      g.n++; g.x += x; g.y += y; g.z += z; g.t += p[4 * i + 3]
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
      const pc = piecesOf(p, s.n)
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
        meanT: Math.round(Array.from({ length: s.n }, (_, i) => p[4 * i + 3]).reduce((a, b) => a + b, 0) / s.n),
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

  // A frame as a JPEG data URL, drawn into a texture and read back (for screenshots when the page is
  // not on screen).
  async function capture (quality = 0.9) {
    const w = canvas.width
    const h = canvas.height
    const tex = device.createTexture({ size: [w, h], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC })
    const bpr = Math.ceil(w * 4 / 256) * 256
    const buf = device.createBuffer({ size: bpr * h, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const enc = device.createCommandEncoder()
    renderer.buildField(enc, fieldLook())
    renderer.drawView(enc, tex.createView(), camera(), viewOpts(), geo)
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
    return c2.toDataURL('image/jpeg', quality)
  }

  window.tank3d = {
    advance,
    capture,
    trial,
    piecesOf,
    opts, defaults, timing, hidden, benchPasses, orbitCam, camera, renderer,
    get sim () { return sim },
    get geo () { return geo },
    set (changes, rebuildAfter = true) { Object.assign(opts, changes); for (const k of Object.keys(changes)) if (controls[k]) controls[k].set(); if (changes.theme) applyBg(); if ('peek' in changes) { if (opts.peek) framePeek(); attachField() } if (rebuildAfter) rebuild(); showMode() },
    stop () { running = false },
    resume () { if (!running) { running = true; last = performance.now(); nextFrame() } }
  }
}
