import { nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { createFollowGlide, type FollowGlide } from './follow-glide.ts'

const BOTTOM_STICK_GAP = 48
const SCROLLED_UP_GAP = 120

function isIosWebKit(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  return /iP(ad|hone|od)/.test(ua) && /WebKit/.test(ua)
}

export interface TranscriptScrollOptions {
  scrollerRef: Ref<HTMLElement | null>
  activeTurnElGetter: () => HTMLElement | null
  isStreaming: () => boolean
  paused?: () => boolean
}

export function useTranscriptScroll(options: TranscriptScrollOptions) {
  const { scrollerRef, activeTurnElGetter, isStreaming, paused } = options
  const stick = ref(true)
  const fresh = ref(false)
  const scrolledUp = ref(false)

  let glide: FollowGlide | null = null
  let boundEl: HTMLElement | null = null
  let stoppedForLongReply = false
  let pendingRaf: number | null = null

  const updateScrollFlags = (el: HTMLElement) => {
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight
    scrolledUp.value = gap > SCROLLED_UP_GAP
    if (gap <= BOTTOM_STICK_GAP) {
      stick.value = true
      fresh.value = false
    }
  }

  const yieldFollow = () => {
    glide?.stop()
    stick.value = false
  }

  const onUserScrollIntent = () => {
    if (stick.value) {
      glide?.stop()
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (
      event.key === 'PageUp' ||
      event.key === 'Home' ||
      event.key === 'ArrowUp' ||
      event.key === 'PageDown' ||
      event.key === 'End'
    ) {
      onUserScrollIntent()
    }
  }

  const detachListeners = () => {
    if (boundEl) {
      boundEl.removeEventListener('wheel', onUserScrollIntent)
      boundEl.removeEventListener('touchstart', onUserScrollIntent)
      boundEl.removeEventListener('pointerdown', onUserScrollIntent)
      boundEl.removeEventListener('keydown', onKeyDown)
      boundEl = null
    }
    glide?.dispose()
    glide = null
  }

  const attachListeners = (el: HTMLElement | null) => {
    if (el === boundEl) return
    detachListeners()
    if (!el) return
    boundEl = el
    el.addEventListener('wheel', onUserScrollIntent, { passive: true })
    el.addEventListener('touchstart', onUserScrollIntent, { passive: true })
    el.addEventListener('pointerdown', onUserScrollIntent, { passive: true })
    el.addEventListener('keydown', onKeyDown)
    glide = createFollowGlide({
      node: el,
      shouldContinue: () => stick.value && !paused?.(),
      onSettle: () => {
        if (boundEl) updateScrollFlags(boundEl)
      },
      onYield: yieldFollow,
      native: isIosWebKit()
    })
  }

  watch(scrollerRef, (el) => attachListeners(el), { immediate: true })

  const aimBottom = (instant: boolean) => {
    const el = scrollerRef.value
    if (!el || paused?.()) return
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    if (instant || !glide) {
      glide?.stop()
      el.scrollTop = maxScroll
      updateScrollFlags(el)
      return
    }
    glide.aim(maxScroll, maxScroll, false)
  }

  const maybeStopForLongReply = (el: HTMLElement): boolean => {
    if (!isStreaming() || stoppedForLongReply) return false
    const turnEl = activeTurnElGetter()
    if (!turnEl) return false
    const assistantEl = turnEl.querySelector<HTMLElement>('[data-assistant-body]') ?? turnEl
    const assistantHeight = assistantEl.getBoundingClientRect().height
    if (assistantHeight <= Math.max(240, el.clientHeight - 48)) return false

    const sr = el.getBoundingClientRect()
    const ar = assistantEl.getBoundingClientRect()
    const desiredTop = Math.max(
      0,
      Math.min(el.scrollHeight - el.clientHeight, el.scrollTop + (ar.top - sr.top) - 16)
    )
    stoppedForLongReply = true
    stick.value = false
    fresh.value = true
    if (glide) {
      glide.aim(desiredTop, desiredTop, false)
    } else {
      el.scrollTop = desiredTop
    }
    updateScrollFlags(el)
    return true
  }

  const notifyContent = (instant = false) => {
    if (paused?.()) return
    if (!stick.value) {
      fresh.value = true
      return
    }
    fresh.value = false
    if (instant) {
      void nextTick(() => {
        if (stick.value && !paused?.()) aimBottom(true)
      })
      return
    }
    if (pendingRaf !== null) return
    pendingRaf = window.requestAnimationFrame(() => {
      pendingRaf = null
      const el = scrollerRef.value
      if (!el || !stick.value || paused?.()) return
      if (maybeStopForLongReply(el)) return
      aimBottom(false)
    })
  }

  const jumpToBottom = (instant = false) => {
    stoppedForLongReply = false
    stick.value = true
    fresh.value = false
    void nextTick(() => aimBottom(instant))
  }

  const resetForNewTurn = () => {
    stoppedForLongReply = false
    stick.value = true
    fresh.value = false
  }

  const resetScroll = () => {
    stoppedForLongReply = false
    stick.value = true
    fresh.value = false
    scrolledUp.value = false
    glide?.stop()
    void nextTick(() => {
      const el = scrollerRef.value
      if (el) el.scrollTop = 0
    })
  }

  const onScroll = () => {
    const el = scrollerRef.value
    if (!el) return
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight
    scrolledUp.value = gap > SCROLLED_UP_GAP
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    if (gap <= BOTTOM_STICK_GAP) {
      stick.value = true
      fresh.value = false
      if (!isStreaming()) stoppedForLongReply = false
    } else if (!glide?.isAimedAt(maxScroll)) {
      stick.value = false
    }
  }

  onBeforeUnmount(() => {
    if (pendingRaf !== null) {
      window.cancelAnimationFrame(pendingRaf)
      pendingRaf = null
    }
    detachListeners()
  })

  return {
    stick,
    fresh,
    scrolledUp,
    notifyContent,
    jumpToBottom,
    resetForNewTurn,
    resetScroll,
    onScroll
  }
}
