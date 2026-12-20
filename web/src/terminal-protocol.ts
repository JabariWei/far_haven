export const TERMINAL_SLOTS = [1, 2, 3, 4] as const
export type TerminalSlot = (typeof TERMINAL_SLOTS)[number]

export const MIN_COLS = 10
export const MAX_COLS = 500
export const MIN_ROWS = 3
export const MAX_ROWS = 200

/** Hard ceiling for one serialized WebSocket frame: every frame must stay strictly below 64 KiB. */
export const MAX_FRAME_BYTES = 64 * 1024

export const DEFAULT_COLS = 80
export const DEFAULT_ROWS = 24

export type TerminalStatus =
  | 'connecting'
  | 'ready'
  | 'reconnecting'
  | 'exited'
  | 'taken'
  | 'error'
  | 'unauthorized'

export interface TerminalStatusPayload {
  state: TerminalStatus
  label: string
}

export type ClientFrame =
  | { type: 'auth'; session: string; cols: number; rows: number }
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'terminate' }

export type ServerFrame =
  | { type: 'ready'; resumed: boolean }
  | { type: 'output'; data: string }
  | { type: 'exit'; code: number }
  | { type: 'taken' }
  | { type: 'error'; message: string; reason?: 'unauthorized' }

export interface TerminalSize {
  cols: number
  rows: number
}

const textEncoder = new TextEncoder()
const EMPTY_INPUT_FRAME_BYTES = textEncoder.encode(JSON.stringify({ type: 'input', data: '' })).length
const SLOT_KEY_PREFIX = 'farhaven.terminal.slot.'
const LEGACY_SLOT_KEY_PREFIX = 'stillbay.terminal.slot.'

export function clampSlot(value: number): TerminalSlot {
  const slot = Number.isFinite(value) ? Math.trunc(value) : 1
  if (slot <= 1) return 1
  if (slot >= 4) return 4
  return slot as TerminalSlot
}

function slotStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage
  } catch {
    return null
  }
}

/** Only the chosen slot number is remembered per instance, scoped to this tab. */
export function readStoredSlot(
  name: string,
  storage: Pick<Storage, 'getItem'> | null = slotStorage()
): TerminalSlot {
  if (!storage) return 1
  try {
    const raw =
      storage.getItem(SLOT_KEY_PREFIX + name) ?? storage.getItem(LEGACY_SLOT_KEY_PREFIX + name)
    return clampSlot(Number(raw))
  } catch {
    return 1
  }
}

export function saveStoredSlot(
  name: string,
  slot: TerminalSlot,
  storage: Pick<Storage, 'setItem'> | null = slotStorage()
): void {
  if (!storage) return
  try {
    storage.setItem(SLOT_KEY_PREFIX + name, String(clampSlot(slot)))
  } catch {
    // Storage may be unavailable in private mode; the default slot still works.
  }
}

export function clampTerminalSize(cols: number, rows: number): TerminalSize {
  const safeCols = Number.isFinite(cols) ? Math.trunc(cols) : DEFAULT_COLS
  const safeRows = Number.isFinite(rows) ? Math.trunc(rows) : DEFAULT_ROWS
  return {
    cols: Math.min(MAX_COLS, Math.max(MIN_COLS, safeCols)),
    rows: Math.min(MAX_ROWS, Math.max(MIN_ROWS, safeRows))
  }
}

/**
 * Same-origin terminal socket URL. The slot travels in the query string; the session
 * is only ever sent in the first `auth` frame, never in the URL.
 */
export function terminalSocketUrl(
  name: string,
  slot: number,
  location: Pick<Location, 'protocol' | 'host'> = window.location
): string {
  const url = new URL(`/api/instances/${encodeURIComponent(name)}/terminal`, `${location.protocol}//${location.host}`)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('slot', String(clampSlot(slot)))
  return url.toString()
}

/**
 * Exponential reconnect backoff with bounded jitter. Attempt 1 starts at 0.5 s,
 * doubles up to 15 s, and the jitter keeps two tabs from retrying in lockstep.
 */
export function reconnectDelayMs(attempt: number, random: () => number = Math.random): number {
  const step = Math.min(20, Math.max(0, (Number.isFinite(attempt) ? Math.trunc(attempt) : 1) - 1))
  const base = Math.min(15_000, 500 * 2 ** step)
  const sample = Math.min(1, Math.max(0, random()))
  return Math.max(200, Math.round(base * (0.8 + sample * 0.4)))
}

/** Byte length of `str` once embedded in a JSON string literal. */
function jsonStringContentBytes(str: string): number {
  let bytes = 0
  for (const ch of str) {
    const cp = ch.codePointAt(0) as number
    if (ch === '"' || ch === '\\' || ch === '\b' || ch === '\f' || ch === '\n' || ch === '\r' || ch === '\t') {
      bytes += 2
    } else if (cp < 0x20) {
      bytes += 6 // \u00XX
    } else if (cp <= 0x7f) {
      bytes += 1
    } else if (cp <= 0x7ff) {
      bytes += 2
    } else if (cp <= 0xffff) {
      // Keep in sync with JSON.stringify, which escapes lone surrogates as \udXXX.
      bytes += cp >= 0xd800 && cp <= 0xdfff ? 6 : 3
    } else {
      bytes += 4
    }
  }
  return bytes
}

let graphemeSegmenter: Intl.Segmenter | null | undefined

function* iterateGraphemes(data: string): Generator<string> {
  if (graphemeSegmenter === undefined) {
    graphemeSegmenter =
      typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
        : null
  }
  if (graphemeSegmenter) {
    for (const part of graphemeSegmenter.segment(data)) yield part.segment
  } else {
    // Code-point iteration never splits a surrogate pair.
    for (const cp of data) yield cp
  }
}

/**
 * Split user input into chunks whose serialized `{type:'input',data}` frame is
 * strictly smaller than `maxFrameBytes`. Chunk boundaries follow grapheme clusters
 * (falling back to code points), so large pastes never split surrogate pairs,
 * combining marks, ZWJ emoji, or CRLF as far as the runtime can detect them.
 */
export function splitInputChunks(data: string, maxFrameBytes: number = MAX_FRAME_BYTES): string[] {
  if (!data) return []
  const requested = Number.isFinite(maxFrameBytes) ? Math.trunc(maxFrameBytes) : MAX_FRAME_BYTES
  const limit = Math.min(MAX_FRAME_BYTES, Math.max(1, requested))
  if (limit <= EMPTY_INPUT_FRAME_BYTES + 7) {
    throw new RangeError('maxFrameBytes is too small for an input frame')
  }

  const wholeBytes = EMPTY_INPUT_FRAME_BYTES + jsonStringContentBytes(data)
  if (wholeBytes < limit) return [data]

  const chunks: string[] = []
  let chunk = ''
  let bytes = EMPTY_INPUT_FRAME_BYTES

  const pushUnit = (unit: string, unitBytes: number) => {
    if (chunk && bytes + unitBytes >= limit) {
      chunks.push(chunk)
      chunk = ''
      bytes = EMPTY_INPUT_FRAME_BYTES
    }
    chunk += unit
    bytes += unitBytes
  }

  for (const grapheme of iterateGraphemes(data)) {
    const graphemeBytes = jsonStringContentBytes(grapheme)
    if (EMPTY_INPUT_FRAME_BYTES + graphemeBytes < limit) {
      pushUnit(grapheme, graphemeBytes)
      continue
    }
    // Pathological single grapheme: split it by code point so the frame limit always holds.
    for (const cp of grapheme) {
      const cpBytes = jsonStringContentBytes(cp)
      if (EMPTY_INPUT_FRAME_BYTES + cpBytes >= limit) {
        throw new RangeError('maxFrameBytes is too small for one Unicode code point')
      }
      pushUnit(cp, cpBytes)
    }
  }
  if (chunk) chunks.push(chunk)
  return chunks
}

/** Serialize input into WebSocket text frames, each strictly below 64 KiB. */
export function encodeInputFrames(data: string, maxFrameBytes: number = MAX_FRAME_BYTES): string[] {
  return splitInputChunks(data, maxFrameBytes).map((chunk) => JSON.stringify({ type: 'input', data: chunk }))
}

/** UTF-8 byte length of a serialized frame; exported for tests and diagnostics. */
export function serializedBytes(value: string): number {
  return textEncoder.encode(value).length
}

/** Strictly validate a text frame from the terminal WebSocket. */
export function parseServerFrame(raw: unknown): ServerFrame | null {
  if (typeof raw !== 'string') return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const frame = value as Record<string, unknown>

  switch (frame.type) {
    case 'ready':
      return { type: 'ready', resumed: frame.resumed === true }
    case 'output':
      return typeof frame.data === 'string' ? { type: 'output', data: frame.data } : null
    case 'exit':
      return typeof frame.code === 'number' && Number.isFinite(frame.code)
        ? { type: 'exit', code: frame.code }
        : null
    case 'taken':
      return { type: 'taken' }
    case 'error': {
      if (typeof frame.message !== 'string') return null
      return frame.reason === 'unauthorized'
        ? { type: 'error', message: frame.message, reason: 'unauthorized' }
        : { type: 'error', message: frame.message }
    }
    default:
      return null
  }
}
