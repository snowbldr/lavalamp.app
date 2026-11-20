// The profiler (Robert: "make sure we're profiling every part so we can observe where the time is
// going. ideally without affecting the timings themselves"). GPU time for every pass of a frame by
// name, from WebGPU timestamp queries, and the CPU side's encode and submit.
//
// How it stays out of the way: one query set, each timed pass writing a timestamp at its start and its
// end (timestampWrites); at the frame's end the used queries are resolved and copied into one of a
// ring of three read buffers, mapped asynchronously and read when the GPU is done, never awaited in
// the frame. A frame is timed only when a read buffer is free, so nothing queues behind a slow read.
// Off, nothing is written: no query set writes, no resolves, no extra passes.
//
// Every pass by name: with Profile by dispatch (the default) each dispatch of a lumped pass (the
// relax pass holds the neighbour list, two densities, two relaxes and two copies) is begun as its
// own pass, so it gets its own timestamps; the phase's row is the sum of its dispatches. Splitting
// adds a pass begin and end a dispatch, which the overhead check measures; Profile by pass times
// today's passes only, lumped, for when that matters.
//
// Names are paths: sim/relax/density, draw/field/blur. A row's value is the sum of its passes in a
// frame; the sim's rows are per step (the frame's sum over its steps), the draw's per frame. The
// statistics are over the last `window` timed frames: the mean, the median and the least. Browsers
// round timestamps (Chrome to 100 microseconds unless WebGPU developer features are on; measured here
// on an M3 Pro, steps of 65.5 microseconds), so a pass shorter than a step reads 0 or one step: its
// mean over 120 frames is right, its median and least are not. grain is the smallest step seen.
// With the GPU shared, every pass's timestamps take in the other program's work between them: the
// least is then the nearest to a pass's own cost, and only ratios in one load hold.
//
// RENDER_BEGIN. A render pass's begin stamp is not its start. Measured on the M3 Pro (main.js
// aloneTimes): a march alone in its submission read 0.85 to 0.92 ms; the same march after the field
// build in one submission read 3.41 to 4.19, the splat, the field and the march together; four marches
// in one submission read 3.41, 4.46, 5.37, 6.42, each from the submission's start. So the begin stamp is
// written when the pass is begun on the GPU, ahead of the work before it it waits for (a full screen
// triangle's vertices wait for nothing), and only the end stamp is when the pass is done. The first
// readout's march row (3.21 ms, 3 to 4.7 later) was the field build and the march, and passes summed
// came out over the frame span. Work still runs in order, so a render pass is now timed from the end
// of the timed pass before it in the frame, or its own begin if later: the march's row then read 0.92
// ms live against 0.92 alone, and passes summed 4.63 against a 4.64 frame span. That holds only with
// the work before it timed (every frame Profile times is; Handicap's extra untimed draws are counted
// in the timed one's march). Compute passes were never affected: their rows agreed with saturated
// timing, and they are taken as written.
//
// Auto quality reads the same numbers. With Profile off and Auto on, one frame in AUTO_EVERY is timed,
// by pass, for it (cheaper than before, when every frame was).

const MAX_PASSES = 2048 // a frame's timed passes (the query set holds two timestamps each)
const ALONE_MAX = 16 // the most submissions, and passes in one, an alone sample takes
const RING = 3
const KEEP = 600 // samples kept a row
export const AUTO_EVERY = 4

export function createProfiler (device, canTime) {
  const querySet = canTime ? device.createQuerySet({ type: 'timestamp', count: 2 * MAX_PASSES }) : null
  const resolveBuf = canTime ? device.createBuffer({ size: 2 * MAX_PASSES * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }) : null
  const ring = canTime ? Array.from({ length: RING }, () => ({ buf: device.createBuffer({ size: 2 * MAX_PASSES * 8, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), busy: false, frame: null })) : []
  const rows = new Map() // name: samples, oldest first
  const order = [] // names in the order first seen
  let cur = null // the frame being timed: { names, steps, mode, slot }
  let grain = 0 // the smallest duration over 0 seen, ns (the timestamps' rounding)
  let overflow = 0
  let timedFrames = 0
  const push = (name, v) => {
    let a = rows.get(name)
    if (!a) { rows.set(name, a = []); order.push(name) }
    a.push(v)
    if (a.length > KEEP) a.shift()
  }

  // The timestamps for a pass named name (spread into its descriptor), or none when this frame is not timed.
  // render: a render pass (its begin stamp is early: RENDER_BEGIN)
  function stamp (name, render = false) {
    if (!cur) return {}
    if (cur.names.length >= MAX_PASSES) { cur.overflow = true; return {} }
    const k = cur.names.length
    cur.names.push(name)
    cur.render.push(render)
    return { timestampWrites: { querySet, beginningOfPassWriteIndex: 2 * k, endOfPassWriteIndex: 2 * k + 1 } }
  }
  const api = {
    canTime,
    split: false, // this frame's lumped passes split a dispatch a pass
    stamp,
    get timing () { return !!cur },
    // Start timing a frame: by 'dispatch' or 'pass'; false (and nothing timed) without timestamps or a free read buffer.
    begin (by = 'dispatch') {
      cur = null
      api.split = false
      if (!canTime) return false
      const slot = ring.find(r => !r.busy)
      if (!slot) return false
      cur = { names: [], render: [], steps: 0, slot, by }
      api.split = by === 'dispatch'
      return true
    },
    // The sim steps this frame took (its rows are per step).
    steps (k) { if (cur) cur.steps = k },
    // Resolve the frame's timestamps into its read buffer (in the frame's encoder, after every pass).
    end (encoder) {
      if (!cur) return null
      const f = cur
      cur = null
      api.split = false
      if (!f.names.length) return null
      encoder.resolveQuerySet(querySet, 0, 2 * f.names.length, resolveBuf, 0)
      encoder.copyBufferToBuffer(resolveBuf, 0, f.slot.buf, 0, 2 * f.names.length * 8)
      f.slot.busy = true
      f.slot.frame = f
      return f
    },
    // After the frame's submit: read it when the GPU is done (never awaited by the frame).
    read (f) {
      if (!f) return
      const slot = f.slot
      slot.buf.mapAsync(GPUMapMode.READ, 0, 2 * f.names.length * 8).then(() => {
        const q = new BigInt64Array(slot.buf.getMappedRange(0, 2 * f.names.length * 8))
        take(f, q)
        slot.buf.unmap()
        slot.busy = false
      }).catch(() => { slot.busy = false })
    },
    // CPU side, ms (the frame's own JavaScript, nothing on the GPU); note: any other per frame number
    cpu (name, ms) { push('cpu/' + name, ms) },
    note (name, v) { push(name, v) },
    clear () { rows.clear(); order.length = 0; grain = 0; overflow = 0; timedFrames = 0 },
    // name: { mean, median, least, n } over the last window samples of every row (or the rows under prefix)
    stats (window = 120, prefix = '') {
      const out = {}
      for (const name of order) {
        if (prefix && !name.startsWith(prefix)) continue
        const a = rows.get(name).slice(-window)
        if (!a.length) continue
        const s = a.slice().sort((x, y) => x - y)
        out[name] = { mean: +(a.reduce((t, v) => t + v, 0) / a.length).toFixed(3), median: +s[s.length >> 1].toFixed(3), least: +s[0].toFixed(3), n: a.length }
      }
      return out
    },
    mean (name, window = 120) { const a = rows.get(name); if (!a || !a.length) return 0; const b = a.slice(-window); return b.reduce((t, v) => t + v, 0) / b.length },
    has (name) { return rows.has(name) && rows.get(name).length > 0 },
    get grain () { return grain / 1e6 }, // ms
    get overflow () { return overflow },
    get timedFrames () { return timedFrames },
    // Alone (main.js aloneTimes, for checking RENDER_BEGIN): fills, one function a submission,
    // fill(encoder, stamp), stamp(name, render) the timestamps for a pass; each submission waited for
    // before the next (a bounded list, one wait each). The caller has the queue idle first and holds
    // its own submits until this resolves. Each pass's ms (taken as a frame's are) go to the row
    // 'alone/' + name; returns { ms, raw } by name, raw with the begin stamps as written (null without
    // timestamps, or while one is running).
    async alone (fills) {
      if (!canTime || aloneBusy) return null
      aloneBusy = true
      const out = {}
      const raw = {} // the begin stamps as written, for checking RENDER_BEGIN
      try {
        for (const fill of fills.slice(0, ALONE_MAX)) {
          const names = []
          const render = []
          const st = (name, isRender = false) => {
            if (names.length >= ALONE_MAX) return {}
            const k = names.length
            names.push(name)
            render.push(isRender)
            return { timestampWrites: { querySet: aloneSet, beginningOfPassWriteIndex: 2 * k, endOfPassWriteIndex: 2 * k + 1 } }
          }
          const enc = device.createCommandEncoder()
          fill(enc, st)
          if (names.length) {
            enc.resolveQuerySet(aloneSet, 0, 2 * names.length, aloneResolve, 0)
            enc.copyBufferToBuffer(aloneResolve, 0, aloneRead, 0, 16 * names.length)
          }
          device.queue.submit([enc.finish()])
          if (!names.length) { await device.queue.onSubmittedWorkDone(); continue }
          await aloneRead.mapAsync(GPUMapMode.READ, 0, 16 * names.length)
          const q = new BigInt64Array(aloneRead.getMappedRange(0, 16 * names.length).slice(0))
          aloneRead.unmap()
          let prevEnd = 0n
          names.forEach((name, k) => {
            const a0 = q[2 * k]; const b = q[2 * k + 1]
            if (b < a0 || a0 === 0n) return
            const a = render[k] && prevEnd > a0 ? (prevEnd < b ? prevEnd : b) : a0
            if (b > prevEnd) prevEnd = b
            ;(out[name] = out[name] || []).push(Number(b - a) / 1e6)
            ;(raw[name] = raw[name] || []).push(Number(b - a0) / 1e6)
          })
        }
        for (const [name, a] of Object.entries(out)) for (const ms of a) push('alone/' + name, ms)
        return { ms: out, raw }
      } finally { aloneBusy = false }
    }
  }
  const aloneSet = canTime ? device.createQuerySet({ type: 'timestamp', count: 2 * ALONE_MAX }) : null
  const aloneResolve = canTime ? device.createBuffer({ size: 16 * ALONE_MAX, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }) : null
  const aloneRead = canTime ? device.createBuffer({ size: 16 * ALONE_MAX, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }) : null
  let aloneBusy = false
  // A timed frame's durations into the rows (a render pass from the end of the pass before it, RENDER_BEGIN): each pass to its name and every prefix of it; the sim's
  // per step; spans (first start to last end) for the frame and for the sim and the draw, gaps included.
  function take (f, q) {
    const sums = new Map()
    const lo = {}; const hi = {}
    let any = false
    let prevEnd = 0n
    for (let k = 0; k < f.names.length; k++) {
      const b = q[2 * k + 1]
      if (b < q[2 * k] || q[2 * k] === 0n) continue
      const a = f.render[k] && prevEnd > q[2 * k] ? (prevEnd < b ? prevEnd : b) : q[2 * k]
      if (b > prevEnd) prevEnd = b
      any = true
      const d = b - a
      if (d > 0n && (!grain || Number(d) < grain)) grain = Number(d)
      const ms = Number(d) / 1e6
      const parts = f.names[k].split('/')
      for (let i = 1; i <= parts.length; i++) { const key = parts.slice(0, i).join('/'); sums.set(key, (sums.get(key) || 0) + ms) }
      for (const top of [parts[0], 'frame']) {
        if (!(top in lo) || a < lo[top]) lo[top] = a
        if (!(top in hi) || b > hi[top]) hi[top] = b
      }
    }
    if (!any) return
    timedFrames++
    if (f.overflow) overflow++
    const steps = f.steps
    let frameSum = 0
    for (const [key, ms] of sums) { if (!key.includes('/')) frameSum += ms }
    // rows seen before but not this frame (a pass every 30 steps, Merge off) take a 0, so a mean is per
    // frame (per step) over the window; the sim's only when the frame stepped
    for (const name of order) {
      if (!name.startsWith('sim') && !name.startsWith('draw')) continue
      if (sums.has(name)) continue
      if (name.startsWith('sim') && !steps) continue
      if (name.startsWith('draw') && !sums.has('draw')) continue // a hidden page's frame draws nothing
      if (f.by === 'pass' && name.split('/').length > 2) continue // a split row is not measured by pass
      push(name, 0)
    }
    for (const [key, ms] of sums) {
      if (key.startsWith('sim')) { if (steps) push(key, ms / steps); continue }
      push(key, ms)
    }
    push('frame/passes', frameSum)
    for (const top of Object.keys(lo)) push(top === 'frame' ? 'frame/span' : 'span/' + top, Number(hi[top] - lo[top]) / 1e6)
  }
  return api
}

// A compute phase of named dispatches: one pass (timed as name) or, when the profiler splits this
// frame, a pass a dispatch (timed as name/label). The pass begins at its first dispatch, so an empty
// phase (FLIP N RELAX's in Relax) is no pass at all.
export function computePhase (encoder, prof, name) {
  const split = !!(prof && prof.split)
  let pass = null
  return {
    run (pipeline, bindGroup, label, x, y = 1, z = 1) {
      if (split) {
        const p = encoder.beginComputePass(prof.stamp(name + '/' + label))
        p.setPipeline(pipeline); p.setBindGroup(0, bindGroup); p.dispatchWorkgroups(x, y, z); p.end()
        return
      }
      if (!pass) pass = encoder.beginComputePass(prof ? prof.stamp(name) : {})
      pass.setPipeline(pipeline); pass.setBindGroup(0, bindGroup); pass.dispatchWorkgroups(x, y, z)
    },
    end () { if (pass) pass.end(); pass = null }
  }
}
