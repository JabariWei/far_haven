import type { Extension } from '@codemirror/state'
import { javascript } from '@codemirror/lang-javascript'
import { python } from '@codemirror/lang-python'
import { rust } from '@codemirror/lang-rust'
import { json } from '@codemirror/lang-json'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { markdown } from '@codemirror/lang-markdown'
import { sql } from '@codemirror/lang-sql'
import { xml } from '@codemirror/lang-xml'
import { yaml } from '@codemirror/lang-yaml'

export interface CmLanguageInfo {
  extension: Extension | null
  label: string
}

export function cmLanguageForPath(path: string): CmLanguageInfo {
  const base = path.replaceAll('\\', '/').split('/').pop() ?? ''
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return { extension: null, label: '纯文本' }
  const ext = base.slice(dot + 1).toLowerCase()

  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return { extension: javascript({ typescript: true }), label: 'TypeScript' }
    case 'tsx':
      return { extension: javascript({ typescript: true, jsx: true }), label: 'TSX' }
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'node':
      return { extension: javascript(), label: 'JavaScript' }
    case 'jsx':
      return { extension: javascript({ jsx: true }), label: 'JSX' }
    case 'vue':
      return { extension: html(), label: 'Vue' }
    case 'html':
    case 'htm':
    case 'xhtml':
      return { extension: html(), label: 'HTML' }
    case 'xml':
      return { extension: xml(), label: 'XML' }
    case 'svg':
      return { extension: xml(), label: 'SVG' }
    case 'css':
    case 'scss':
    case 'sass':
    case 'less':
      return { extension: css(), label: 'CSS' }
    case 'json':
    case 'jsonc':
      return { extension: json(), label: 'JSON' }
    case 'py':
      return { extension: python(), label: 'Python' }
    case 'rs':
      return { extension: rust(), label: 'Rust' }
    case 'md':
    case 'markdown':
      return { extension: markdown(), label: 'Markdown' }
    case 'sql':
      return { extension: sql(), label: 'SQL' }
    case 'yaml':
    case 'yml':
      return { extension: yaml(), label: 'YAML' }
    default:
      return { extension: null, label: '纯文本' }
  }
}
