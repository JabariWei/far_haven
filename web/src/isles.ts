/**
 * FarHaven 登录页绘本背景引擎：两份原始 2560×1440 昼夜原画 + 轻量 Canvas2D 局部动效。
 * 所有坐标在 1600×900 舞台空间内定义，由 cover() 与原画 16:9 cover 裁切严格同步；颜色全部取自 assets/isles/palette.ts。
 */
import { BIRD_IVORY, CLOUD_TINTS, FIREFLY_CORE, GLOW_STOPS, METEOR_STOPS, MOON_FILL, PETAL_FILL, STAR_FLARE, cloudRgba, sunRayStops, type ColorStops, type Rgb } from './assets/isles/palette'

export type IsleTheme = 'day' | 'night'
export interface IslesOptions { initial: IsleTheme; onMix?: (mix: number) => void }
export interface IslesScene { setTheme(theme: IsleTheme, instant?: boolean): void; destroy(): void }

const DW = 2560, DH = 1440, W = 1600, H = 900, TAU = Math.PI * 2, STEP = 1000 / 24
const clamp = (v: number, a = 0, b = 1) => (v < a ? a : v > b ? b : v)
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t) }
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const hash = (n: number) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x) }

/**
 * 2560×1440 原画的 16:9 cover 几何：桌面（≥16:9）水平居中、纵向靠上护住树冠；
 * 竖屏横向锚定 72%，介于方形与 16:9 之间的窗口从 72% 平滑过渡到 50%，让右侧小屋始终留在画面。
 */
export function cover(vw: number, vh: number) {
  const aspect = vw / Math.max(1, vh), portrait = aspect < 1
  const px = aspect <= 1 ? 0.72 : aspect >= 16 / 9 ? 0.5 : lerp(0.72, 0.5, (aspect - 1) / (16 / 9 - 1))
  const py = portrait ? 0.5 : aspect > 2 ? 0.14 : 0.3
  const s = Math.max(vw / DW, vh / DH), rw = DW * s
  return { ox: (vw - rw) * px, oy: (vh - DH * s) * py, k: rw / W, px, py }
}

const ctx2d = (el: HTMLCanvasElement): CanvasRenderingContext2D | null => { try { return el.getContext('2d') } catch { return null } }

/** 预渲染全部发光 / 云雾 / 弯月精灵；Canvas2D 不可用时返回 null，场景退化为只显示原画底图。 */
function makeSprites() {
  const cv = (w: number, h = w) => Object.assign(document.createElement('canvas'), { width: w, height: h })
  if (!ctx2d(cv(1))) return null
  const glow = (size: number, stops: ColorStops) => {
    const c = cv(size), x = ctx2d(c)!, g = x.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2)
    for (const [p, col] of stops) g.addColorStop(p, col)
    x.fillStyle = g; x.fillRect(0, 0, size, size); return c
  }
  const cloud = (seed: number, tint: Rgb, peak: number) => {
    const c = cv(640, 240), x = ctx2d(c)!, r = rng(seed)
    const puff = (cx: number, cy: number, rad: number, a: number, sx: number, sy: number) => {
      const g = x.createRadialGradient(cx, cy, 0, cx, cy, rad)
      g.addColorStop(0, cloudRgba(tint, a)); g.addColorStop(0.52, cloudRgba(tint, a * 0.5)); g.addColorStop(1, cloudRgba(tint, 0))
      x.save(); x.translate(cx, cy); x.scale(sx, sy); x.translate(-cx, -cy); x.fillStyle = g; x.beginPath(); x.arc(cx, cy, rad, 0, TAU); x.fill(); x.restore()
    }
    for (let i = 0; i < 18; i++) { const u = (i + r() * 0.9) / 18, env = Math.sin(Math.PI * u) ** 0.65; puff(50 + u * 540 + (r() - 0.5) * 46, 152 - env * (24 + r() * 36) + (r() - 0.5) * 26, 30 + env * 44 + r() * 22, peak * (0.55 + r() * 0.45), 1.45, 0.82) }
    for (let i = 0; i < 6; i++) puff(90 + r() * 460, 172 + (r() - 0.5) * 10, 55 + r() * 35, peak * 0.35, 1.7, 0.55)
    return c
  }
  // 弯月：外圆减去右上偏移的遮罩圆，月牙最宽处约 0.4R
  const moon = cv(160), mx = ctx2d(moon)!
  mx.fillStyle = MOON_FILL; mx.beginPath(); mx.arc(80, 80, 50, 0, TAU); mx.fill()
  mx.globalCompositeOperation = 'destination-out'; mx.beginPath(); mx.arc(97, 74, 48, 0, TAU); mx.fill()
  return {
    warm: glow(128, GLOW_STOPS.warm), cyan: glow(128, GLOW_STOPS.cyan), cool: glow(96, GLOW_STOPS.cool), blue: glow(96, GLOW_STOPS.blue),
    star: glow(64, GLOW_STOPS.star), pollen: glow(96, GLOW_STOPS.pollen), sun: glow(256, GLOW_STOPS.sun), moon,
    cloudN: [cloud(101, CLOUD_TINTS.night[0], 0.23), cloud(202, CLOUD_TINTS.night[1], 0.21)],
    cloudD: [cloud(303, CLOUD_TINTS.day[0], 0.26), cloud(404, CLOUD_TINTS.day[1], 0.23)],
  }
}
type Sprites = NonNullable<ReturnType<typeof makeSprites>>

/* ---------------- 场景数据（坐标取自原画 2560×1440） ---------------- */

type Star = { x: number; y: number; r: number; a: number; sp: number; ph: number; big: boolean; c: number }
const STARS: Star[] = []
{
  const r = rng(0x5eed1)
  const mk = (x: number, y: number): Star => { const big = r() < 0.09; return { x, y, r: big ? 1.5 + r() * 0.6 : 0.45 + r() * 0.75, a: big ? 0.82 : 0.26 + r() * 0.46, sp: 0.45 + r() * 1.5, ph: r() * TAU, big, c: r() < 0.26 ? 0 : r() < 0.25 ? 1 : 2 } }
  for (let i = 0; i < 78; i++) STARS.push(mk(r() * 0.52, 0.025 + Math.pow(r(), 1.1) * 0.435))
  for (let i = 0; i < 8; i++) STARS.push(mk(0.5 + r() * 0.075, 0.022 + r() * 0.07))
}

type Glow = { x: number; y: number; r: number; a: number; sp: number; ph: number; cyan: boolean }
const glowAt = (x: number, y: number, r: number, a: number, sp: number, ph: number, cyan = false): Glow => ({ x, y, r, a, sp, ph, cyan })
const GLOWS: Glow[] = [ // 小屋窗灯（上 7）· 树梢提灯（中 5）· 岩壁晶石（下 5）
  glowAt(0.719, 0.468, 0.115, 0.15, 0.55, 0.2), glowAt(0.768, 0.473, 0.062, 0.11, 0.8, 1.2), glowAt(0.788, 0.488, 0.05, 0.1, 0.7, 2.3),
  glowAt(0.649, 0.439, 0.062, 0.12, 0.9, 0.7), glowAt(0.764, 0.377, 0.048, 0.1, 0.65, 1.9), glowAt(0.67, 0.378, 0.042, 0.08, 0.8, 2.8), glowAt(0.734, 0.421, 0.034, 0.08, 0.7, 0.3),
  glowAt(0.855, 0.277, 0.08, 0.2, 0.75, 0.4), glowAt(0.831, 0.253, 0.05, 0.15, 1, 1.5), glowAt(0.792, 0.323, 0.052, 0.14, 0.9, 2.4), glowAt(0.811, 0.343, 0.046, 0.12, 0.8, 1), glowAt(0.747, 0.231, 0.04, 0.13, 1, 2),
  glowAt(0.566, 0.854, 0.062, 0.2, 0.7, 0.5, true), glowAt(0.601, 0.931, 0.055, 0.18, 0.6, 1.8, true), glowAt(0.51, 0.776, 0.04, 0.14, 0.8, 2.6, true),
  glowAt(0.636, 0.828, 0.046, 0.16, 0.75, 1.2, true), glowAt(0.58, 0.849, 0.034, 0.11, 0.9, 0.8, true),
]

const FIREFLIES = (() => { // 左侧云海 10 只 + 屋前/檐下/卡片两侧/晶石与卡片下方 22 只（避开卡片遮挡区）
  const r = rng(0xf1ef1e)
  const zone = (count: number, x0: number, x1: number, y0: number, y1: number, left: boolean) => Array.from({ length: count }, () => ({
    x: x0 + r() * (x1 - x0), y: y0 + r() * (y1 - y0),
    ax: 0.012 + r() * (left ? 0.03 : 0.026), ay: 0.012 + r() * (left ? 0.028 : 0.032),
    sp: 0.2 + r() * (left ? 0.3 : 0.42), ph: r() * TAU,
    size: (left ? 1.3 : 1.8) + r() * (left ? 1.5 : 2.2),
    kind: left ? (r() < 0.55 ? 2 : 0) : r() < 0.22 ? 1 : r() < 0.25 ? 2 : 0,
    tw: (left ? 0.9 : 1.25) + r() * (left ? 1.5 : 2),
    base: left ? 0.44 + r() * 0.3 : 0.68 + r() * 0.26,
  }))
  return [
    ...zone(10, 0.04, 0.44, 0.42, 0.9, true),
    ...zone(5, 0.46, 0.63, 0.31, 0.58, false),
    ...zone(4, 0.58, 0.9, 0.27, 0.47, false),
    ...zone(4, 0.915, 0.968, 0.2, 0.62, false),
    ...zone(5, 0.42, 0.62, 0.72, 0.95, false),
    ...zone(4, 0.7, 0.98, 0.875, 0.955, false),
  ]
})()
const BOKEH = (() => { const r = rng(0xb0ce4); return Array.from({ length: 6 }, () => ({ x: 0.5 + r() * 0.48, y: 0.45 + r() * 0.46, size: 16 + r() * 16, sp: 0.08 + r() * 0.12, ph: r() * TAU, cyan: r() < 0.4, a: 0.04 + r() * 0.035 })) })()

type Wisp = [x: number, y: number, w: number, sp: number, aN: number, aD: number, ph: number, sprite: 0 | 1, flip?: boolean]
const WISPS: Wisp[] = [ // 沿画中云海漂流的雾带（x, y, 宽度, 速度, 夜/昼透明度, 相位, 云型, 翻转）：七层错落、约 1.6 倍通透、速度略快
  [0.02, 0.8, 0.46, 0.015, 0.24, 0.35, 0, 0], [0.34, 0.9, 0.52, 0.019, 0.21, 0.38, 1.2, 1, true], [0.18, 0.72, 0.34, 0.012, 0.13, 0.26, 2.4, 0],
  [0.7, 0.955, 0.4, 0.023, 0.21, 0.35, 3.1, 1, true], [0.84, 0.93, 0.34, 0.016, 0.16, 0.27, 4, 0],
  [0.52, 0.835, 0.3, 0.02, 0.1, 0.17, 5.1, 1], [0.28, 0.965, 0.36, 0.026, 0.12, 0.2, 0.7, 0],
]
const METEORS = [{ period: 12.5, sx: 0.44, sy: 0.035, span: 0.05, dx: -0.165, dy: 0.15, k: 1, seed: 2.7, first: 2.35 }, { period: 19.5, sx: 0.3, sy: 0.08, span: 0.06, dx: -0.135, dy: 0.105, k: 0.72, seed: 9.1, first: 9.8 }]
const SUN = { x: 0.745, y: 0.185 }
const RAYS: [ang: number, len: number, wd: number, a: number, ph: number][] = [
  [1.9, 0.66, 0.036, 0.1, 0.3], [2.04, 0.74, 0.044, 0.088, 1.4], [2.18, 0.62, 0.032, 0.095, 2.6],
  [2.31, 0.56, 0.038, 0.078, 3.7], [2.45, 0.46, 0.028, 0.082, 4.8], [2.6, 0.38, 0.034, 0.064, 5.5],
]
// 两群淡象牙色飞鸟横掠左上开阔天空（y 0.16~0.26）；t=3.2 首帧分别位于 x≈0.375 / 0.225，速度约 45 / 38 px/s。
const FLOCKS = [{ y: 0.195, sp: 0.028, off: 0.3654, count: 6, seed: 1.7, scale: 1 }, { y: 0.228, sp: 0.0235, off: 0.2298, count: 4, seed: 4.3, scale: 0.95 }]
const MOTES = (() => { const r = rng(0xda11); return Array.from({ length: 24 }, () => ({ x: r(), y: 0.18 + r() * 0.66, ax: 0.01 + r() * 0.025, ay: 0.008 + r() * 0.022, sp: 0.004 + r() * 0.008, ph: r() * TAU, size: 1.25 + r() * 2.4, a: 0.26 + r() * 0.42, warm: r() < 0.7, tw: 0.5 + r() * 1.3 })) })()
const PETALS = (() => { // 10 片从树下/岛缘飘落，6 片散布画面中下部；缓慢下坠 + 横向摆动 + 翻转
  const r = rng(0xda12)
  return Array.from({ length: 16 }, (_, i) => {
    const nearTree = i < 10
    return { x: nearTree ? 0.42 + r() * 0.54 : 0.05 + r() * 0.72, y: nearTree ? 0.28 + r() * 0.56 : 0.48 + r() * 0.48, sp: 0.004 + r() * 0.009, fall: 0.02 + r() * 0.024, ph: r() * TAU, size: 5.2 + r() * 4, rot: 0.4 + r() * 0.8, sway: 0.016 + r() * 0.03, a: 0.52 + r() * 0.3, warm: r() < 0.58 }
  })
})()

/* ---------------- 绘制 ---------------- */

const stamp = (c: CanvasRenderingContext2D, img: HTMLCanvasElement, x: number, y: number, rad: number, alpha: number) => {
  c.globalAlpha = clamp(alpha); c.drawImage(img, x - rad, y - rad, rad * 2, rad * 2)
}

function paintWisps(c: CanvasRenderingContext2D, s: Sprites, t: number, aN: number, aD: number) {
  c.save(); c.globalCompositeOperation = 'screen'
  for (const [wx, wy, ww, wsp, wN, wD, ph, sprite, flip] of WISPS) {
    const x = ((((wx + 0.25 + t * wsp) % 1.5) + 1.5) % 1.5 - 0.25) * W
    const y = (wy + Math.sin(t * 0.17 + ph) * 0.007 + Math.sin(t * 0.09 + ph * 1.6) * 0.004) * H, dw = ww * W, dh = (dw * 240) / 640
    for (const [amt, spr, wa, phase] of [[aN, s.cloudN[sprite], wN, 0], [aD, s.cloudD[sprite], wD, 1]] as const) {
      if (amt <= 0.002) continue
      c.globalAlpha = clamp(amt * wa * (0.88 + 0.12 * Math.sin(t * 0.21 + ph + phase)))
      if (flip) { c.save(); c.translate(x, y); c.scale(-1, 1); c.drawImage(spr, -dw / 2, -dh / 2, dw, dh); c.restore() }
      else c.drawImage(spr, x - dw / 2, y - dh / 2, dw, dh)
    }
  }
  c.restore()
}

function paintNight(c: CanvasRenderingContext2D, s: Sprites, t: number, a: number, animate: boolean) {
  // 星空（仅左上开阔夜空）与弯月
  c.save(); c.globalCompositeOperation = 'lighter'
  for (const st of STARS) {
    const wave = 0.5 + 0.5 * Math.sin(t * st.sp + st.ph)
    const alpha = clamp(a * st.a * (0.2 + 0.8 * Math.pow(wave, 1.35)))
    if (alpha < 0.012) continue
    const x = st.x * W, y = st.y * H
    stamp(c, st.c === 1 ? s.pollen : st.c === 2 ? s.blue : s.star, x, y, st.r * (st.big ? 5.4 : 3.2) * (0.92 + 0.14 * wave), alpha)
    if (!st.big) continue
    const len = st.r * (6.2 + 0.8 * wave)
    c.globalAlpha = clamp(alpha * (0.55 + 0.35 * wave)); c.strokeStyle = STAR_FLARE; c.lineWidth = 1.02; c.lineCap = 'round'
    c.beginPath(); c.moveTo(x - len, y); c.lineTo(x + len, y); c.moveTo(x, y - len); c.lineTo(x, y + len); c.stroke()
  }
  const mx = 0.408 * W, my = 0.138 * H, mr = 0.024 * H
  stamp(c, s.cool, mx, my, 0.16 * H * (1 + 0.03 * Math.sin(t * 0.45)), a * 0.17)
  c.globalCompositeOperation = 'source-over'
  stamp(c, s.moon, mx, my, mr * 1.6, a * 0.92)
  c.restore()

  // 窗灯、树梢提灯、晶石呼吸；偶发流星
  c.save(); c.globalCompositeOperation = 'lighter'
  for (const g of GLOWS) {
    const wave = 0.5 + 0.5 * Math.sin(t * g.sp + g.ph)
    const f = 0.72 + 0.34 * wave + 0.06 * Math.sin(t * g.sp * 2.3 + g.ph * 1.7)
    stamp(c, g.cyan ? s.cyan : s.warm, g.x * W, g.y * H, g.r * H * (0.94 + 0.1 * wave), a * g.a * 1.12 * f)
  }
  if (animate) for (const m of METEORS) {
    const idx = Math.floor(t / m.period)
    const start = idx === 0 ? m.first : idx * m.period + 1 + hash(idx * 17.13 + m.seed) * 6.5
    const p = (t - start) / 1.35
    if (p <= 0 || p >= 1) continue
    const env = Math.sin(Math.PI * p) * m.k, hx = (m.sx + hash(idx * 7.77 + m.seed) * m.span + m.dx * p) * W, hy = (m.sy + hash(idx * 3.1 + m.seed + 5) * 0.065 + m.dy * p) * H
    const ang = Math.atan2(m.dy * H, m.dx * W), tail = (0.1 + 0.04 * p) * H, tx = hx - Math.cos(ang) * tail, ty = hy - Math.sin(ang) * tail
    const grad = c.createLinearGradient(hx, hy, tx, ty)
    for (const [p0, col] of METEOR_STOPS) grad.addColorStop(p0, col)
    c.strokeStyle = grad; c.lineWidth = 2.1; c.lineCap = 'round'; c.globalAlpha = clamp(a * env)
    c.beginPath(); c.moveTo(hx, hy); c.lineTo(tx, ty); c.stroke()
    stamp(c, s.cool, hx, hy, 12, a * env * 0.95)
  }
  c.restore()

  paintWisps(c, s, t, a, 0)

  // 柔焦光斑与屋前、晶石、左侧云海的萤火
  c.save(); c.globalCompositeOperation = 'lighter'
  for (const b of BOKEH) {
    const x = (b.x + Math.sin(t * b.sp + b.ph) * 0.02) * W, y = (b.y + Math.cos(t * b.sp * 0.8 + b.ph * 1.4) * 0.018) * H
    stamp(c, b.cyan ? s.cyan : s.warm, x, y, b.size * (1 + 0.06 * Math.sin(t * 0.35 + b.ph)), a * b.a * (0.75 + 0.25 * Math.sin(t * 0.45 + b.ph * 1.7)))
  }
  const kinds = [s.warm, s.cyan, s.cool]
  for (const f of FIREFLIES) {
    const x = (f.x + Math.sin(t * f.sp + f.ph) * f.ax + Math.sin(t * f.sp * 0.43 + f.ph * 1.9) * f.ax * 0.55 + Math.sin(t * f.sp * 0.27 + f.ph * 2.7) * f.ax * 0.22) * W
    const y = (f.y + Math.cos(t * f.sp * 0.83 + f.ph * 1.3) * f.ay + Math.sin(t * f.sp * 0.37 + f.ph * 0.7) * f.ay * 0.5 + Math.cos(t * f.sp * 0.51 + f.ph * 1.7) * f.ay * 0.25) * H
    const tw = Math.pow(0.5 + 0.5 * Math.sin(t * f.tw + f.ph * 2.4), 1.6), alpha = clamp(a * f.base * (0.26 + 0.74 * tw))
    if (alpha < 0.02) continue
    stamp(c, kinds[f.kind], x, y, f.size * (2.7 + 0.7 * tw), alpha)
    c.globalAlpha = alpha * 0.95; c.fillStyle = f.kind === 0 ? FIREFLY_CORE.warm : FIREFLY_CORE.cool
    c.beginPath(); c.arc(x, y, Math.max(0.9, f.size * 0.75), 0, TAU); c.fill()
  }
  c.restore()
}

function paintDay(c: CanvasRenderingContext2D, s: Sprites, t: number, a: number) {
  // 树冠间的暖阳、呼吸光晕与柔和光束
  const sx = SUN.x * W, sy = SUN.y * H
  c.save(); c.globalCompositeOperation = 'lighter'
  stamp(c, s.sun, sx, sy, 0.3 * H * (1 + 0.015 * Math.sin(t * 0.5)), a * (0.22 + 0.025 * Math.sin(t * 0.62)))
  stamp(c, s.sun, sx, sy, 0.065 * H * (1 + 0.06 * Math.sin(t * 0.9 + 0.7)), a * 0.42)
  for (const [ang0, len0, wd, ra, ph] of RAYS) {
    const ang = ang0 + Math.sin(t * 0.11 + ph) * 0.022, len = len0 * W * (1 + 0.025 * Math.sin(t * 0.13 + ph * 1.3)), hw = len * (wd + 0.012 * Math.sin(t * 0.09 + ph))
    const ex = sx + Math.cos(ang) * len, ey = sy + Math.sin(ang) * len, nx = -Math.sin(ang), ny = Math.cos(ang), al = ra * a * 0.82 * (0.82 + 0.18 * Math.sin(t * 0.21 + ph * 1.8))
    const grad = c.createLinearGradient(sx, sy, ex, ey)
    for (const [p0, col] of sunRayStops(al)) grad.addColorStop(p0, col)
    c.globalAlpha = 1; c.fillStyle = grad; c.beginPath(); c.moveTo(sx, sy); c.lineTo(ex + nx * hw, ey + ny * hw); c.lineTo(ex - nx * hw, ey - ny * hw); c.closePath(); c.fill()
  }
  c.restore()

  paintWisps(c, s, t, 0, a)

  // 两群淡象牙色飞鸟振翅横掠左上开阔天空（避开下方文案）
  c.save(); c.lineCap = 'round'; c.lineJoin = 'round'; c.strokeStyle = BIRD_IVORY; c.fillStyle = BIRD_IVORY
  for (const fl of FLOCKS) {
    const fx = ((t * fl.sp + fl.off) % 0.66) - 0.08, fade = smooth(0.11, 0.16, fx) * (1 - smooth(0.43, 0.48, fx))
    if (fade <= 0.01) continue
    const fy = fl.y + Math.sin(t * 0.24 + fl.seed) * 0.008
    for (let i = 0; i < fl.count; i++) {
      const rank = Math.ceil(i / 2), side = i === 0 ? 0 : i % 2 ? 1 : -1
      const cx = (fx - rank * 0.023 - (i ? 0.006 : 0)) * W, cy = (fy + side * rank * 0.011 + Math.sin(t * 0.7 + i * 1.3 + fl.seed) * 0.0024) * H
      const size = (10.6 + hash(i * 3.3 + fl.seed) * 2) * fl.scale, lift = Math.sin(t * (7.2 + hash(i * 1.7 + fl.seed) * 2.2) + i * 1.55 + fl.seed * 2) * size * 0.72
      c.globalAlpha = clamp(a * fade * (0.92 - rank * 0.03)); c.lineWidth = Math.max(1.55 * fl.scale, 1.25)
      c.beginPath(); c.moveTo(cx - size, cy - lift); c.quadraticCurveTo(cx - size * 0.5, cy - size * 0.18 - lift * 0.34, cx, cy + size * 0.05)
      c.quadraticCurveTo(cx + size * 0.5, cy - size * 0.18 - lift * 0.34, cx + size, cy - lift); c.stroke()
      c.beginPath(); c.ellipse(cx, cy + size * 0.08, size * 0.15, size * 0.09, 0, 0, TAU); c.fill()
    }
  }
  c.restore()

  // 漂浮花粉光点
  c.save(); c.globalCompositeOperation = 'lighter'
  for (const m of MOTES) {
    const x = ((((m.x + t * m.sp + 0.06) % 1.12) + 1.12) % 1.12 - 0.06) * W + Math.sin(t * 0.35 + m.ph) * m.ax * W, y = (m.y + Math.sin(t * 0.27 + m.ph) * m.ay + Math.sin(t * 0.11 + m.ph * 1.7) * 0.01) * H
    const glow = Math.pow(0.5 + 0.5 * Math.sin(t * m.tw + m.ph * 2), 1.3), alpha = clamp(a * m.a * (0.45 + 0.55 * glow))
    if (alpha < 0.012) continue
    stamp(c, m.warm ? s.pollen : s.cool, x, y, m.size * (2.6 + 0.5 * glow), alpha)
  }
  c.restore()

  // 随风飘落的花瓣：树下与画面下部缓慢下坠、横向游移并翻转
  c.save()
  for (const p of PETALS) {
    const x = ((((p.x + t * p.sp + 0.08) % 1.16) + 1.16) % 1.16 - 0.08) * W
      + Math.sin(t * 0.46 + p.ph) * p.sway * W + Math.sin(t * 0.21 + p.ph * 1.6) * p.sway * 0.4 * W
    const yn = ((((p.y + t * p.fall + 0.04) % 1.08) + 1.08) % 1.08) - 0.04
    const y = (yn + Math.cos(t * 0.38 + p.ph * 1.2) * 0.008) * H
    const edge = smooth(-0.04, 0.04, yn) * (1 - smooth(0.96, 1.04, yn))
    const alpha = clamp(a * p.a * edge * (0.72 + 0.28 * Math.sin(t * 0.6 + p.ph)))
    if (alpha < 0.012) continue
    const tumble = 0.28 + 0.62 * Math.abs(Math.cos(t * p.rot * 0.85 + p.ph))
    c.save(); c.translate(x, y); c.rotate(t * p.rot + p.ph * 2 + Math.sin(t * 0.5 + p.ph) * 0.45); c.scale(1, tumble)
    c.globalAlpha = alpha; c.fillStyle = p.warm ? PETAL_FILL.warm : PETAL_FILL.cool
    c.beginPath(); c.ellipse(0, 0, p.size, p.size * 0.52, 0.3, 0, TAU); c.fill()
    c.globalAlpha = alpha * 0.65; c.fillStyle = PETAL_FILL.sheen
    c.beginPath(); c.ellipse(-p.size * 0.25, -p.size * 0.12, p.size * 0.45, p.size * 0.18, 0.3, 0, TAU); c.fill()
    c.restore()
  }
  c.restore()
}

/* ---------------- 舞台控制 ---------------- */

export function createIsles(root: HTMLElement, canvas: HTMLCanvasElement, opts: IslesOptions): IslesScene {
  // Canvas2D 不可用时 fx 为 null：跳过 Canvas 绘制；底图透明度、几何变量与舞台浮动/视差照常工作。
  let fx: { ctx: CanvasRenderingContext2D; sprites: Sprites } | null = null
  try {
    const c = canvas.getContext('2d'), s = c ? makeSprites() : null
    if (c && s) fx = { ctx: c, sprites: s }
  } catch { fx = null }
  const reduceQ = window.matchMedia('(prefers-reduced-motion: reduce)')
  // 两张原画与 Canvas 同处 .isles-stage：由唯一 loop 同步位移/缩放，底图与动效锚点始终对齐。
  const stage = typeof root.querySelector === 'function' ? root.querySelector<HTMLElement>('.isles-stage') : null
  const REST = 'translate3d(0px, 0px, 0) scale(1.035)'
  let reduced = reduceQ.matches, visible = document.visibilityState !== 'hidden', dead = false
  let w = 0, h = 0, cr = 1, ox = 0, oy = 0, k = 1, raf = 0, last = 0, acc = 0, elapsed = 0
  let mix = opts.initial === 'day' ? 1 : 0, emitted = mix, time = 3.2
  let driftT = 0 // 浮动时钟从 0 起步，首帧即开始缓慢起伏
  const par = { x: 0, y: 0, tx: 0, ty: 0 } // 指针视差：当前 / 目标（CSS px）
  const trans = { active: false, from: mix, to: mix, p: 0, dur: 1.8 }

  const emit = (force = false) => {
    if (!force && Math.abs(mix - emitted) < 0.0005) return
    emitted = mix; opts.onMix?.(mix)
  }
  const applyStage = () => {
    if (!stage || !w || !h) return
    if (reduced) { stage.style.transform = REST; return }
    // 无交互：上下约 ±6~8px、周期约 10s 的浮动（叠一层轻谐波）+ 约 13s 的轻微水平漂移
    const ampY = clamp(h * 0.009, 5, 8), ampX = clamp(w * 0.002, 1.5, 3.2)
    const bob = ampY * (0.8 * Math.sin(driftT * (TAU / 10.2)) + 0.2 * Math.sin(driftT * (TAU / 6) + 0.9))
    const drift = ampX * (0.7 * Math.sin(driftT * (TAU / 13)) + 0.3 * Math.sin(driftT * (TAU / 21.6) + 0.6))
    // 位移合计硬限幅在各轴 1.5% 内（scale 1.035 另有 1.75% 余量），绝不露边
    const x = clamp(drift + par.x, -w * 0.015, w * 0.015), y = clamp(bob + par.y, -h * 0.015, h * 0.015)
    stage.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(1.035)`
  }
  const paint = () => {
    if (!fx || !w || !h) return
    const c = fx.ctx
    c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, canvas.width, canvas.height)
    c.setTransform(cr * k, 0, 0, cr * k, cr * ox, cr * oy); c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high'
    if (1 - mix > 0.003) paintNight(c, fx.sprites, time, 1 - mix, !reduced)
    if (mix > 0.003) paintDay(c, fx.sprites, time, mix)
  }
  const resize = () => {
    const cw = root.clientWidth, ch = root.clientHeight
    if (!cw || !ch) return
    const c = cover(cw, ch)
    w = cw; h = ch; ox = c.ox; oy = c.oy; k = c.k
    root.style.setProperty('--ipx', `${(c.px * 100).toFixed(2)}%`); root.style.setProperty('--ipy', `${(c.py * 100).toFixed(2)}%`)
    let r = Math.min(window.devicePixelRatio || 1, 1.5)
    if (w * h * r * r > 2_200_000) r = Math.sqrt(2_200_000 / (w * h))
    cr = r; canvas.width = Math.max(1, Math.round(w * r)); canvas.height = Math.max(1, Math.round(h * r))
    paint(); applyStage()
  }
  const frame = (now: number) => {
    // 单帧最多推进 0.12s，并在取帧后丢弃积压：卡顿 / 休眠后不追帧
    const raw = Math.min(0.12, Math.max(0, (now - last) / 1000))
    last = now; acc += raw; elapsed += raw
    if (acc >= STEP / 1000 - 0.004) { // 约 24fps：60/120Hz 下按 2、3 帧间隔交替取帧
      acc = Math.max(0, Math.min(acc - STEP / 1000, 0.03))
      const dt = Math.min(0.12, elapsed); elapsed = 0; time = (time + dt) % 86400; driftT += dt
      // 指针视差：帧率无关的阻尼跟随；离开后目标归零并平滑回正
      const kp = 1 - Math.exp(-dt * 4.2)
      par.x += (par.tx - par.x) * kp; par.y += (par.ty - par.y) * kp
      if (!par.tx && Math.abs(par.x) < 0.02) par.x = 0
      if (!par.ty && Math.abs(par.y) < 0.02) par.y = 0
      if (trans.active) {
        trans.p = Math.min(1, trans.p + dt / trans.dur); mix = lerp(trans.from, trans.to, ease(trans.p))
        if (trans.p >= 1) { mix = trans.to; trans.active = false; emit(true) } else emit()
      }
      applyStage(); paint()
    }
    raf = requestAnimationFrame(frame)
  }
  const start = () => {
    if (raf || dead || reduced || !visible) return
    last = performance.now(); acc = elapsed = 0; raf = requestAnimationFrame(frame)
  }
  const stop = () => { if (raf) cancelAnimationFrame(raf); raf = 0 }
  const setTheme = (theme: IsleTheme, instant = false) => {
    const goal = theme === 'day' ? 1 : 0
    if (instant || reduced) { trans.active = false; mix = goal; emit(true); paint(); return }
    if (!trans.active && Math.abs(mix - goal) < 0.002) { emit(true); return }
    trans.from = mix; trans.to = goal; trans.p = 0; trans.dur = 0.6 + 1.2 * Math.abs(goal - mix); trans.active = true; start()
  }
  const resetStage = () => {
    driftT = 0; par.x = par.y = par.tx = par.ty = 0
    if (stage) stage.style.transform = REST
  }
  const onReduce = (e: MediaQueryListEvent) => {
    reduced = e.matches
    if (!reduced) { start(); return }
    stop(); resetStage(); if (trans.active) { mix = trans.to; trans.active = false }
    emit(true); paint()
  }
  const onVisibility = () => { visible = document.visibilityState !== 'hidden'; if (!visible) stop(); else if (reduced) paint(); else start() }
  // 指针视差：忽略触摸输入；归一化用缓存的 w/h，事件里不做布局读取
  const onPointerMove = (e: PointerEvent) => {
    if (reduced || e.pointerType === 'touch') return
    par.tx = clamp((e.clientX / Math.max(1, w)) * 2 - 1, -1, 1) * 9
    par.ty = clamp((e.clientY / Math.max(1, h)) * 2 - 1, -1, 1) * 5
  }
  const onPointerLeave = (e: PointerEvent) => { if (e.pointerType !== 'touch') par.tx = par.ty = 0 }
  const resetPointer = () => { par.tx = par.ty = 0 }

  const ro = new ResizeObserver(resize)
  ro.observe(root)
  document.addEventListener('visibilitychange', onVisibility); reduceQ.addEventListener('change', onReduce)
  window.addEventListener('pointermove', onPointerMove, { passive: true })
  document.addEventListener('pointerleave', onPointerLeave, { passive: true })
  window.addEventListener('blur', resetPointer)
  emit(true); resize(); start()

  return {
    setTheme,
    destroy() {
      dead = true; stop(); ro.disconnect()
      document.removeEventListener('visibilitychange', onVisibility); reduceQ.removeEventListener('change', onReduce)
      window.removeEventListener('pointermove', onPointerMove); document.removeEventListener('pointerleave', onPointerLeave)
      window.removeEventListener('blur', resetPointer)
    },
  }
}
