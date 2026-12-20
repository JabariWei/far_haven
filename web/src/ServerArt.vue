<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import './assets/isles/palette.css'
import dayUrl from './assets/isles/day.webp'
import nightUrl from './assets/isles/night.webp'
import { createIsles, type IsleTheme, type IslesScene } from './isles'

const props = defineProps<{ dark?: boolean }>()
const initial: IsleTheme = props.dark ? 'night' : 'day'
const root = ref<HTMLElement>()
const canvas = ref<HTMLCanvasElement>()
const nightImg = ref<HTMLImageElement>()
const dayImg = ref<HTMLImageElement>()
const urls: Record<IsleTheme, string> = { day: dayUrl, night: nightUrl }
let scene: IslesScene | undefined
let seq = 0
let dead = false

/** 底图层次：0 = 夜，1 = 昼。Canvas 引擎可用时由场景逐帧回调，不可用时直接切换。 */
function paintMix(mix: number) {
  nightImg.value?.style.setProperty('opacity', (1 - mix).toFixed(3))
  dayImg.value?.style.setProperty('opacity', mix.toFixed(3))
}

/** 首次用到某主题时才设置 src；等 decode() 成功后才允许换景。 */
function decode(img: HTMLImageElement, url: string): Promise<boolean> {
  if (!img.getAttribute('src')) img.src = url
  if (img.decode) return img.decode().then(() => true, () => img.complete && img.naturalWidth > 0)
  return new Promise(resolve => {
    img.onload = () => resolve(true)
    img.onerror = () => resolve(false)
  })
}

/** 每次请求递增 seq：快速来回切换时，迟到的解码结果一律丢弃，不会乱序覆盖。 */
async function show(theme: IsleTheme, instant = false) {
  const mine = ++seq
  const sc = scene
  const img = theme === 'night' ? nightImg.value : dayImg.value
  if (!img) return
  const ok = await decode(img, urls[theme])
  if (!ok) {
    if (mine === seq) img.removeAttribute('src')
    return
  }
  if (dead || mine !== seq) return
  if (sc) sc.setTheme(theme, instant)
  else paintMix(theme === 'day' ? 1 : 0) // 场景不可用：底图直接切换
}

watch(() => props.dark, d => void show(d ? 'night' : 'day'))

onMounted(() => {
  try {
    scene = createIsles(root.value!, canvas.value!, { initial, onMix: paintMix })
  } catch {
    scene = undefined // 极端环境兜底：仍由 <img> 底图 + palette.css 备用底色显示
    paintMix(initial === 'day' ? 1 : 0)
  }
  void show(initial, true)
})

onBeforeUnmount(() => {
  dead = true
  seq++
  scene?.destroy()
  scene = undefined
})
</script>

<template>
  <div ref="root" class="server-art" :class="dark ? 'is-night' : 'is-day'" aria-hidden="true">
    <div class="isles-stage">
      <img ref="nightImg" class="plate" alt="" draggable="false" decoding="async" />
      <img ref="dayImg" class="plate" alt="" draggable="false" decoding="async" />
      <canvas ref="canvas" class="fx" />
    </div>
  </div>
</template>

<style scoped>
/* 全幅绘本舞台：无遮罩、无交互；顶栏与登录卡片由 App 叠放在上层。 */
.server-art {
  position: absolute;
  inset: 0;
  isolation: isolate;
  overflow: hidden;
  pointer-events: none;
  user-select: none;
  -webkit-user-select: none;
}

/* 原画与 Canvas 同处一个舞台容器：由 isles.ts 的唯一 loop 对其统一做 translate3d + scale(1.035) 浮动/视差，UI 保持静止。 */
.isles-stage {
  position: absolute;
  inset: 0;
  transform: translate3d(0, 0, 0) scale(1.035);
  transform-origin: 50% 50%;
  will-change: transform;
}

/* 备用底色 .is-night / .is-day 来自 palette.css（与 palette.ts 同色板）。 */
.plate,
.fx {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
}

/* 与 isles.ts 的 cover() 共用 --ipx/--ipy：≥16:9 桌面居中 50%/30%（宽屏更靠上护住树冠），竖屏 72%，中间比例平滑过渡。 */
.plate {
  max-width: none;
  max-height: none;
  object-fit: cover;
  object-position: var(--ipx, 50%) var(--ipy, 30%);
  opacity: 0;
  will-change: opacity;
}
</style>
