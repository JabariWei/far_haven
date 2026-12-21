/**
 * React 19 Transcript Smoothness Engine hook combining:
 * - RowWindow (3-viewport build / 6-viewport release horizon)
 * - IdleBuilds (4ms idle slice mounting)
 * - Row height memory (LRU cache keyed by scope + columnWidth + rowKey)
 * - Scroll anchoring across dynamic row height updates
 * - Critically damped follow-glide auto-scroll
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createFollowGlide, type FollowGlide } from '../follow-glide.ts'
import { readRememberedRowHeight, rememberRowHeight } from './rowHeightMemory.ts'
import { anchorAtTop, nearestKeptAnchor, type RowAnchor } from './transcriptAnchor.ts'
import { IdleBuilds, type IdleBuildSlot } from './transcriptIdleBuild.ts'
import {
  KEEP_VIEWPORTS,
  RowWindow,
  computeWindowRanges,
  type WindowSlot
} from './transcriptWindow.ts'

const BOTTOM_STICK_GAP = 48
const SCROLLED_UP_GAP = 120
const DEFAULT_ROW_ESTIMATE = 160

function isIosWebKit(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent
  return /iP(ad|hone|od)/.test(ua) && /WebKit/.test(ua)
}

export interface EngineRowDescriptor {
  id: string
  estimate?: number
  sticky?: boolean
}

interface InternalSlot extends Omit<WindowSlot<EngineRowDescriptor>, 'built' | 'outside'>, Omit<IdleBuildSlot, 'built' | 'carrier'> {
  readonly key: string
  height: number
  top: number
  built: boolean
  outside: boolean
}

export interface TranscriptEngineOptions {
  scope: string
  rows: readonly EngineRowDescriptor[]
  isStreaming: boolean
  paused?: boolean
  contentKey?: number | string
  instantContent?: boolean
  resetKey?: number | string
}

export interface TranscriptEngineResult {
  scrollerRef: React.RefObject<HTMLDivElement | null>
  builtIds: ReadonlySet<string>
  stick: boolean
  fresh: boolean
  scrolledUp: boolean
  onScroll: () => void
  measureRow: (rowId: string, element: HTMLElement | null) => void
  getRowHeight: (rowId: string, fallback?: number) => number
  jumpToBottom: (instant?: boolean) => void
  resetForNewTurn: () => void
  resetScroll: () => void
  notifyContent: (instant?: boolean) => void
}

function makeDummyCarrier(): HTMLElement {
  return { offsetHeight: 0 } as HTMLElement
}

export function useTranscriptEngine(options: TranscriptEngineOptions): TranscriptEngineResult {
  const { scope, rows, isStreaming, paused = false, contentKey, instantContent = false, resetKey } = options

  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const [stick, setStick] = useState(true)
  const [fresh, setFresh] = useState(false)
  const [scrolledUp, setScrolledUp] = useState(false)
  const [builtVersion, setBuiltVersion] = useState(0)

  const stickRef = useRef(true)
  const pausedRef = useRef(paused)
  const streamingRef = useRef(isStreaming)
  const stoppedForLongReplyRef = useRef(false)
  const glideRef = useRef<FollowGlide | null>(null)
  const pendingRafRef = useRef<number | null>(null)
  const columnWidthRef = useRef(760)
  const rowElementsRef = useRef<Map<string, HTMLElement>>(new Map())
  const rowHeightsRef = useRef<Map<string, number>>(new Map())
  const builtSetRef = useRef<Set<string>>(new Set())
  const slotsRef = useRef<InternalSlot[]>([])
  const rowWindowRef = useRef<RowWindow<EngineRowDescriptor, InternalSlot>>(new RowWindow())
  const anchorRef = useRef<RowAnchor<InternalSlot> | null>(null)
  const passPendingRef = useRef(false)
  const resizeObserverRef = useRef<ResizeObserver | null>(null)

  useEffect(() => {
    stickRef.current = stick
  }, [stick])

  useEffect(() => {
    pausedRef.current = paused
  }, [paused])

  useEffect(() => {
    streamingRef.current = isStreaming
  }, [isStreaming])

  const layoutSlots = useCallback(
    (nextRows: readonly EngineRowDescriptor[]): InternalSlot[] => {
      const width = Math.max(240, Math.round(columnWidthRef.current))
      const existing = new Map(slotsRef.current.map((s) => [s.key, s]))
      let cursor = 0
      const slots: InternalSlot[] = nextRows.map((row, index) => {
        const estimate = Math.max(40, Math.round(row.estimate ?? DEFAULT_ROW_ESTIMATE))
        const remembered =
          rowHeightsRef.current.get(row.id) ??
          readRememberedRowHeight(scope, row.id, width, estimate)
        const height = remembered ?? estimate
        const prev = existing.get(row.id)
        const built = builtSetRef.current.has(row.id) || (prev?.built ?? false)
        const carrier = rowElementsRef.current.get(row.id) ?? prev?.carrier ?? makeDummyCarrier()
        const slot: InternalSlot = {
          key: row.id,
          row,
          carrier,
          index,
          sticky: Boolean(row.sticky),
          built,
          outside: false,
          height,
          top: cursor
        }
        cursor += height
        return slot
      })
      return slots
    },
    [scope]
  )

  const indexAt = useCallback((offset: number): number => {
    const slots = slotsRef.current
    if (slots.length === 0) return 0
    if (offset <= 0) return 0
    let lo = 0
    let hi = slots.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (slots[mid].top <= offset) lo = mid
      else hi = mid - 1
    }
    return lo
  }, [])

  const idleBuildsRef = useRef<IdleBuilds<InternalSlot> | null>(null)

  const ensureIdleBuilds = useCallback(() => {
    if (idleBuildsRef.current) return idleBuildsRef.current
    idleBuildsRef.current = new IdleBuilds<InternalSlot>({
      connected: () => Boolean(scrollerRef.current?.isConnected),
      owns: (slot) => slotsRef.current[slot.index]?.key === slot.key,
      build: (slot) => {
        slot.built = true
        builtSetRef.current.add(slot.key)
        rowWindowRef.current.built(slot)
      },
      commit: () => {
        setBuiltVersion((v) => v + 1)
      },
      indexAt,
      scroller: () => scrollerRef.current ?? { scrollTop: 0, clientHeight: 600 },
      shift: () => 0,
      passPending: () => passPendingRef.current,
      shellsIn: (first, last) => {
        const slots = slotsRef.current
        const out: InternalSlot[] = []
        for (let i = Math.max(0, first); i <= last && i < slots.length; i += 1) {
          if (!slots[i].built) out.push(slots[i])
        }
        return out
      }
    })
    return idleBuildsRef.current
  }, [indexAt])

  const captureAnchor = useCallback(
    (scroller: HTMLElement): RowAnchor<InternalSlot> | null => {
      const slots = slotsRef.current
      if (slots.length === 0) return null
      const idx = indexAt(scroller.scrollTop)
      const slot = slots[idx]
      if (!slot) return null
      return anchorAtTop(
        slots,
        { slot, offset: slot.top - scroller.scrollTop },
        (candidate) => candidate.top - scroller.scrollTop
      )
    },
    [indexAt]
  )

  const applyWindowPass = useCallback(() => {
    const scroller = scrollerRef.current
    const slots = slotsRef.current
    if (!scroller || slots.length === 0) {
      if (builtSetRef.current.size > 0) {
        builtSetRef.current.clear()
        rowWindowRef.current.clear()
      }
      return
    }
    const scrollHeight = Math.max(
      scroller.scrollHeight,
      slots[slots.length - 1].top + slots[slots.length - 1].height
    )
    const viewportHeight = Math.max(1, scroller.clientHeight)
    rowWindowRef.current.recordScrollHeight(scrollHeight)
    rowWindowRef.current.setStickyHeads(slots, (row) => row.id)

    // Always build the last 8 rows immediately so streaming and initial scroll-to-bottom never flash placeholders.
    const forceTailStart = Math.max(0, slots.length - 8)
    for (let i = forceTailStart; i < slots.length; i += 1) {
      if (!slots[i].built) {
        slots[i].built = true
        builtSetRef.current.add(slots[i].key)
        rowWindowRef.current.built(slots[i])
      }
    }

    if (scrollHeight <= viewportHeight * (1 + KEEP_VIEWPORTS)) {
      let added = false
      for (const slot of slots) {
        if (!slot.built) {
          slot.built = true
          builtSetRef.current.add(slot.key)
          rowWindowRef.current.built(slot)
          added = true
        }
      }
      if (added) setBuiltVersion((v) => v + 1)
      return
    }

    const ranges = computeWindowRanges({
      scrollTop: scroller.scrollTop,
      viewportHeight,
      slotCount: slots.length,
      indexAt
    })
    const work = rowWindowRef.current.update(slots, ranges)
    let released = false
    for (const slot of work.release) {
      if (slot.index >= forceTailStart) continue
      slot.built = false
      builtSetRef.current.delete(slot.key)
      rowWindowRef.current.forget(slot)
      released = true
    }
    if (released) setBuiltVersion((v) => v + 1)
    if (work.build.length > 0) {
      ensureIdleBuilds().take(work.build)
    }
  }, [ensureIdleBuilds, indexAt])

  // Rebuild slots whenever rows or scope change while preserving scroll anchor.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    const previousSlots = slotsRef.current
    const prevAnchor = scroller && !stickRef.current ? captureAnchor(scroller) : null
    const nextSlots = layoutSlots(rows)
    slotsRef.current = nextSlots

    if (scroller && prevAnchor && previousSlots.length > 0 && nextSlots.length > 0) {
      const keptKeys = new Set(nextSlots.map((s) => s.key))
      const fallback = keptKeys.has(prevAnchor.slot.key)
        ? prevAnchor
        : nearestKeptAnchor(previousSlots, keptKeys, prevAnchor)
      if (fallback) {
        const nextSlot = nextSlots.find((s) => s.key === fallback.slot.key)
        if (nextSlot) {
          anchorRef.current = { slot: nextSlot, offset: fallback.offset }
        }
      }
    }

    // Ensure newly appended tail rows are immediately built.
    const nextIds = new Set(nextSlots.map((s) => s.key))
    for (const id of [...builtSetRef.current]) {
      if (!nextIds.has(id)) {
        builtSetRef.current.delete(id)
      }
    }
    applyWindowPass()
  }, [applyWindowPass, captureAnchor, layoutSlots, rows])

  // Reset cache/window when switching session scope.
  useEffect(() => {
    idleBuildsRef.current?.stop()
    rowWindowRef.current.clear()
    builtSetRef.current.clear()
    rowHeightsRef.current.clear()
    rowElementsRef.current.clear()
    anchorRef.current = null
    stoppedForLongReplyRef.current = false
    setStick(true)
    stickRef.current = true
    setFresh(false)
    setScrolledUp(false)
    setBuiltVersion((v) => v + 1)
  }, [scope])

  const updateScrollFlags = useCallback((el: HTMLElement) => {
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight
    setScrolledUp(gap > SCROLLED_UP_GAP)
    if (gap <= BOTTOM_STICK_GAP) {
      stickRef.current = true
      setStick(true)
      setFresh(false)
    }
  }, [])

  const aimBottom = useCallback(
    (instant: boolean) => {
      const el = scrollerRef.current
      if (!el || pausedRef.current) return
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
      const glide = glideRef.current
      if (instant || !glide) {
        glide?.stop()
        el.scrollTop = maxScroll
        updateScrollFlags(el)
        return
      }
      glide.aim(maxScroll, maxScroll, false)
    },
    [updateScrollFlags]
  )

  const maybeStopForLongReply = useCallback((el: HTMLElement): boolean => {
    if (!streamingRef.current || stoppedForLongReplyRef.current) return false
    const slots = slotsRef.current
    const lastRow = slots[slots.length - 1]
    if (!lastRow) return false
    const turnEl = el.querySelector<HTMLElement>(`[data-turn-id="${lastRow.key}"]`)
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
    stoppedForLongReplyRef.current = true
    stickRef.current = false
    setStick(false)
    setFresh(true)
    if (glideRef.current) glideRef.current.aim(desiredTop, desiredTop, false)
    else el.scrollTop = desiredTop
    updateScrollFlags(el)
    return true
  }, [updateScrollFlags])

  const notifyContent = useCallback(
    (instant = false) => {
      if (pausedRef.current) return
      if (!stickRef.current) {
        setFresh(true)
        return
      }
      setFresh(false)
      if (instant) {
        window.requestAnimationFrame(() => {
          if (stickRef.current && !pausedRef.current) aimBottom(true)
        })
        return
      }
      if (pendingRafRef.current !== null) return
      pendingRafRef.current = window.requestAnimationFrame(() => {
        pendingRafRef.current = null
        const el = scrollerRef.current
        if (!el || !stickRef.current || pausedRef.current) return
        if (maybeStopForLongReply(el)) return
        aimBottom(false)
      })
    },
    [aimBottom, maybeStopForLongReply]
  )

  useEffect(() => {
    if (contentKey !== undefined) {
      notifyContent(instantContent)
    }
  }, [contentKey, instantContent, notifyContent])

  useEffect(() => {
    if (resetKey === undefined) return
    stoppedForLongReplyRef.current = false
    stickRef.current = true
    setStick(true)
    setFresh(false)
    setScrolledUp(false)
    glideRef.current?.stop()
    const el = scrollerRef.current
    if (el) el.scrollTop = 0
  }, [resetKey])

  // Attach wheel/touch/pointer/keyboard listeners, ResizeObserver, and FollowGlide.
  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    columnWidthRef.current = Math.max(240, el.clientWidth)

    const onUserScrollIntent = () => {
      if (stickRef.current) glideRef.current?.stop()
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

    el.addEventListener('wheel', onUserScrollIntent, { passive: true })
    el.addEventListener('touchstart', onUserScrollIntent, { passive: true })
    el.addEventListener('pointerdown', onUserScrollIntent, { passive: true })
    el.addEventListener('keydown', onKeyDown)

    const glide = createFollowGlide({
      node: el,
      shouldContinue: () => stickRef.current && !pausedRef.current,
      onSettle: () => {
        if (scrollerRef.current) updateScrollFlags(scrollerRef.current)
      },
      onYield: () => {
        glideRef.current?.stop()
        stickRef.current = false
        setStick(false)
      },
      native: isIosWebKit()
    })
    glideRef.current = glide

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            for (const entry of entries) {
              if (entry.target === el) {
                columnWidthRef.current = Math.max(240, entry.contentRect.width)
                const slots = slotsRef.current
                if (
                  !rowWindowRef.current.skipResize(
                    slots.length,
                    entry.contentRect.height,
                    el.scrollHeight
                  )
                ) {
                  applyWindowPass()
                }
                if (stickRef.current && !pausedRef.current && !streamingRef.current) {
                  aimBottom(true)
                }
                continue
              }
              const rowId = (entry.target as HTMLElement).getAttribute('data-turn-id')
              if (!rowId) continue
              const height = Math.round(entry.contentRect.height)
              if (height <= 0) continue
              const prev = rowHeightsRef.current.get(rowId)
              rowHeightsRef.current.set(rowId, height)
              const slot = slotsRef.current.find((s) => s.key === rowId)
              if (slot) {
                rememberRowHeight(
                  scope,
                  rowId,
                  Math.round(columnWidthRef.current),
                  Math.max(40, Math.round(slot.row.estimate ?? DEFAULT_ROW_ESTIMATE)),
                  height
                )
                const delta = height - slot.height
                slot.height = height
                if (delta !== 0 && !stickRef.current && slot.top < el.scrollTop) {
                  el.scrollTop += delta
                }
              }
              if (prev !== height && stickRef.current && !pausedRef.current) {
                notifyContent(false)
              }
            }
          })
        : null
    resizeObserverRef.current = observer
    observer?.observe(el)

    return () => {
      el.removeEventListener('wheel', onUserScrollIntent)
      el.removeEventListener('touchstart', onUserScrollIntent)
      el.removeEventListener('pointerdown', onUserScrollIntent)
      el.removeEventListener('keydown', onKeyDown)
      glide.dispose()
      glideRef.current = null
      observer?.disconnect()
      resizeObserverRef.current = null
      if (pendingRafRef.current !== null) {
        window.cancelAnimationFrame(pendingRafRef.current)
        pendingRafRef.current = null
      }
      idleBuildsRef.current?.stop()
    }
  }, [aimBottom, applyWindowPass, notifyContent, scope, updateScrollFlags])

  const measureRow = useCallback(
    (rowId: string, element: HTMLElement | null) => {
      const prevEl = rowElementsRef.current.get(rowId)
      if (prevEl && prevEl !== element) {
        resizeObserverRef.current?.unobserve(prevEl)
      }
      if (!element) {
        rowElementsRef.current.delete(rowId)
        return
      }
      rowElementsRef.current.set(rowId, element)
      resizeObserverRef.current?.observe(element)
      const height = Math.round(element.getBoundingClientRect().height)
      if (height > 0) {
        rowHeightsRef.current.set(rowId, height)
        const slot = slotsRef.current.find((s) => s.key === rowId)
        if (slot) {
          rememberRowHeight(
            scope,
            rowId,
            Math.max(240, Math.round(columnWidthRef.current)),
            Math.max(40, Math.round(slot.row.estimate ?? DEFAULT_ROW_ESTIMATE)),
            height
          )
          slot.height = height
        }
      }
    },
    [scope]
  )

  const getRowHeight = useCallback(
    (rowId: string, fallback = DEFAULT_ROW_ESTIMATE): number => {
      return (
        rowHeightsRef.current.get(rowId) ??
        readRememberedRowHeight(
          scope,
          rowId,
          Math.max(240, Math.round(columnWidthRef.current)),
          Math.max(40, Math.round(fallback))
        ) ??
        fallback
      )
    },
    [scope]
  )

  const onScroll = useCallback(() => {
    const el = scrollerRef.current
    if (!el) return
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight
    setScrolledUp(gap > SCROLLED_UP_GAP)
    const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight)
    if (gap <= BOTTOM_STICK_GAP) {
      stickRef.current = true
      setStick(true)
      setFresh(false)
      if (!streamingRef.current) stoppedForLongReplyRef.current = false
    } else if (!glideRef.current?.isAimedAt(maxScroll)) {
      stickRef.current = false
      setStick(false)
    }
    applyWindowPass()
  }, [applyWindowPass])

  const jumpToBottom = useCallback(
    (instant = false) => {
      stoppedForLongReplyRef.current = false
      stickRef.current = true
      setStick(true)
      setFresh(false)
      window.requestAnimationFrame(() => aimBottom(instant))
    },
    [aimBottom]
  )

  const resetForNewTurn = useCallback(() => {
    stoppedForLongReplyRef.current = false
    stickRef.current = true
    setStick(true)
    setFresh(false)
  }, [])

  const resetScroll = useCallback(() => {
    stoppedForLongReplyRef.current = false
    stickRef.current = true
    setStick(true)
    setFresh(false)
    setScrolledUp(false)
    glideRef.current?.stop()
    const el = scrollerRef.current
    if (el) el.scrollTop = 0
  }, [])

  const builtIds = useMemo(() => {
    void builtVersion
    return new Set(builtSetRef.current)
  }, [builtVersion])

  return {
    scrollerRef,
    builtIds,
    stick,
    fresh,
    scrolledUp,
    onScroll,
    measureRow,
    getRowHeight,
    jumpToBottom,
    resetForNewTurn,
    resetScroll,
    notifyContent
  }
}
