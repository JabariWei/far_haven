import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BUILD_VIEWPORTS,
  KEEP_VIEWPORTS,
  RowWindow,
  computeWindowRanges
} from '../src/chat/engine/transcriptWindow.ts'
import { IdleBuilds, IDLE_SLICE_MS } from '../src/chat/engine/transcriptIdleBuild.ts'
import {
  anchorAtBottom,
  anchorAtEdge,
  anchorAtTop,
  nearestKeptAnchor
} from '../src/chat/engine/transcriptAnchor.ts'
import {
  clearRememberedRowHeights,
  readRememberedRowHeight,
  rememberRowHeight,
  rememberedRowHeightCount
} from '../src/chat/engine/rowHeightMemory.ts'

function makeSlots(count, height = 200) {
  return Array.from({ length: count }, (_, index) => ({
    key: `row-${index}`,
    row: { id: `row-${index}`, turnId: `turn-${Math.floor(index / 2)}` },
    carrier: { offsetHeight: height },
    index,
    sticky: index % 2 === 0,
    built: false,
    outside: false,
    height,
    top: index * height
  }))
}

test('transcriptWindow uses 3-viewport build and 6-viewport release horizons', () => {
  assert.equal(BUILD_VIEWPORTS, 3)
  assert.equal(KEEP_VIEWPORTS, 6)

  const slots = makeSlots(40, 200) // total 8000px
  const viewportHeight = 400
  const scrollTop = 4000 // center around index 20..21
  const indexAt = (offset) => Math.max(0, Math.min(slots.length - 1, Math.floor(offset / 200)))

  const ranges = computeWindowRanges({
    scrollTop,
    viewportHeight,
    slotCount: slots.length,
    indexAt
  })
  // near: [4000 - 1200, 4000 + 1600] => [2800, 5600] => [14, 28]
  assert.equal(ranges.nearStart, 14)
  assert.equal(ranges.nearEnd, 28)
  // keep: [4000 - 2400, 4000 + 2800] => [1600, 6800] => [8, 34]
  assert.equal(ranges.keepStart, 8)
  assert.equal(ranges.keepEnd, 34)

  const win = new RowWindow()
  win.setStickyHeads(slots, (row) => row.turnId)

  // Pretend rows 0..39 were previously built.
  for (const slot of slots) {
    slot.built = true
    win.built(slot)
  }
  const work = win.update(slots, ranges)
  assert.equal(work.build.length, 0)
  // Rows 0..7 and 35..39 should be released (outside keep window and not sticky heads of kept turns).
  const released = work.release.map((s) => s.index).sort((a, b) => a - b)
  assert.deepEqual(released, [0, 1, 2, 3, 4, 5, 6, 7, 35, 36, 37, 38, 39])
  // Sticky head of turn-4 (row 8) stays kept; rows 8..34 kept.
  assert.equal(work.keep.length, 27)
})

test('transcriptWindow pins sticky head even when only its body row enters range', () => {
  const slots = makeSlots(10, 200)
  const win = new RowWindow()
  win.setStickyHeads(slots, (row) => row.turnId)

  // Only row 3 (body of turn-1 whose sticky head is row 2) is in range.
  const work = win.update(slots, { nearStart: 3, nearEnd: 3, keepStart: 3, keepEnd: 3 })
  const builtIndices = work.build.map((s) => s.index).sort((a, b) => a - b)
  assert.deepEqual(builtIndices, [2, 3])
})

test('IdleBuilds builds urgent viewport slots immediately and drains offscreen slots in 4ms slices', () => {
  const slots = makeSlots(10, 200)
  const builtOrder = []
  let commits = 0
  let fakeNow = 0
  const scheduled = []

  const host = {
    connected: () => true,
    owns: (slot) => slots[slot.index] === slot,
    build: (slot) => {
      slot.built = true
      builtOrder.push(slot.index)
    },
    commit: () => {
      commits += 1
    },
    indexAt: (offset) => Math.max(0, Math.min(slots.length - 1, Math.floor(offset / 200))),
    scroller: () => ({ scrollTop: 400, clientHeight: 200 }),
    shift: () => 0,
    passPending: () => false,
    shellsIn: (first, last) => slots.slice(first, last + 1).filter((s) => !s.built),
    idle: (run, _timeout, fallback) => {
      scheduled.push(() => run(fallback))
      return () => {}
    },
    now: () => fakeNow
  }

  const idle = new IdleBuilds(host)
  idle.take(slots)

  // Urgent: all sticky slots (0,2,4,6,8) + shellsIn([1, 4]) => 0,1,2,3,4,6,8
  assert.ok(slots[0].built && slots[2].built && slots[4].built && slots[6].built && slots[8].built)
  assert.ok(slots[1].built && slots[3].built)
  assert.equal(slots[5].built, false)
  assert.equal(slots[7].built, false)
  assert.equal(slots[9].built, false)
  assert.equal(commits, 1)

  // First idle slice advances clock past IDLE_SLICE_MS so only one offscreen row builds per slice.
  const firstRun = scheduled.shift()
  assert.ok(firstRun)
  const before = builtOrder.length
  const origBuild = host.build
  host.build = (slot) => {
    origBuild(slot)
    fakeNow += IDLE_SLICE_MS + 1
  }
  firstRun()
  assert.equal(builtOrder.length, before + 1)
  // Closest unbuilt slot to center (offset 500 -> index 2) is index 5.
  assert.equal(builtOrder[builtOrder.length - 1], 5)
  assert.equal(idle.pendingCount, 2)

  while (scheduled.length > 0) {
    const next = scheduled.shift()
    next()
  }
  assert.equal(idle.pendingCount, 0)
  assert.ok(slots.every((s) => s.built))
})

test('transcriptAnchor snaps to top, bottom, and nearest kept row', () => {
  const slots = makeSlots(6, 100)
  const topOf = (slot) => slot.top - 150

  // Anchor at row 2 with positive offset 50 walks up to row 1 (offset -50)
  const topAnchor = anchorAtTop(slots, { slot: slots[2], offset: 50 }, topOf)
  assert.equal(topAnchor.slot.index, 1)
  assert.equal(topAnchor.offset, -50)

  // Bottom anchor with viewport 200 picks the last slot whose top < viewport (row 3 at top 150)
  const bottomAnchor = anchorAtBottom(slots, { slot: slots[0], offset: -150 }, topOf, 200)
  assert.equal(bottomAnchor.slot.index, 3)
  assert.equal(bottomAnchor.offset, 150)

  // anchorAtEdge dispatches correctly
  assert.equal(anchorAtEdge(slots, { slot: slots[2], offset: 50 }, topOf, null).slot.index, 1)
  assert.equal(anchorAtEdge(slots, { slot: slots[0], offset: -150 }, topOf, 200).slot.index, 3)

  // nearestKeptAnchor prefers closest kept row below, then falls back above
  const keptBelow = new Set(['row-4'])
  const below = nearestKeptAnchor(slots, keptBelow, { slot: slots[2], offset: 20 })
  assert.equal(below.slot.index, 4)
  assert.equal(below.offset, 220)

  const keptAbove = new Set(['row-1'])
  const above = nearestKeptAnchor(slots, keptAbove, { slot: slots[3], offset: 80 })
  assert.equal(above.slot.index, 1)
  assert.equal(above.offset, -120)

  assert.equal(nearestKeptAnchor(slots, new Set(['missing']), { slot: slots[2], offset: 0 }), null)
})

test('rowHeightMemory caches by scope+width+key, checks estimate, and caps LRU at 4000', () => {
  clearRememberedRowHeights()
  rememberRowHeight('sess-a', 'turn-1', 720, 160, 244.6)
  assert.equal(readRememberedRowHeight('sess-a', 'turn-1', 720, 160), 245)
  assert.equal(readRememberedRowHeight('sess-a', 'turn-1', 720, 180), null)
  assert.equal(readRememberedRowHeight('sess-a', 'turn-1', 800, 160), null)
  assert.equal(readRememberedRowHeight('sess-b', 'turn-1', 720, 160), null)

  for (let i = 0; i < 4050; i += 1) {
    rememberRowHeight('bulk', `r-${i}`, 600, 100, 100 + (i % 50))
  }
  assert.equal(rememberedRowHeightCount(), 4000)
  assert.equal(readRememberedRowHeight('bulk', 'r-0', 600, 100), null)
  assert.equal(readRememberedRowHeight('bulk', 'r-4049', 600, 100), 149)

  clearRememberedRowHeights('bulk')
  assert.equal(rememberedRowHeightCount(), 0)
})
