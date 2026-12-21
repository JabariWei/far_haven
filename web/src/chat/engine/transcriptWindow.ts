/**
 * Transcript windowing math ported from OpenChamber's transcriptWindow.ts.
 * Uses a 3-viewport near/build horizon and a 6-viewport keep/release horizon
 * while pinning sticky user-prompt heads for any visible or kept turn.
 */

export const BUILD_VIEWPORTS = 3
export const KEEP_VIEWPORTS = 6
export const RESIZE_SLACK_VIEWPORTS = 0.5

export type WindowSlot<R> = {
  readonly row: R
  readonly carrier: HTMLElement
  readonly index: number
  readonly sticky: boolean
  readonly built: boolean
  outside: boolean
}

export type WindowRanges = {
  nearStart: number
  nearEnd: number
  keepStart: number
  keepEnd: number
}

export type WindowWork<S> = {
  build: S[]
  release: S[]
  keep: S[]
}

export interface RangeOptions {
  scrollTop: number
  viewportHeight: number
  slotCount: number
  indexAt: (offset: number) => number
  buildViewports?: number
  keepViewports?: number
}

export function computeWindowRanges(options: RangeOptions): WindowRanges {
  const {
    scrollTop,
    viewportHeight,
    slotCount,
    indexAt,
    buildViewports = BUILD_VIEWPORTS,
    keepViewports = KEEP_VIEWPORTS
  } = options
  if (slotCount <= 0) {
    return { nearStart: 0, nearEnd: -1, keepStart: 0, keepEnd: -1 }
  }
  const height = Math.max(1, viewportHeight)
  const lastIndex = slotCount - 1
  const clamp = (value: number) => Math.max(0, Math.min(lastIndex, value))

  const nearStart = clamp(indexAt(scrollTop - height * buildViewports))
  const nearEnd = clamp(indexAt(scrollTop + height * (1 + buildViewports)))
  const keepStart = clamp(indexAt(scrollTop - height * keepViewports))
  const keepEnd = clamp(indexAt(scrollTop + height * (1 + keepViewports)))

  return {
    nearStart: Math.min(nearStart, nearEnd),
    nearEnd: Math.max(nearStart, nearEnd),
    keepStart: Math.min(keepStart, keepEnd),
    keepEnd: Math.max(keepStart, keepEnd)
  }
}

export class RowWindow<R, S extends WindowSlot<R>> {
  private readonly builtSlots = new Set<S>()
  private readonly stickyByTurn = new Map<string, S>()
  private turnOf: (row: R) => string | null = () => null
  private lastScrollHeight = 0

  get builtCount(): number {
    return this.builtSlots.size
  }

  recordScrollHeight(scrollHeight: number): void {
    this.lastScrollHeight = scrollHeight
  }

  skipResize(
    slotCount: number,
    viewport: number,
    scrollHeight: number,
    keepViewports = KEEP_VIEWPORTS,
    slackViewports = RESIZE_SLACK_VIEWPORTS
  ): boolean {
    return (
      this.builtSlots.size >= slotCount &&
      (scrollHeight <= viewport * (1 + keepViewports) ||
        Math.abs(scrollHeight - this.lastScrollHeight) < viewport * slackViewports)
    )
  }

  needsWindowOnRows(slotCount: number, scrollerSize: number, keepViewports = KEEP_VIEWPORTS): boolean {
    return (
      this.builtSlots.size < slotCount ||
      this.lastScrollHeight > Math.max(1, scrollerSize) * (1 + keepViewports)
    )
  }

  built(slot: S): void {
    this.builtSlots.add(slot)
  }

  forget(slot: S): void {
    this.builtSlots.delete(slot)
  }

  clear(): void {
    this.builtSlots.clear()
    this.stickyByTurn.clear()
  }

  setStickyHeads(slots: readonly S[], turnIdOf: (row: R) => string | null): void {
    this.turnOf = turnIdOf
    this.stickyByTurn.clear()
    for (const slot of slots) {
      const turnId = slot.sticky ? turnIdOf(slot.row) : null
      if (turnId) this.stickyByTurn.set(turnId, slot)
    }
  }

  update(slots: readonly S[], { nearStart, nearEnd, keepStart, keepEnd }: WindowRanges): WindowWork<S> {
    const work: WindowWork<S> = { build: [], release: [], keep: [] }
    const keptHeads = this.headsOf(slots, keepStart, keepEnd)
    for (const head of this.headsOf(slots, nearStart, nearEnd)) {
      head.outside = false
      if (!head.built) work.build.push(head)
    }
    for (let index = nearStart; index <= nearEnd && index < slots.length; index += 1) {
      const slot = slots[index]
      slot.outside = false
      if (!slot.built && !work.build.includes(slot)) work.build.push(slot)
    }
    for (const slot of this.builtSlots) {
      slot.outside = (slot.index < keepStart || slot.index > keepEnd) && !keptHeads.has(slot)
      ;(slot.outside ? work.release : work.keep).push(slot)
    }
    return work
  }

  private headsOf(slots: readonly S[], start: number, end: number): Set<S> {
    const heads = new Set<S>()
    if (start > end) return heads
    let lastTurn: string | null = null
    for (let index = Math.max(0, start); index <= end && index < slots.length; index += 1) {
      const turnId = this.turnOf(slots[index].row)
      if (!turnId || turnId === lastTurn) continue
      lastTurn = turnId
      const head = this.stickyByTurn.get(turnId)
      if (head) heads.add(head)
    }
    return heads
  }
}
