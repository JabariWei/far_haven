/**
 * Bounded LRU cache for measured transcript row heights, ported from
 * OpenChamber's rowHeightMemory.ts.
 */

const MAX_ENTRIES = 4000

type Remembered = {
  estimate: number
  height: number
}

const heights = new Map<string, Remembered>()

const keyOf = (scope: string, rowKey: string, columnWidth: number): string =>
  `${scope}\u0000${columnWidth}\u0000${rowKey}`

export const readRememberedRowHeight = (
  scope: string,
  rowKey: string,
  columnWidth: number,
  estimate: number
): number | null => {
  const key = keyOf(scope, rowKey, columnWidth)
  const remembered = heights.get(key)
  if (!remembered || remembered.estimate !== estimate) return null
  heights.delete(key)
  heights.set(key, remembered)
  return remembered.height
}

export const rememberRowHeight = (
  scope: string,
  rowKey: string,
  columnWidth: number,
  estimate: number,
  height: number
): void => {
  const key = keyOf(scope, rowKey, columnWidth)
  heights.delete(key)
  heights.set(key, { estimate, height: Math.round(height) })
  if (heights.size > MAX_ENTRIES) {
    const oldest = heights.keys().next().value
    if (oldest !== undefined) heights.delete(oldest)
  }
}

export const clearRememberedRowHeights = (scope?: string): void => {
  if (!scope) {
    heights.clear()
    return
  }
  const prefix = `${scope}\u0000`
  for (const key of heights.keys()) {
    if (key.startsWith(prefix)) heights.delete(key)
  }
}

export const rememberedRowHeightCount = (): number => heights.size
