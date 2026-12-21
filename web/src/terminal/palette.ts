import type { ITheme } from '@xterm/xterm'

/**
 * Canvas-based terminal colors cannot resolve CSS custom properties, so the two
 * palettes live here as concrete values aligned with DESIGN.md tokens:
 * background = --default-box-color, foreground = --art-gray-900, cursor = --theme-color.
 * Update both files together if the design tokens change.
 */
const lightTheme: ITheme = {
  background: '#ffffff',
  foreground: '#323251',
  cursor: '#5d87ff',
  cursorAccent: '#ffffff',
  selectionBackground: '#5d87ff33',
  selectionInactiveBackground: '#5d87ff1f',
  scrollbarSliderBackground: '#7987a133',
  scrollbarSliderHoverBackground: '#7987a155',
  scrollbarSliderActiveBackground: '#7987a173',
  black: '#323251',
  red: '#c0244b',
  green: '#0b7a55',
  yellow: '#8a5a00',
  blue: '#295fd6',
  magenta: '#7a45c2',
  cyan: '#0e7490',
  white: '#65708a',
  brightBlack: '#5b647c',
  brightRed: '#d93a5e',
  brightGreen: '#0f9d6e',
  brightYellow: '#a86f00',
  brightBlue: '#4578e6',
  brightMagenta: '#9860dd',
  brightCyan: '#139bb8',
  brightWhite: '#4d5875'
}

const darkTheme: ITheme = {
  background: '#161618',
  foreground: '#e3e3e8',
  cursor: '#8dabff',
  cursorAccent: '#161618',
  selectionBackground: '#5d87ff55',
  selectionInactiveBackground: '#5d87ff2e',
  scrollbarSliderBackground: '#e3e3e833',
  scrollbarSliderHoverBackground: '#e3e3e855',
  scrollbarSliderActiveBackground: '#e3e3e873',
  black: '#484f58',
  red: '#ff7b72',
  green: '#3fb950',
  yellow: '#d29922',
  blue: '#58a6ff',
  magenta: '#bc8cff',
  cyan: '#39c5cf',
  white: '#b1bac4',
  brightBlack: '#6e7681',
  brightRed: '#ffa198',
  brightGreen: '#56d364',
  brightYellow: '#e3b341',
  brightBlue: '#79c0ff',
  brightMagenta: '#d2a8ff',
  brightCyan: '#56d4dd',
  brightWhite: '#f0f6fc'
}

export const TERMINAL_FONT_FAMILY =
  '"FiraCode Nerd Font Mono", "FiraCode Nerd Font", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "PingFang SC", "Microsoft YaHei", monospace'

export function terminalTheme(dark: boolean): ITheme {
  return dark ? darkTheme : lightTheme
}

export function documentIsDark(): boolean {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
}

/** Follow the app's `html.dark` switch without owning the theme state. */
export function observeDocumentTheme(onChange: (dark: boolean) => void): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return () => {}
  let current = documentIsDark()
  const observer = new MutationObserver(() => {
    const next = documentIsDark()
    if (next === current) return
    current = next
    onChange(next)
  })
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  return () => observer.disconnect()
}
