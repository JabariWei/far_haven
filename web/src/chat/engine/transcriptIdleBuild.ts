/**
 * 4ms idle slice build scheduler ported from OpenChamber's transcriptIdleBuild.ts.
 * Builds urgent visible/sticky slots immediately, then drains offscreen slots in
 * 4ms idle slices ordered closest to the viewport center.
 */

export const URGENT_BUILD_VIEWPORTS = 1
export const IDLE_SLICE_MS = 4
export const IDLE_TIMEOUT_MS = 120

export type IdleScheduler = (
  run: (budgetMs: number) => void,
  timeoutMs: number,
  fallbackBudgetMs: number
) => () => void

export const onIdle: IdleScheduler = (run, timeoutMs, fallbackBudgetMs) => {
  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    const handle = window.requestIdleCallback(
      (deadline) => run(Math.max(1, deadline.timeRemaining())),
      { timeout: timeoutMs }
    )
    return () => window.cancelIdleCallback(handle)
  }
  const handle = setTimeout(() => run(fallbackBudgetMs), 0)
  return () => clearTimeout(handle)
}

export function onNextFrame(run: (time: number) => void): () => void {
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    const frame = window.requestAnimationFrame(run)
    return () => window.cancelAnimationFrame(frame)
  }
  const handle = setTimeout(() => run(nowMs()), 16)
  return () => clearTimeout(handle)
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

export type IdleBuildSlot = {
  readonly index: number
  readonly built: boolean
  readonly sticky: boolean
  readonly carrier: Pick<HTMLElement, 'offsetHeight'>
}

export type IdleBuildHost<S extends IdleBuildSlot> = {
  connected: () => boolean
  owns: (slot: S) => boolean
  build: (slot: S) => void
  commit: () => void
  indexAt: (offset: number) => number
  scroller: () => Pick<HTMLElement, 'scrollTop' | 'clientHeight'>
  shift: () => number
  passPending: () => boolean
  shellsIn: (first: number, last: number) => readonly S[]
  idle?: IdleScheduler
  now?: () => number
}

export class IdleBuilds<S extends IdleBuildSlot> {
  private readonly host: IdleBuildHost<S>
  private readonly queue = new Set<S>()
  private cancel: (() => void) | null = null
  private cancelSettling: (() => void) | null = null

  constructor(host: IdleBuildHost<S>) {
    this.host = host
  }

  get pendingCount(): number {
    return this.queue.size
  }

  private viewport() {
    const scroller = this.host.scroller()
    return {
      top: scroller.scrollTop + this.host.shift(),
      height: Math.max(1, scroller.clientHeight)
    }
  }

  take(pending: Iterable<S>): void {
    this.queue.clear()
    for (const slot of pending) {
      if (this.host.owns(slot) && !slot.built) this.queue.add(slot)
    }
    let built = false
    for (;;) {
      const { top, height } = this.viewport()
      const first = this.host.indexAt(top - height * URGENT_BUILD_VIEWPORTS)
      const last = this.host.indexAt(top + height * (1 + URGENT_BUILD_VIEWPORTS))
      const urgent = new Set([...this.queue].filter((slot) => slot.sticky))
      for (const slot of this.host.shellsIn(first, last)) urgent.add(slot)
      if (urgent.size === 0) break
      for (const slot of urgent) {
        this.queue.delete(slot)
        this.host.build(slot)
      }
      built = true
      if ([...urgent].every((slot) => !slot.built)) break
    }
    if (built) this.host.commit()
    this.schedule()
  }

  settling(): boolean {
    return this.cancelSettling !== null
  }

  private holdUntilNextFrame(): void {
    if (this.cancelSettling || typeof window === 'undefined') return
    this.cancelSettling = onNextFrame(() => {
      this.cancelSettling = null
    })
  }

  stop(): void {
    this.cancelSettling?.()
    this.cancelSettling = null
    this.cancel?.()
    this.cancel = null
    this.queue.clear()
  }

  private schedule(): void {
    if (this.cancel !== null || this.queue.size === 0 || !this.host.connected()) return
    const clock = this.host.now ?? nowMs
    this.cancel = (this.host.idle ?? onIdle)(
      (budget) => {
        this.cancel = null
        if (!this.host.connected()) return
        if (this.host.passPending()) return
        const until = clock() + Math.min(budget, IDLE_SLICE_MS)
        const { top, height } = this.viewport()
        const center = this.host.indexAt(top + height / 2)
        const queue = [...this.queue].sort(
          (a, b) => Math.abs(a.index - center) - Math.abs(b.index - center)
        )
        this.queue.clear()
        for (const [position, slot] of queue.entries()) {
          if (position > 0 && clock() >= until) {
            this.queue.add(slot)
          } else if (this.host.owns(slot) && !slot.built) {
            this.host.build(slot)
            this.host.commit()
            void slot.carrier.offsetHeight
            this.holdUntilNextFrame()
          }
        }
        this.schedule()
      },
      IDLE_TIMEOUT_MS,
      IDLE_SLICE_MS
    )
  }
}
