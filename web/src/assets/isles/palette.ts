/**
 * FarHaven 登录页绘本插画专用色板（设计审计基础设施文件：只含颜色常量与配色函数）。
 * 供 isles.ts 的 Canvas2D 精灵、星月、光束、飞鸟与花瓣读取；
 * CSS 备用底色见同目录 palette.css（#081231 / #79b9ea 与 FALLBACK_BG 同值）。
 */

export type Rgb = readonly [r: number, g: number, b: number]
export type ColorStop = readonly [offset: number, color: string]
export type ColorStops = readonly ColorStop[]

const rgba = (r: number, g: number, b: number, a = 1) => `rgba(${r},${g},${b},${a})`

/** 原画解码前 / Canvas 不可用时的备用底色：夜空与晴空。 */
export const FALLBACK_BG = { night: '#081231', day: '#79b9ea' } as const

/** 径向渐变色标：暖灯、晶石、星月冷光、蓝星、星芯、花粉、太阳。 */
export const GLOW_STOPS = {
  warm: [[0, rgba(255, 238, 198)], [0.16, rgba(255, 203, 124, 0.78)], [0.42, rgba(255, 155, 68, 0.3)], [0.72, rgba(255, 135, 50, 0.08)], [1, rgba(255, 130, 45, 0)]],
  cyan: [[0, rgba(232, 253, 255)], [0.18, rgba(140, 226, 255, 0.78)], [0.46, rgba(72, 170, 255, 0.28)], [0.78, rgba(60, 140, 255, 0.06)], [1, rgba(60, 140, 255, 0)]],
  cool: [[0, rgba(248, 252, 255)], [0.22, rgba(190, 220, 255, 0.62)], [0.55, rgba(130, 180, 255, 0.2)], [1, rgba(110, 160, 255, 0)]],
  blue: [[0, rgba(214, 238, 255, 0.95)], [0.3, rgba(130, 185, 255, 0.45)], [0.65, rgba(90, 150, 255, 0.12)], [1, rgba(80, 140, 255, 0)]],
  star: [[0, rgba(255, 255, 255)], [0.3, rgba(226, 239, 255, 0.82)], [0.64, rgba(170, 205, 255, 0.22)], [1, rgba(150, 190, 255, 0)]],
  pollen: [[0, rgba(255, 255, 248)], [0.25, rgba(255, 244, 205, 0.72)], [0.55, rgba(255, 230, 170, 0.22)], [1, rgba(255, 220, 150, 0)]],
  sun: [[0, rgba(255, 255, 245)], [0.1, rgba(255, 247, 218, 0.85)], [0.28, rgba(255, 232, 178, 0.38)], [0.58, rgba(255, 214, 150, 0.12)], [1, rgba(255, 205, 140, 0)]],
} as const satisfies Record<string, ColorStops>

/** 云雾漂流的两组染色：夜为冷蓝白，昼为暖白。 */
export const CLOUD_TINTS = {
  night: [[158, 184, 236], [136, 164, 224]],
  day: [[255, 255, 255], [255, 248, 232]],
} as const satisfies Record<'night' | 'day', readonly [Rgb, Rgb]>

/** 云朵色：按 RGB 染色与透明度生成 rgba。 */
export const cloudRgba = (tint: Rgb, alpha: number) => rgba(tint[0], tint[1], tint[2], alpha)

export const MOON_FILL = rgba(255, 247, 222)
export const STAR_FLARE = rgba(226, 238, 255, 0.96)
export const METEOR_STOPS: ColorStops = [[0, rgba(255, 253, 242, 0.95)], [0.2, rgba(205, 228, 255, 0.65)], [1, rgba(150, 195, 255, 0)]]
export const FIREFLY_CORE = { warm: rgba(255, 246, 214, 1), cool: rgba(228, 245, 255, 1) } as const
export const BIRD_INK = rgba(24, 58, 92)
export const BIRD_IVORY = rgba(248, 243, 229, 0.96)
export const PETAL_FILL = { warm: rgba(255, 243, 218, 0.96), cool: rgba(255, 205, 217, 0.95), sheen: rgba(255, 255, 255, 0.95) } as const

/** 晴阳光束的暖色渐变色标（alpha 为光束强度，0–1）。 */
export const sunRayStops = (alpha: number): ColorStop[] => [
  [0, rgba(255, 248, 225, alpha)],
  [0.25, rgba(255, 241, 205, alpha * 0.8)],
  [0.62, rgba(255, 236, 190, alpha * 0.3)],
  [1, rgba(255, 232, 180, 0)],
]
