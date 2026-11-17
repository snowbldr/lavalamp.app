// The 3D lava pilot: wiring, camera, pointer, panel and timing. See sim.js for the method and
// render.js for the metaballs.
import { createSim } from './sim.js'
import { createRenderer } from './render.js'

const PHASES = ['p2g', 'grid', 'pressure', 'g2p', 'splat', 'field', 'march']

const defaults = {
  particles: 50000,
  grid: 32,
  renderScale: 2,
  pixelScale: 1,
  speed: 2,
  heat: 4,
  cool: 1.5,
  buoy: 300,
  cohesion: 40,
  visc: 0.8,
  conduct: 0.3,
  flip: 0.9,
  drag: 0.3,
  blob: 1.6,
  iso: 0.5,
  glow: 0.6,
  translucency: 0.5,
  exposure: 1.4,
  correction: 2,
  ambient: 0.02,
  fill: 0.12,
  paused: false,
  offscreen: false,
  repeat: 1,
  pack: 1,
  drain: 3,
  thin: 0.45,
  viscIters: 3,
  jacobiIters: 40
}

export async function start () {
  const status = document.querySelector('#status')
  if (!navigator.gpu) { status.textContent = 'No WebGPU in this browser.'; return }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) { status.textContent = 'No WebGPU adapter.'; return }
  const canTime = adapter.features.has('timestamp-query')
  const device = await adapter.requestDevice({
    requiredFeatures: canTime ? ['timestamp-query'] : [],
    requiredLimits: {
      maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxBufferSize: adapter.limits.maxBufferSize
    }
  })
  device.lost.then(info => { status.textContent = 'GPU device lost: ' + info.message })
  device.addEventListener('uncapturederror', e => { console.error('lava3d', e.error.message); status.textContent = e.error.message })

  const canvas = document.querySelector('canvas')
  const ctx = canvas.getContext('webgpu')
  const format = navigator.gpu.getPreferredCanvasFormat()
  ctx.configure({ device, format, alphaMode: 'opaque' })

  const opts = { ...defaults }
  const renderer = createRenderer(device, format)
  let sim = null
  function rebuild () {
    if (sim) sim.destroy()
    const nx = opts.grid
    sim = createSim(device, { n: opts.particles, nx, ny: nx * 2, nz: nx, fill: opts.fill })
    renderer.attach(sim, opts.renderScale)
  }
  rebuild()

  // ---- timing: timestamp queries per phase when the adapter has them
  const timing = { pass: Object.fromEntries(PHASES.map(p => [p, 0])), gpuFrame: 0, cpuFrame: 0, samples: [] }
  let querySet, resolveBuf, readBuf, readBusy = false
  if (canTime) {
    querySet = device.createQuerySet({ type: 'timestamp', count: PHASES.length * 2 })
    resolveBuf = device.createBuffer({ size: PHASES.length * 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
    readBuf = device.createBuffer({ size: PHASES.length * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
  }
  const passes = name => {
    if (!canTime) return {}
    const k = PHASES.indexOf(name)
    return { timestampWrites: { querySet, beginningOfPassWriteIndex: 2 * k, endOfPassWriteIndex: 2 * k + 1 } }
  }

  // ---- camera
  const cam = { yaw: 0.5, pitch: 0.1, dist: 5.6, target: [0, -0.07, 0], fov: 36 * Math.PI / 180 }
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const norm = a => { const l = Math.hypot(...a); return a.map(x => x / l) }
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  function camera () {
    const cp = Math.cos(cam.pitch)
    const pos = [cam.target[0] + cam.dist * cp * Math.sin(cam.yaw), cam.target[1] + cam.dist * Math.sin(cam.pitch), cam.target[2] + cam.dist * cp * Math.cos(cam.yaw)]
    const fwd = norm(sub(cam.target, pos))
    const right = norm(cross(fwd, [0, 1, 0]))
    const up = cross(right, fwd)
    return { pos, fwd, right, up, tanHalf: Math.tan(cam.fov / 2), aspect: canvas.width / canvas.height }
  }
  function rayAt (c, x, y) {
    const rect = canvas.getBoundingClientRect()
    const u = ((x - rect.left) / rect.width) * 2 - 1
    const v = 1 - ((y - rect.top) / rect.height) * 2
    const d = norm([0, 1, 2].map(i => c.fwd[i] + u * c.tanHalf * c.aspect * c.right[i] + v * c.tanHalf * c.up[i]))
    return { o: c.pos, d }
  }

  // ---- pointer: drag orbits; shift drag pushes, alt drag heats; the panel's mode changes plain drag
  const pointer = { down: false, mode: 'orbit', x: 0, y: 0, plane: null, vel: [0, 0, 0], lastT: 0 }
  let dragMode = 'orbit'
  function planePoint (c, x, y) {
    const r = rayAt(c, x, y)
    const t = dot(sub(cam.target, r.o), c.fwd) / dot(r.d, c.fwd)
    return r.o.map((o, i) => o + r.d[i] * t)
  }
  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture(e.pointerId)
    pointer.down = true
    pointer.mode = e.shiftKey ? 'push' : e.altKey ? 'heat' : dragMode
    pointer.x = e.clientX; pointer.y = e.clientY
    pointer.plane = planePoint(camera(), e.clientX, e.clientY)
    pointer.lastT = performance.now()
    pointer.vel = [0, 0, 0]
  })
  canvas.addEventListener('pointermove', e => {
    if (!pointer.down) return
    if (pointer.mode === 'orbit') {
      cam.yaw -= (e.clientX - pointer.x) * 0.008
      cam.pitch = Math.max(-1.2, Math.min(1.3, cam.pitch + (e.clientY - pointer.y) * 0.006))
    } else {
      const now = performance.now()
      const p = planePoint(camera(), e.clientX, e.clientY)
      const dt = Math.max(1, now - pointer.lastT) / 1000
      pointer.vel = pointer.vel.map((v, i) => 0.5 * v + 0.5 * (p[i] - pointer.plane[i]) / dt)
      pointer.plane = p
      pointer.lastT = now
    }
    pointer.x = e.clientX; pointer.y = e.clientY
  })
  const up = () => { pointer.down = false }
  canvas.addEventListener('pointerup', up)
  canvas.addEventListener('pointercancel', up)
  canvas.addEventListener('wheel', e => { e.preventDefault(); cam.dist = Math.max(2, Math.min(9, cam.dist * Math.exp(e.deltaY * 0.001))) }, { passive: false })

  // ---- panel
  const panel = document.querySelector('#panel')
  const readout = document.querySelector('#readout')
  function select (label, key, choices, onChange) {
    const row = document.createElement('label')
    row.className = 'row'
    row.append(label)
    const s = document.createElement('select')
    for (const [value, text] of choices) {
      const o = document.createElement('option')
      o.value = value; o.textContent = text
      if (Number(value) === opts[key]) o.selected = true
      s.append(o)
    }
    s.addEventListener('change', () => { opts[key] = Number(s.value); onChange && onChange() })
    row.append(s)
    panel.append(row)
  }
  function slider (label, key, min, max, stepSize) {
    const row = document.createElement('label')
    row.className = 'row'
    const name = document.createElement('span')
    name.textContent = label
    const out = document.createElement('output')
    const r = document.createElement('input')
    Object.assign(r, { type: 'range', min, max, step: stepSize, value: opts[key] })
    const show = () => { out.textContent = Number(opts[key]).toFixed(stepSize < 0.1 ? 2 : stepSize < 1 ? 1 : 0) }
    r.addEventListener('input', () => { opts[key] = Number(r.value); show() })
    show()
    row.append(name, r, out)
    panel.append(row)
  }
  select('Particles', 'particles', [[20000, '20k'], [50000, '50k'], [100000, '100k'], [200000, '200k']], rebuild)
  select('Grid', 'grid', [[24, '24 x 48 x 24'], [32, '32 x 64 x 32'], [40, '40 x 80 x 40'], [48, '48 x 96 x 48']], rebuild)
  select('Metaball grid', 'renderScale', [[1, '1x sim'], [2, '2x sim'], [3, '3x sim']], () => renderer.attach(sim, opts.renderScale))
  select('Pixels', 'pixelScale', [[0.5, '0.5x'], [0.75, '0.75x'], [1, '1x'], [devicePixelRatio, devicePixelRatio + 'x']], resize)
  slider('Heat', 'heat', 0, 8, 0.05)
  slider('Cooling', 'cool', 0, 4, 0.05)
  slider('Buoyancy', 'buoy', 0, 600, 1)
  slider('Cohesion', 'cohesion', 0, 200, 1)
  slider('Viscosity', 'visc', 0, 1, 0.01)
  slider('Conduction', 'conduct', 0, 3, 0.05)
  slider('FLIP', 'flip', 0, 1, 0.01)
  slider('Speed', 'speed', 0, 4, 0.05)
  slider('Blob size', 'blob', 0.8, 3, 0.05)
  slider('Glow', 'glow', 0, 2, 0.05)
  const modes = document.createElement('div')
  modes.className = 'modes'
  for (const m of ['orbit', 'push', 'heat', 'cool']) {
    const b = document.createElement('button')
    b.textContent = m
    b.className = m === dragMode ? 'on' : ''
    b.addEventListener('click', () => { dragMode = m; for (const c of modes.children) c.className = c === b ? 'on' : '' })
    modes.append(b)
  }
  panel.append(modes)
  const reset = document.createElement('button')
  reset.textContent = 'Reset'
  reset.addEventListener('click', rebuild)
  panel.append(reset)

  function resize () {
    const s = opts.pixelScale
    canvas.width = Math.max(1, Math.round(innerWidth * s))
    canvas.height = Math.max(1, Math.round(innerHeight * s))
  }
  addEventListener('resize', resize)
  resize()

  // ---- loop
  let offscreen = null
  function offscreenView () {
    if (!offscreen || offscreen.width !== canvas.width || offscreen.height !== canvas.height) {
      if (offscreen) offscreen.destroy()
      offscreen = device.createTexture({ size: [canvas.width, canvas.height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT })
    }
    return offscreen.createView()
  }
  const simOpts = (dt, ray) => ({
    dt, flip: opts.flip, buoy: opts.buoy, neutral: 0.5, heat: opts.heat, cool: opts.cool, ambient: opts.ambient,
    conduct: opts.conduct, cohesion: opts.cohesion, visc: opts.visc, drag: opts.drag, correction: opts.correction,
    pack: opts.pack, drain: opts.drain, thin: opts.thin, viscIters: opts.viscIters, jacobiIters: opts.jacobiIters, ray
  })
  const drawOpts = (camera, world, now) => ({
    blob: opts.blob, iso: opts.iso, camera, glow: opts.glow, translucency: opts.translucency,
    exposure: opts.exposure, liquid: [0.95, 0.72, 0.42, 0.55], world, time: now / 1000
  })
  let last = performance.now()
  let frame = 0
  let running = true
  const frameListeners = new Set()
  function tick (now) {
    if (!running) return
    const cpuDt = now - last
    last = now
    timing.cpuFrame = timing.cpuFrame * 0.9 + cpuDt * 0.1
    const c = camera()
    const world = 2 / sim.ny
    const steps = Math.max(1, Math.ceil(opts.speed))
    const dt = opts.speed / 60 / steps

    let mode = 0
    let ray = { o: [0, 0, 0], d: [0, 1, 0] }
    if (pointer.down && pointer.mode !== 'orbit') {
      mode = { push: 1, heat: 2, cool: 3 }[pointer.mode]
      ray = rayAt(c, pointer.x, pointer.y)
    }
    const half = [sim.nx / 2, sim.ny / 2, sim.nz / 2]
    const rayOpts = {
      o: ray.o.map((x, i) => x / world + half[i]),
      d: ray.d,
      mode,
      radius: 3 + 0.1 * sim.nx,
      v: pointer.vel.map(v => Math.max(-60, Math.min(60, v / world))),
      strength: 0.12
    }
    pointer.vel = pointer.vel.map(v => v * 0.6)

    const encoder = device.createCommandEncoder()
    // repeat: the whole frame K times over, for measuring. This GPU clocks down to just fill a
    // frame at light load (every phase's timestamps summed to about the 8.3 ms of a 120 Hz frame,
    // and the march read 5.8 ms at 1.7 and at 0.43 megapixels), so a frame's cost is measured
    // saturated: the frame interval over K.
    for (let rep = 1; rep < opts.repeat; rep++) {
      for (let k = 0; k < (opts.paused ? 0 : steps); k++) sim.step(encoder, simOpts(dt, rayOpts), () => ({}))
      renderer.draw(encoder, offscreenView(), drawOpts(c, world, now), () => ({}))
    }
    for (let k = 0; k < (opts.paused ? 0 : steps); k++) {
      sim.step(encoder, simOpts(dt, rayOpts), k === steps - 1 ? passes : () => ({}))
    }
    // offscreen: march into a texture of the canvas's size instead of the canvas, for timing (the
    // render pass's timestamps on the canvas include the wait for its texture: 5.8 ms at both
    // 1364x1264 and 682x632 px)
    const target = opts.offscreen ? offscreenView() : ctx.getCurrentTexture().createView()
    renderer.draw(encoder, target, drawOpts(c, world, now), passes)
    const read = canTime && !readBusy
    if (read) {
      encoder.resolveQuerySet(querySet, 0, PHASES.length * 2, resolveBuf, 0)
      encoder.copyBufferToBuffer(resolveBuf, 0, readBuf, 0, PHASES.length * 16)
    }
    const t0 = performance.now()
    device.queue.submit([encoder.finish()])
    device.queue.onSubmittedWorkDone().then(() => { timing.gpuFrame = timing.gpuFrame * 0.9 + (performance.now() - t0) * 0.1 })
    if (read) {
      readBusy = true
      readBuf.mapAsync(GPUMapMode.READ).then(() => {
        const q = new BigInt64Array(readBuf.getMappedRange())
        const sample = {}
        PHASES.forEach((p, k) => {
          const ms = Number(q[2 * k + 1] - q[2 * k]) / 1e6
          sample[p] = ms
          timing.pass[p] = timing.pass[p] * 0.9 + ms * 0.1
        })
        readBuf.unmap()
        readBusy = false
        for (const f of frameListeners) f(sample)
      })
    }
    frame++
    if (frame % 10 === 0) showReadout()
    requestAnimationFrame(tick)
  }
  function showReadout () {
    const total = PHASES.reduce((s, p) => s + timing.pass[p], 0)
    const lines = [
      `${sim.n.toLocaleString()} particles, grid ${sim.nx}x${sim.ny}x${sim.nz}, field ${sim.nx * opts.renderScale}x${sim.ny * opts.renderScale}x${sim.nz * opts.renderScale}, ${canvas.width}x${canvas.height} px`,
      `frame ${timing.cpuFrame.toFixed(1)} ms (${(1000 / timing.cpuFrame).toFixed(0)} fps), submit to done ${timing.gpuFrame.toFixed(1)} ms`
    ]
    if (canTime) {
      lines.push(`GPU ${total.toFixed(2)} ms: ` + PHASES.map(p => `${p} ${timing.pass[p].toFixed(2)}`).join(', '))
      if (opts.repeat === 1) lines.push('(timestamps run long at light load: the GPU clocks down to fill the frame; cost: lava3d.bench(counts, { repeat: 8 }))')
    } else lines.push('no timestamp queries on this adapter')
    readout.textContent = lines.join('\n')
  }
  requestAnimationFrame(tick)
  status.textContent = ''

  // Measure: for each particle count, rebuild, let it settle, then average the per pass GPU times.
  // With repeat K the GPU is kept busy and a frame's cost is the frame interval over K; the per
  // phase timestamps (from the last of the K) then give the shares.
  async function bench (counts = [20000, 50000, 100000, 200000], { settle = 60, frames = 120, grid, repeat = 1 } = {}) {
    opts.repeat = repeat
    const out = []
    for (const n of counts) {
      opts.particles = n
      if (grid) opts.grid = grid
      rebuild()
      const samples = []
      await new Promise(resolve => {
        let seen = 0
        const f = s => { seen++; if (seen > settle) samples.push(s); if (samples.length >= frames) { frameListeners.delete(f); resolve() } }
        frameListeners.add(f)
      })
      const row = { particles: n, simGrid: `${sim.nx}x${sim.ny}x${sim.nz}`, px: `${canvas.width}x${canvas.height}` }
      let total = 0
      for (const p of PHASES) {
        const v = samples.map(s => s[p]).sort((a, b) => a - b)
        row[p] = +v[Math.floor(v.length / 2)].toFixed(3)
        total += row[p]
      }
      row.gpuTotal = +total.toFixed(2)
      row.cpuFrame = +timing.cpuFrame.toFixed(2)
      row.repeat = repeat
      row.frameCost = +(timing.cpuFrame / repeat).toFixed(2)
      out.push(row)
    }
    opts.repeat = 1
    return out
  }

  // Measure the wax: per tenth of the height, the share of particles there and their mean heat,
  // plus how many sit in thin wax (a cell holding under a quarter of rest density) and the
  // fraction of particles whose cell holds any neighbour at all.
  async function stats () {
    const s = sim
    const buf = device.createBuffer({ size: s.n * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const enc = device.createCommandEncoder()
    enc.copyBufferToBuffer(s.posBuf, 0, buf, 0, s.n * 16)
    device.queue.submit([enc.finish()])
    await buf.mapAsync(GPUMapMode.READ)
    const p = new Float32Array(buf.getMappedRange().slice(0))
    buf.unmap(); buf.destroy()
    const vb = device.createBuffer({ size: s.n * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    const e2 = device.createCommandEncoder()
    e2.copyBufferToBuffer(s.velBuf, 0, vb, 0, s.n * 16)
    device.queue.submit([e2.finish()])
    await vb.mapAsync(GPUMapMode.READ)
    const vv = new Float32Array(vb.getMappedRange().slice(0))
    vb.unmap(); vb.destroy()
    const speeds = []
    for (let i = 0; i < s.n; i += 7) speeds.push(Math.hypot(vv[i * 4], vv[i * 4 + 1], vv[i * 4 + 2]))
    speeds.sort((a, b) => a - b)
    const bins = 10
    const count = new Array(bins).fill(0)
    const heat = new Array(bins).fill(0)
    const cells = new Map()
    for (let i = 0; i < s.n; i++) {
      const y = p[i * 4 + 1]
      const b = Math.min(bins - 1, Math.floor(y / s.ny * bins))
      count[b]++; heat[b] += p[i * 4 + 3]
      const k = Math.floor(p[i * 4]) + s.nx * (Math.floor(y) + s.ny * Math.floor(p[i * 4 + 2]))
      cells.set(k, (cells.get(k) || 0) + 1)
    }
    // separate pieces of wax: cells holding a third of rest density or more, joined face to face;
    // pieces with at least 1% of the wax, as shares, largest first
    const pieces = []
    {
      const seen = new Set()
      const solid = k => (cells.get(k) || 0) >= s.rest / 3
      for (const k0 of cells.keys()) {
        if (seen.has(k0) || !solid(k0)) continue
        let mass = 0
        const stack = [k0]
        seen.add(k0)
        while (stack.length) {
          const k = stack.pop()
          mass += cells.get(k)
          const x = k % s.nx, y = Math.floor(k / s.nx) % s.ny, z = Math.floor(k / (s.nx * s.ny))
          for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
            const X = x + dx, Y = y + dy, Z = z + dz
            if (X < 0 || Y < 0 || Z < 0 || X >= s.nx || Y >= s.ny || Z >= s.nz) continue
            const kk = X + s.nx * (Y + s.ny * Z)
            if (!seen.has(kk) && solid(kk)) { seen.add(kk); stack.push(kk) }
          }
        }
        if (mass >= 0.01 * s.n) pieces.push(+(mass / s.n).toFixed(2))
      }
      pieces.sort((a, b) => b - a)
    }
    let thin = 0
    for (let i = 0; i < s.n; i++) {
      const k = Math.floor(p[i * 4]) + s.nx * (Math.floor(p[i * 4 + 1]) + s.ny * Math.floor(p[i * 4 + 2]))
      if (cells.get(k) < 0.25 * s.rest) thin++
    }
    return {
      rest: +s.rest.toFixed(2),
      share: count.map(c => +(c / s.n).toFixed(3)),
      heat: heat.map((h, i) => count[i] ? +(h / count[i]).toFixed(2) : null),
      thin: +(thin / s.n).toFixed(3),
      occupiedCells: cells.size,
      pieces,
      // particles per cell over rest, as seen by the median particle and the 90th percentile
      packing: (() => { const c = []; for (let i = 0; i < s.n; i += 5) { const k = Math.floor(p[i * 4]) + s.nx * (Math.floor(p[i * 4 + 1]) + s.ny * Math.floor(p[i * 4 + 2])); c.push(cells.get(k) / s.rest) } c.sort((a, b) => a - b); return { median: +c[c.length >> 1].toFixed(2), p90: +c[Math.floor(c.length * 0.9)].toFixed(2) } })(),
      speed: { median: +speeds[speeds.length >> 1].toFixed(2), p90: +speeds[Math.floor(speeds.length * 0.9)].toFixed(2), max: +speeds[speeds.length - 1].toFixed(2) }
    }
  }

  // A trial for measuring: the defaults with some changes, from a fresh seed, for sec seconds.
  async function trial (changes = {}, sec = 8) {
    Object.assign(opts, defaults, changes)
    rebuild()
    await new Promise(resolve => setTimeout(resolve, sec * 1000))
    return { changes, ...(await stats()) }
  }

  window.lava3d = { opts, cam, timing, bench, rebuild, stats, trial, defaults, get sim () { return sim }, stop () { running = false }, resume () { if (!running) { running = true; last = performance.now(); requestAnimationFrame(tick) } } }
}
