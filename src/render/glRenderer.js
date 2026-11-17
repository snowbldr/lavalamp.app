import { drawCooling, drawCups, drawFlow, drawHeater, heatColor, paletteKey } from './overlays.js'
import { createDye } from './dye.js'
import { invertAffine } from '../sim/carry.js'
import { createStaticColors } from './staticColors.js'
const CULL_MARGIN = 48 // window px past the edge a drawn disc and its blur can still reach

// The metaball pass on the GPU. Same picture as canvasRenderer.js, which it replaces wherever
// WebGL exists: soft discs composited source-over into a texture, then one fullscreen pass
// thresholds the alpha so the discs fuse. (It also lit the underside of every blob with a
// highlight colour until 2026-10-31, when the heat map became the only colouring; Robert:
// "We're going to add lighting separately in a future step that will supersede the highlight
// anyway".) Nothing is read back: the 2D version spent
// 4.8 ms of a 9.7 ms frame in getImageData and another 1.9 in a JavaScript threshold pass on
// Robert's Mac, and a phone has far less to spend. Flow arrows and the heater strip, which are
// line drawing, go on a transparent 2D canvas laid over this one.
const ALPHA_THRESHOLD = 70 // of 255, as in the canvas renderer
// The same pixel budget as the canvas renderer, for the same look: the GPU could draw the window
// at full resolution for free, but the stretch softens the blob edges by a pixel or two and that
// softness is part of how the lamp looks.
const PIXEL_BUDGET = 1_000_000
const MIN_VIEW_DISC = 2 // the smallest disc radius drawn in the Reservoirs view, in bitmap px
const HEAT_STEPS = 2048 // was 48, which banded the heat colours in tens of px wide steps (Robert: "can we add more gradient steps for the color?"). The table is built once per palette change and read by index per particle, so the count costs nothing; past about 1024 (256 screen levels per segment between the five swatches) nothing more can show.
// The smoothing pass: a separable Gaussian blur of the density field before the threshold, so
// the bumps of the individual discs round off before the edge is cut (Robert: "mainly just that
// rough edge... could we do like an edge smoothing pass like we did with the highlight?").
// look.smooth is its radius in lamp px, 0 for none. MAX_BLUR bounds the shader loop, in bitmap px.
// look.blend is a second, usually wider, blur on the colour alone (Robert: "can we separately
// change the smooth/fuzz factor for the inside and outside of the lava? Inside a big smooth like
// 20 or 24 looks really good, but it makes the edges too fuzzy instead of crisp"): the shape is
// cut from the field blurred by Smooth, the heat colour is read from the field blurred by Blend.
const MAX_BLUR = 48
const TRAIL_MAX_PX = 64 // lamp px: a particle drawn further than this from where it was the frame before was moved, not carried, and lays a disc

const PARTICLE_VERTEX = `
attribute vec2 aCentre;
attribute vec2 aCorner;
attribute vec3 aColor;
uniform vec2 uResolution;
uniform float uSize;
varying vec2 vCorner;
varying vec3 vColor;
void main () {
  vec2 p = aCentre + aCorner * uSize;
  vec2 clip = vec2(p.x / uResolution.x * 2.0 - 1.0, 1.0 - p.y / uResolution.y * 2.0);
  gl_Position = vec4(clip, 0.0, 1.0);
  vCorner = aCorner;
  vColor = aColor;
}`
// Alpha falls linearly from 1 at the centre to 0 at the edge, like the canvas radial gradient.
const PARTICLE_FRAGMENT = `
precision mediump float;
varying vec2 vCorner;
varying vec3 vColor;
void main () {
  float a = max(0.0, 1.0 - length(vCorner));
  gl_FragColor = vec4(vColor * a, a);
}`
const BLUR_FRAGMENT = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uSource;
uniform vec2 uStep;
uniform float uRadius;
void main () {
  float sigma = max(0.5, uRadius * 0.5);
  vec4 sum = texture2D(uSource, vUv);
  float total = 1.0;
  for (int j = 1; j <= ${MAX_BLUR}; j++) {
    if (float(j) > uRadius) break;
    float w = exp(-float(j) * float(j) / (2.0 * sigma * sigma));
    sum += (texture2D(uSource, vUv + uStep * float(j)) + texture2D(uSource, vUv - uStep * float(j))) * w;
    total += 2.0 * w;
  }
  gl_FragColor = sum / total;
}`
const QUAD_VERTEX = `
attribute vec2 aPosition;
varying vec2 vUv;
void main () {
  vUv = aPosition * 0.5 + 0.5;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`
// Threshold: the cut is a smoothstep uSoft wide in alpha, about a pixel at the edge, so the
// outline is antialiased rather than a staircase; the colour is the heat colour read from the
// Blend field, or one flat colour for the lab's silhouette.
const COMPOSITE_FRAGMENT = `
precision mediump float;
varying vec2 vUv;
uniform sampler2D uAccum;
uniform sampler2D uBlend;
uniform vec2 uTexel;
uniform float uThreshold;
uniform float uSoft;
uniform vec3 uLava;
uniform float uHeat;
void main () {
  vec4 c = texture2D(uAccum, vUv);
  float coverage = smoothstep(uThreshold - uSoft, uThreshold + uSoft, c.a);
  if (coverage <= 0.0) { gl_FragColor = vec4(0.0); return; }
  vec4 b = texture2D(uBlend, vUv);
  // The heat colour from the Blend field, or one flat colour (the lab's silhouette).
  vec3 rgb = uHeat > 0.5 ? b.rgb / max(b.a, 1e-5) : uLava;
  gl_FragColor = vec4(rgb * coverage, coverage);
}`

export function createGlRenderer (canvas, look) {
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false })
  // Half float render targets need both of these on WebGL 1; without them the field is 8 bit.
  const halfFloat = gl && gl.getExtension('OES_texture_half_float') && gl.getExtension('EXT_color_buffer_half_float') ? gl.getExtension('OES_texture_half_float') : null
  if (!gl) return null

  const compile = (type, source) => {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader))
    return shader
  }
  const link = (vertex, fragment) => {
    const program = gl.createProgram()
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex))
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program))
    return program
  }
  const particles = link(PARTICLE_VERTEX, PARTICLE_FRAGMENT)
  const composite = link(QUAD_VERTEX, COMPOSITE_FRAGMENT)
  const blur = link(QUAD_VERTEX, BLUR_FRAGMENT)
  const loc = (program, names) => {
    const out = {}
    for (const n of names) out[n] = n[0] === 'a' ? gl.getAttribLocation(program, n) : gl.getUniformLocation(program, n)
    return out
  }
  const pLoc = loc(particles, ['aCentre', 'aCorner', 'aColor', 'uResolution', 'uSize'])
  const cLoc = loc(composite, ['aPosition', 'uAccum', 'uBlend', 'uTexel', 'uThreshold', 'uSoft', 'uLava', 'uHeat'])
  const bLoc = loc(blur, ['aPosition', 'uSource', 'uStep', 'uRadius'])

  // Particle vertices: six per particle, each centre x, y, corner x, y, colour r, g, b.
  const STRIDE = 7
  let vertexData = new Float32Array(0)
  const vertexBuffer = gl.createBuffer()
  const quadBuffer = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  // The Dyed fluid view (dye.js): nothing allocated until it is first switched on.
  const dye = createDye(gl, { link, quadVertex: QUAD_VERTEX, quadBuffer, stride: STRIDE })
  // Where each particle was drawn the frame before, for the dye's strokes (dye.js STAMP_VERTEX): by the particle's id
  // where the lamp reorders its particles (the CPU lamp's sort), by index on the GPU lamp, whose order holds. trailAt is
  // the frame a particle was last drawn; one not drawn the frame before (born, off screen, or a picture moved or
  // resized since) gets no stroke, and nor does one that moved more than TRAIL_MAX_PX (a reservoir particle put back).
  let prevData = new Float32Array(0)
  const prevBuffer = gl.createBuffer()
  let trailX = new Float32Array(0)
  let trailY = new Float32Array(0)
  let trailAt = new Int32Array(0)
  let trailFrame = 1
  let trailView = ''

  // The accumulation texture and its framebuffer, resized with the canvas, and a second pair
  // the blur ping-pongs through.
  const makeTarget = () => {
    const texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return { texture, framebuffer: gl.createFramebuffer() }
  }
  const accumTarget = makeTarget()
  const scratchTarget = makeTarget()
  const blendTarget = makeTarget() // the field blurred by Blend, for the colour
  const accum = accumTarget.texture
  const framebuffer = accumTarget.framebuffer

  // The overlay: a transparent 2D canvas over this one for the arrows and the heater, following
  // the lamp's size and turn.
  const overlay = document.createElement('canvas')
  const overlayContext = overlay.getContext('2d')
  Object.assign(overlay.style, { position: 'absolute', left: '50%', top: '50%', pointerEvents: 'none' })
  let overlayShown = false

  // Heat colours per temperature step, rebuilt when the palette changes.
  const heatTable = new Float32Array(HEAT_STEPS * 3)
  let heatKey = ''
  // Static colors (staticColors.js): each particle's own fixed place on the same table, while look.staticColors is on.
  const statics = createStaticColors()

  let width = 0
  let height = 0
  let lampWidth = 0 // in lamp (window) px
  let lampHeight = 0
  let scale = 1
  const profile = { discs: 0, dye: 0, smooth: 0, composite: 0, overlays: 0 }
  const now = () => (look.profile ? performance.now() : 0)

  // map: how the lamp was carried to this size (sim/carry.js), so the streamers and the dealt colours go with the lava;
  // none for a change of Pixels alone, which only resamples the streamers.
  function resize (newWidth, newHeight, map = null, reborn = null) {
    if (map) { dye.carry(invertAffine(map)); statics.carry(map) }
    statics.reborn(reborn)
    lampWidth = newWidth
    lampHeight = newHeight
    scale = Math.min(1, Math.sqrt(PIXEL_BUDGET * (look.pixels > 0 ? look.pixels : 1) / (newWidth * newHeight)))
    width = canvas.width = Math.max(1, Math.round(newWidth * scale))
    height = canvas.height = Math.max(1, Math.round(newHeight * scale))
    canvas.style.width = `${newWidth}px`
    canvas.style.height = `${newHeight}px`
    overlay.width = width
    overlay.height = height
    overlay.style.width = canvas.style.width
    overlay.style.height = canvas.style.height
    // The field is accumulated in half floats where the browser can render to them. In 8 bits
    // the premultiplied colour at a blurred edge has only a few levels left once it is divided by
    // its small alpha, and the heat view showed it as a jagged band of the wrong colour along
    // every edge (Robert: "what are these messed up heated areas? ... it's wrong").
    for (const target of [accumTarget, scratchTarget, blendTarget]) {
      gl.bindTexture(gl.TEXTURE_2D, target.texture)
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer)
      let ok = false
      if (halfFloat) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, halfFloat.HALF_FLOAT_OES, null)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.texture, 0)
        ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
      }
      if (!ok) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.texture, 0)
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  function prepareHeatTable () {
    const key = paletteKey(look)
    if (key === heatKey) return
    heatKey = key
    for (let step = 0; step < HEAT_STEPS; step++) {
      const [r, g, b] = heatColor(look, step / (HEAT_STEPS - 1))
      heatTable[step * 3] = r / 255
      heatTable[step * 3 + 1] = g / 255
      heatTable[step * 3 + 2] = b / 255
    }
  }

  function render (state, count, overlays = {}) {
    const placeOf = statics.begin(look, state, count, overlays.lamp, lampWidth, lampHeight)
    const heat = !placeOf && look.showHeat && state.temp && overlays.neutral > 0
    const coloured = heat || !!placeOf // drawn from the heat table, blended through Blend as the heat colours are
    // overlays.view, when set, fits the whole lamp into the frame: lamp px to window px.
    const view = overlays.view || IDENTITY
    let t = now()
    // Pass 1: the discs, into the accumulation texture.
    const floats = count * 6 * STRIDE
    if (vertexData.length < floats) vertexData = new Float32Array(floats)
    const { r, g, b } = look.lavaColor || { r: 0, g: 0, b: 0 }
    const lava = [r / 255, g / 255, b / 255]
    if (coloured) prepareHeatTable()
    const top = HEAT_STEPS - 1
    const perTemp = heat ? top / (2 * overlays.neutral) : 0
    const floorY = overlays.floorY ?? Infinity
    // Lava in a pot, below the floor's line, is drawn no hotter than neutral, so a closed pot's
    // superheated lava never glows white (half of neutral drew warm pot lava purple, a fuzz over
    // every pot). The line itself is off screen now (app.js FLOOR_HIDDEN), which is what hides the
    // pots' packed rows; a pot row drawn higher and in the colour above (potCap.js) is gone with it.
    const hiddenTemp = overlays.neutral || 0
    // params.glowBoost (0, none, as tuned): a look only brightening for a tool's glow pulse. The hot
    // lava drawn as if its heat over neutral were 1 + glowBoost times as much, so it goes up the lamp's own heat
    // colours toward white; with the heat colours off, every disc's colour times 1 + glowBoost. No physics. The
    // colour times 1 + glowBoost for the hot lava was tried first: red and orange are near 1 in red already, so it
    // barely showed. The 2D canvas renderer ignores it.
    const boost = overlays.glowBoost > 0 ? overlays.glowBoost : 0
    const neutral = overlays.neutral || 0
    // params.glowReach (0 as tuned): the boost's threshold lowered below neutral, to neutral times 1 - glowReach, so a
    // pulse brightens lava that is only warm as well (Robert: "I think bass line gets assigned lava glow, that's gonna be
    // sick"; on a Warmth 0.7 pool 90.3% of the lava sat at 0.5 to 0.7 of neutral and 3.1% over it, so a boost of 3
    // looked the same). The lift is the heat over the new threshold, eased in over the band's lower half (a smoothstep)
    // so there is no edge where it starts. At 0 the threshold is neutral and the lift is the heat over neutral, as before.
    const reach = boost && overlays.glowReach > 0 ? Math.min(1, overlays.glowReach) : 0
    const glowFrom = neutral * (1 - reach)
    const glowEase = reach * neutral / 2
    const lift = held => {
      const x = held - glowFrom
      if (x >= glowEase) return x
      const u = x / glowEase
      return x * u * u * (3 - 2 * u)
    }
    // params.glowKnee (0 as tuned): a soft knee on the boost, for the tool (Robert, with the glow warming the lava it
    // lights: "glow heating is awesome. but the visual effect is way too strong. when the lamp is warm it's almost all
    // white"). The boost scales the heat over the threshold, and on a warm lamp most of the lava is over neutral, so a
    // boost of 1 takes nearly all of it to the palette's top. With the knee, what the boost adds is compressed by the room
    // left under white (the heat at which the palette reaches white, twice neutral): added becomes room times added over
    // room plus added, a soft clip with the boost's own slope near the threshold that never quite reaches white, so a
    // boost brightens the warm lava into the orange and yellow and only lava whose own heat is near white gets there.
    // At knee 1 the whole addition is compressed, between 0 and 1 a blend of the two. The knee touches only what the
    // boost adds, so at boost 0 the heat is drawn as it is whatever the knee (checked over 400,020 heats, four neutrals,
    // reaches 0 to 1 and knees 0 to 1: no value differs). Measured at boost 1, reach 0.5 on a lamp 45% hot: of the lava
    // in the tank, 22% drawn at the palette's top at knee 0 and 1.7% at knee 1 (the 1.7% that is there with no boost),
    // within 5% of the top 26% and 9%; of the lava's pixels, white 17% and 2%.
    const knee = boost && overlays.glowKnee > 0 ? Math.min(1, overlays.glowKnee) : 0
    const white = 2 * neutral
    const glowUp = held => {
      const added = boost * lift(held)
      if (!knee) return held + added
      const room = white - held
      if (room <= 0) return held + added
      return held + added - knee * (added - room * added / (room + added))
    }
    const yOf = i => state.y[i]
    const tempOf = heat ? i => (state.y[i] > floorY ? Math.min(state.temp[i], hiddenTemp) : state.temp[i]) : null
    // Only what can show is drawn: the pots' and bottles' reserves sit below the floor and above
    // the ceiling, off screen unless the Reservoirs view fits them in, and a frame built all of
    // them (Robert: "I also noticed that the lava gets pretty laggy": 53055 particles at 2560 by
    // 1294, 21604 below the floor and 813 above, the discs 10 to 11 ms of a 16 ms frame). A disc
    // and its blur reach CULL_MARGIN window px past the edge at most.
    const cullTop = -CULL_MARGIN * scale
    const cullBottom = height + CULL_MARGIN * scale
    const cullRight = width + CULL_MARGIN * scale
    let k = 0
    let drawn = 0
    const sweep = !!(look.dyedFluid && overlays.dyeField)
    const ids = sweep && state.id ? state.id : null
    let kp = 0
    trailFrame++
    const trailMax = (TRAIL_MAX_PX * scale) ** 2
    if (sweep) {
      const viewKey = `${view.k} ${view.ox} ${view.oy} ${width} ${height}`
      if (viewKey !== trailView) { trailView = viewKey; trailFrame += 2 }
      if (prevData.length < count * 12) prevData = new Float32Array(count * 12)
    }
    for (let i = 0; i < count; i++) {
      const cx = (state.x[i] * view.k + view.ox) * scale
      const cy = (yOf(i) * view.k + view.oy) * scale
      if (cy < cullTop || cy > cullBottom || cx < cullTop || cx > cullRight) continue
      drawn++
      if (sweep) {
        const key = ids ? ids[i] : i
        if (key >= trailAt.length) {
          const size = Math.max(key + 1, trailAt.length * 2, 1024)
          const at = new Int32Array(size); at.set(trailAt); trailAt = at
          const tx = new Float32Array(size); tx.set(trailX); trailX = tx
          const ty = new Float32Array(size); ty.set(trailY); trailY = ty
        }
        let px = cx
        let py = cy
        if (trailAt[key] === trailFrame - 1) {
          const dx = cx - trailX[key]
          const dy = cy - trailY[key]
          if (dx * dx + dy * dy <= trailMax) { px = trailX[key]; py = trailY[key] }
        }
        trailX[key] = cx; trailY[key] = cy; trailAt[key] = trailFrame
        for (let c = 0; c < 6; c++) { prevData[kp++] = px; prevData[kp++] = py }
      }
      let cr = lava[0]
      let cg = lava[1]
      let cb = lava[2]
      if (heat) {
        // Held deeper instead of capped, a closed pot's lava left a black gap in the pool.
        const held = tempOf(i)
        const temp = boost && held > glowFrom ? glowUp(held) : held
        const step = Math.max(0, Math.min(top, Math.round(temp * perTemp))) * 3
        cr = heatTable[step]
        cg = heatTable[step + 1]
        cb = heatTable[step + 2]
      } else if (placeOf) {
        const step = Math.round(placeOf(i) * top) * 3
        cr = heatTable[step]
        cg = heatTable[step + 1]
        cb = heatTable[step + 2]
        if (boost) { cr *= 1 + boost; cg *= 1 + boost; cb *= 1 + boost }
      } else if (boost) {
        cr *= 1 + boost
        cg *= 1 + boost
        cb *= 1 + boost
      }
      // Two triangles: (-1,-1) (1,-1) (1,1) and (-1,-1) (1,1) (-1,1).
      for (const [ox, oy] of CORNERS) {
        vertexData[k++] = cx
        vertexData[k++] = cy
        vertexData[k++] = ox
        vertexData[k++] = oy
        vertexData[k++] = cr
        vertexData[k++] = cg
        vertexData[k++] = cb
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer)
    gl.viewport(0, 0, width, height)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.useProgram(particles)
    gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer)
    gl.bufferData(gl.ARRAY_BUFFER, vertexData.subarray(0, k), gl.DYNAMIC_DRAW)
    if (sweep) {
      gl.bindBuffer(gl.ARRAY_BUFFER, prevBuffer)
      gl.bufferData(gl.ARRAY_BUFFER, prevData.subarray(0, kp), gl.DYNAMIC_DRAW)
      gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer)
    }
    const bytes = STRIDE * 4
    gl.enableVertexAttribArray(pLoc.aCentre)
    gl.vertexAttribPointer(pLoc.aCentre, 2, gl.FLOAT, false, bytes, 0)
    gl.enableVertexAttribArray(pLoc.aCorner)
    gl.vertexAttribPointer(pLoc.aCorner, 2, gl.FLOAT, false, bytes, 8)
    gl.enableVertexAttribArray(pLoc.aColor)
    gl.vertexAttribPointer(pLoc.aColor, 3, gl.FLOAT, false, bytes, 16)
    gl.uniform2f(pLoc.uResolution, width, height)
    // In the Reservoirs view (view.k under 1) the lava is drawn scaled down, and a disc scaled
    // down with it drops below the particle spacing: the metaball field then falls under the
    // threshold between particles and the lava fills with holes (Robert: "there's like, random
    // holes all over and weird wrong color edges"). Discs and the blur shrink with the square root
    // of the view's scale instead, so they stay fat relative to the spacing.
    // On a big window the pixel budget already draws the lamp at about half resolution, and in
    // the Reservoirs view on top of that a Size 3 disc came out 1.2 bitmap px across: a field of
    // single pixels that no longer joined up (Robert: "when viewing reservoirs, it seems like the
    // dots are sampled. Looks like some kind of zoom artifact"). In that view, which is a way of
    // looking and not the tuned look, a disc is never drawn under MIN_VIEW_DISC bitmap px.
    const discScale = Math.sqrt(view.k) * scale
    const disc = look.particleSize
    gl.uniform1f(pLoc.uSize, view.k < 1 ? Math.max(MIN_VIEW_DISC, disc * discScale) : disc * discScale)
    gl.drawArrays(gl.TRIANGLES, 0, drawn * 6)
    gl.disableVertexAttribArray(pLoc.aColor)
    gl.disableVertexAttribArray(pLoc.aCorner)
    let t1 = now(); profile.discs = t1 - t; t = t1
    gl.disable(gl.BLEND)
    const dyeMode = look.dyedFluid && overlays.dyeField ? (look.dyeMode || 'under') : null
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer)
    // Pass 2, when look.smooth is set: blur the field, across then down. First, when the heat
    // colours are showing and Blend is wider than Smooth, the same blur at Blend's radius from
    // the raw field into the blend target, which the composite reads the colour from; the shape
    // still comes from the field blurred by Smooth alone.
    const radius = Math.min(MAX_BLUR, (look.smooth || 0) * discScale)
    const blendRadius = Math.min(MAX_BLUR, (look.blend ?? look.smooth ?? 0) * discScale)
    const separate = coloured && blendRadius >= radius + 0.5
    const blurInto = (source, target, r) => {
      gl.uniform1f(bLoc.uRadius, r)
      gl.bindFramebuffer(gl.FRAMEBUFFER, scratchTarget.framebuffer)
      gl.bindTexture(gl.TEXTURE_2D, source)
      gl.uniform2f(bLoc.uStep, 1 / width, 0)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer)
      gl.bindTexture(gl.TEXTURE_2D, scratchTarget.texture)
      gl.uniform2f(bLoc.uStep, 0, 1 / height)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    // Alone draws no lava, but the dye's stamp reads the blurred field (dye.js), so the blur still runs.
    if (radius >= 0.5 || separate) {
      gl.useProgram(blur)
      gl.enableVertexAttribArray(bLoc.aPosition)
      gl.vertexAttribPointer(bLoc.aPosition, 2, gl.FLOAT, false, 0, 0)
      gl.activeTexture(gl.TEXTURE0)
      gl.uniform1i(bLoc.uSource, 0)
      if (separate) blurInto(accum, blendTarget, blendRadius)
      if (radius >= 0.5) blurInto(accum, accumTarget, radius)
    }
    t1 = now(); profile.smooth = t1 - t; t = t1
    // The Dyed fluid view: advected, faded and stamped from the vertices just drawn, its colour and cover read from the
    // field just blurred (dye.js). Off, its textures are let go and no pass runs.
    if (dyeMode) {
      dye.step({ width, height, lampWidth, lampHeight, scale, view, field: overlays.dyeField, dt: overlays.dyeDt || 1 / 60, fade: look.dyeFade ?? 0.5, curve: look.dyeCurve ?? 0, cut: look.dyeCut ?? 0, stamp: look.dyeStamp ?? 0.3, vertexBuffer, prevBuffer, drawn, lava: separate ? blendTarget.texture : accum })
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, width, height)
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer)
    } else if (dye.allocated) dye.dispose()
    t1 = now(); profile.dye = t1 - t; t = t1
    // Pass 3: threshold and colour, to the screen. The dye first when it is under the lava or alone, the
    // lava then laid over it; Alone draws no lava.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, width, height)
    if (dyeMode === 'under' || dyeMode === 'alone') {
      dye.draw(dyeMode, width, height, look.dyeGlow ?? 1)
      gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer)
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    }
    if (dyeMode !== 'alone') {
      gl.useProgram(composite)
      gl.enableVertexAttribArray(cLoc.aPosition)
      gl.vertexAttribPointer(cLoc.aPosition, 2, gl.FLOAT, false, 0, 0)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, accum)
      gl.uniform1i(cLoc.uAccum, 0)
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, separate ? blendTarget.texture : accum)
      gl.uniform1i(cLoc.uBlend, 1)
      gl.activeTexture(gl.TEXTURE0)
      gl.uniform2f(cLoc.uTexel, 1 / width, 1 / height)
      gl.uniform1f(cLoc.uThreshold, (ALPHA_THRESHOLD + 0.5) / 255)
      // About one bitmap pixel of alpha slope at a lone disc's edge, wider when the field is blurred.
      const sizePx = Math.max(1, disc * discScale)
      gl.uniform1f(cLoc.uSoft, Math.min(0.12, Math.max(0.004, 0.7 / sizePx)))
      gl.uniform3f(cLoc.uLava, lava[0], lava[1], lava[2])
      gl.uniform1f(cLoc.uHeat, coloured ? 1 : 0)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    gl.disable(gl.BLEND)
    if (dyeMode === 'over') dye.draw('over', width, height, look.dyeGlow ?? 1)
    t1 = now(); profile.composite = t1 - t; t = t1
    // The overlay canvas: only touched while a drawn-on-top view is on.
    const wantOverlay = (look.showHeater && overlays.heaterAt) || (look.showFlow && overlays.flowAt) || overlays.view
    if (wantOverlay) {
      if (!overlayShown) {
        canvas.parentNode.insertBefore(overlay, canvas.nextSibling)
        overlayShown = true
      }
      const turn = canvas.style.transform || ''
      const wanted = `translate(-50%, -50%) ${turn}`
      if (overlay.style.transform !== wanted) overlay.style.transform = wanted
      overlayContext.setTransform(1, 0, 0, 1, 0, 0)
      overlayContext.clearRect(0, 0, width, height)
      // Draw in lamp coordinates through the view and the pixel scale.
      const k = view.k * scale
      overlayContext.setTransform(k, 0, 0, k, view.ox * scale, view.oy * scale)
      if (look.showHeater && overlays.heaterAt && !overlays.view) drawHeater(overlayContext, lampWidth, lampHeight, 1, look, overlays.heaterAt, overlays.elements ? overlays.elements() : [])
      if (look.showHeater && overlays.bottles && !overlays.view) drawCooling(overlayContext, lampWidth, 1, overlays.bottles(), overlays.ceilingCool || 1)
      if (look.showFlow && overlays.flowAt) drawFlow(overlayContext, lampWidth, lampHeight, 1, look, overlays.flowAt)
      if (overlays.view) drawCups(overlayContext, lampWidth, lampHeight, overlays.view, 1 / k)
    } else if (overlayShown) {
      overlay.remove()
      overlayShown = false
    }
    profile.overlays = now() - t
  }

  return { render, resize, profile, pixels: () => width * height, kind: 'webgl', takePlaces: statics.take, flyPlaces: statics.fly, placesNow: statics.placesNow }
}

const CORNERS = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]]
const IDENTITY = { k: 1, ox: 0, oy: 0 }
