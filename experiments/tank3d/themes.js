// The lamp's built in themes and its ?theme= link, copied from src/ui/settings.js (themes) and
// src/ui/settingsPanel.js (readThemeLink): settings.js imports fntags by its bare name and reads the
// window on load, so it cannot be imported into a page without the lamp's import map. Keep these in
// step with the lamp by hand while this is an experiment.

const rgb = (r, g, b) => ({ r, g, b })
export const themes = [
  { name: 'Thermal', heatCold: rgb(0, 0, 0), heatCool: rgb(90, 0, 130), heatWarm: rgb(220, 30, 0), heatHot: rgb(255, 220, 0), heatPeak: rgb(255, 255, 255), bgColor: rgb(0, 0, 0), flowSlow: rgb(90, 0, 130), flowFast: rgb(255, 220, 0) },
  { name: 'Spectrum', heatCold: rgb(114, 0, 255), heatCool: rgb(0, 176, 255), heatWarm: rgb(44, 255, 0), heatHot: rgb(249, 255, 0), heatPeak: rgb(255, 0, 0), bgColor: rgb(0, 0, 0), flowSlow: rgb(30, 0, 90), flowFast: rgb(255, 230, 0), heatCoolAt: 0.261, heatWarmAt: 0.5, heatHotAt: 0.739 },
  { name: 'Neon', heatCold: rgb(0, 0, 0), heatCool: rgb(0, 174, 255), heatWarm: rgb(255, 0, 191), heatHot: rgb(255, 188, 2), heatPeak: rgb(235, 225, 139), bgColor: rgb(15, 10, 40), flowSlow: rgb(0, 120, 160), flowFast: rgb(255, 230, 0), heatCoolAt: 0.248, heatWarmAt: 0.44, heatHotAt: 0.674 },
  { name: 'Fluoro', heatCold: rgb(0, 71, 255), heatCool: rgb(68, 255, 0), heatWarm: rgb(255, 126, 20), heatHot: rgb(255, 95, 0), heatPeak: rgb(255, 0, 0), bgColor: rgb(0, 0, 0), flowSlow: rgb(0, 55, 255), flowFast: rgb(255, 40, 40), heatCoolAt: 0.316, heatWarmAt: 0.449, heatHotAt: 0.7 },
  { name: 'Nightbloom', heatCold: rgb(0, 0, 0), heatCool: rgb(90, 0, 130), heatWarm: rgb(191, 105, 18), heatHot: rgb(27, 137, 75), heatPeak: rgb(26, 91, 96), bgColor: rgb(0, 0, 0), flowSlow: rgb(90, 0, 130), flowFast: rgb(255, 220, 0), heatCoolAt: 0.25, heatWarmAt: 0.5, heatHotAt: 0.72 },
  { name: 'Acid', heatCold: rgb(0, 0, 0), heatCool: rgb(20, 140, 20), heatWarm: rgb(120, 240, 0), heatHot: rgb(230, 255, 60), heatPeak: rgb(52, 255, 0), bgColor: rgb(255, 255, 255), flowSlow: rgb(0, 80, 20), flowFast: rgb(240, 255, 100), heatCoolAt: 0.16, heatWarmAt: 0.327, heatHotAt: 0.84 }
]

const STOPS = ['heatCold', 'heatCool', 'heatWarm', 'heatHot', 'heatPeak']
const THEME_KEYS = [...STOPS, 'bgColor', 'flowSlow', 'flowFast', 'heatCoolAt', 'heatWarmAt', 'heatHotAt']

// settingsPanel.js readThemeLink: base64url JSON, colours as six hex digits (or {r, g, b} in the
// first links), places as numbers; null when there is none or it does not read.
export function readThemeLink (search = window.location.search) {
  const code = new URLSearchParams(search).get('theme')
  if (!code) return null
  try {
    const t = JSON.parse(decodeURIComponent(escape(atob(code.replace(/-/g, '+').replace(/_/g, '/')))))
    for (const k of THEME_KEYS) if (typeof t[k] === 'string' && /^[0-9a-f]{6}$/i.test(t[k])) t[k] = { r: parseInt(t[k].slice(0, 2), 16), g: parseInt(t[k].slice(2, 4), 16), b: parseInt(t[k].slice(4, 6), 16) }
    const colour = c => c && [c.r, c.g, c.b].every(v => Number.isFinite(v) && v >= 0 && v <= 255)
    if (!t || typeof t.name !== 'string' || !STOPS.every(k => colour(t[k]))) return null
    const theme = { name: t.name.slice(0, 24) || 'Shared' }
    for (const k of THEME_KEYS) {
      if (k.endsWith('At')) { if (Number(t[k]) > 0 && Number(t[k]) < 1) theme[k] = Number(t[k]) } else if (colour(t[k])) theme[k] = { r: Math.round(t[k].r), g: Math.round(t[k].g), b: Math.round(t[k].b) }
    }
    if (!theme.bgColor) theme.bgColor = rgb(0, 0, 0)
    return theme
  } catch (e) { return null }
}

// The same link's code for a theme (settingsPanel.js themeLink), for testing a link.
export function themeCode (theme) {
  const hex = c => [c.r, c.g, c.b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('')
  const out = { name: theme.name }
  for (const k of THEME_KEYS) if (theme[k] !== undefined) out[k] = k.endsWith('At') ? Math.round(theme[k] * 1000) / 1000 : hex(theme[k])
  return btoa(unescape(encodeURIComponent(JSON.stringify(out)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
