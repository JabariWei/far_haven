import { memo, useEffect, useRef } from 'react'
import '../../assets/isles/palette.css'
import dayUrl from '../../assets/isles/day.webp'
import nightUrl from '../../assets/isles/night.webp'
import { createIsles, type IsleTheme, type IslesScene } from '../../isles'

interface ServerArtProps {
  dark?: boolean
}

const URLS: Record<IsleTheme, string> = {
  day: dayUrl,
  night: nightUrl
}

function decodeImage(img: HTMLImageElement, url: string): Promise<boolean> {
  if (!img.getAttribute('src')) img.src = url
  if (img.complete && img.naturalWidth > 0) return Promise.resolve(true)

  const waitLoad = new Promise<boolean>((resolve) => {
    const onLoad = () => {
      cleanup()
      resolve(img.naturalWidth > 0)
    }
    const onError = () => {
      cleanup()
      resolve(false)
    }
    const cleanup = () => {
      img.removeEventListener('load', onLoad)
      img.removeEventListener('error', onError)
    }
    img.addEventListener('load', onLoad, { once: true })
    img.addEventListener('error', onError, { once: true })
  })

  if (typeof img.decode !== 'function') return waitLoad
  return waitLoad.then((ok) => {
    if (!ok) return false
    return img.decode().then(
      () => true,
      () => img.complete && img.naturalWidth > 0
    )
  })
}

export const ServerArt = memo(function ServerArt({ dark = false }: ServerArtProps) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const nightImgRef = useRef<HTMLImageElement | null>(null)
  const dayImgRef = useRef<HTMLImageElement | null>(null)
  const sceneRef = useRef<IslesScene | undefined>(undefined)
  const seqRef = useRef(0)
  const deadRef = useRef(false)
  const prevDarkRef = useRef<boolean | null>(null)
  const initialThemeRef = useRef<IsleTheme>(dark ? 'night' : 'day')

  const paintMix = (mix: number) => {
    nightImgRef.current?.style.setProperty('opacity', (1 - mix).toFixed(3))
    dayImgRef.current?.style.setProperty('opacity', mix.toFixed(3))
  }

  const showTheme = async (theme: IsleTheme, instant = false) => {
    const mine = ++seqRef.current
    const img = theme === 'night' ? nightImgRef.current : dayImgRef.current
    if (!img) return
    const ok = await decodeImage(img, URLS[theme])
    if (!ok || deadRef.current || mine !== seqRef.current) return
    if (sceneRef.current) {
      sceneRef.current.setTheme(theme, instant)
    } else {
      paintMix(theme === 'day' ? 1 : 0)
    }
  }

  useEffect(() => {
    deadRef.current = false
    const initial = initialThemeRef.current
    prevDarkRef.current = initial === 'night'
    try {
      if (rootRef.current && canvasRef.current) {
        sceneRef.current = createIsles(rootRef.current, canvasRef.current, {
          initial,
          onMix: paintMix
        })
      }
    } catch {
      sceneRef.current = undefined
      paintMix(initial === 'day' ? 1 : 0)
    }
    paintMix(initial === 'day' ? 1 : 0)
    void showTheme(initial, true)

    return () => {
      deadRef.current = true
      seqRef.current += 1
      sceneRef.current?.destroy()
      sceneRef.current = undefined
      prevDarkRef.current = null
    }
  }, [])

  useEffect(() => {
    if (prevDarkRef.current === null || prevDarkRef.current === dark) return
    prevDarkRef.current = dark
    void showTheme(dark ? 'night' : 'day', false)
  }, [dark])

  const initialNight = initialThemeRef.current === 'night'

  return (
    <div
      ref={rootRef}
      className={`server-art absolute inset-0 overflow-hidden pointer-events-none select-none isolate ${
        dark ? 'is-night' : 'is-day'
      }`}
      aria-hidden="true"
    >
      <div className="isles-stage">
        <img
          ref={nightImgRef}
          src={initialNight ? nightUrl : undefined}
          className={`plate${initialNight ? ' plate-initial' : ''}`}
          alt=""
          draggable={false}
          decoding="async"
        />
        <img
          ref={dayImgRef}
          src={!initialNight ? dayUrl : undefined}
          className={`plate${!initialNight ? ' plate-initial' : ''}`}
          alt=""
          draggable={false}
          decoding="async"
        />
        <canvas ref={canvasRef} className="fx" />
      </div>
    </div>
  )
})
