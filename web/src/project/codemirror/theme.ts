/**
 * CodeMirror 6 theme bound exclusively to FarHaven's Art Design Pro CSS tokens
 * so light and dark themes switch automatically via `html.dark`.
 */
import { EditorView } from '@codemirror/view'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags } from '@lezer/highlight'

export function createFarHavenEditorTheme() {
  const editorTheme = EditorView.theme({
    '&': {
      height: '100%',
      backgroundColor: 'var(--default-box-color)',
      color: 'var(--art-gray-900)',
      fontSize: '13px',
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace"
    },
    '.cm-scroller': {
      overflow: 'auto',
      lineHeight: '20px',
      fontFamily: 'inherit'
    },
    '.cm-content': {
      padding: '8px 0',
      caretColor: 'var(--theme-color)'
    },
    '.cm-line': {
      padding: '0 12px'
    },
    '.cm-gutters': {
      backgroundColor: 'var(--art-gray-100)',
      color: 'var(--art-gray-500)',
      borderRight: '1px solid var(--art-card-border)',
      minWidth: '40px'
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'var(--art-hover-color)',
      color: 'var(--art-gray-900)'
    },
    '.cm-activeLine': {
      backgroundColor: 'color-mix(in srgb, var(--theme-color) 6%, transparent)'
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: 'var(--theme-color)',
      borderLeftWidth: '2px'
    },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: 'color-mix(in srgb, var(--theme-color) 22%, transparent)'
    },
    '.cm-matchingBracket': {
      backgroundColor: 'color-mix(in srgb, var(--theme-color) 18%, transparent)',
      outline: '1px solid color-mix(in srgb, var(--theme-color) 40%, transparent)'
    },
    '.cm-panels': {
      backgroundColor: 'var(--art-gray-100)',
      color: 'var(--art-gray-900)'
    },
    '.cm-panels.cm-panels-top': {
      borderBottom: '1px solid var(--art-card-border)'
    },
    '.cm-search': {
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '6px',
      padding: '8px 12px',
      fontSize: '12px'
    },
    '.cm-search input.cm-textfield': {
      height: '28px',
      padding: '0 8px',
      border: '1px solid var(--default-border)',
      borderRadius: '6px',
      backgroundColor: 'var(--default-box-color)',
      color: 'var(--art-gray-900)',
      outline: 'none'
    },
    '.cm-search input.cm-textfield:focus': {
      borderColor: 'var(--theme-color)'
    },
    '.cm-search button.cm-button': {
      height: '28px',
      padding: '0 8px',
      border: '1px solid var(--default-border)',
      borderRadius: '6px',
      backgroundImage: 'none',
      backgroundColor: 'var(--default-box-color)',
      color: 'var(--art-gray-800)',
      cursor: 'pointer'
    },
    '.cm-search button.cm-button:hover': {
      backgroundColor: 'var(--art-hover-color)'
    },
    '.cm-search button[name="close"]': {
      backgroundColor: 'transparent',
      border: 'none',
      color: 'var(--art-gray-600)',
      cursor: 'pointer',
      fontSize: '16px',
      padding: '0 4px'
    },
    '.cm-searchMatch': {
      backgroundColor: 'color-mix(in srgb, var(--art-warning) 28%, transparent)'
    },
    '.cm-searchMatch-selected': {
      backgroundColor: 'color-mix(in srgb, var(--art-warning) 55%, transparent)'
    }
  })

  const highlightStyle = HighlightStyle.define([
    { tag: [tags.keyword, tags.operatorKeyword, tags.controlKeyword, tags.moduleKeyword], color: 'var(--theme-color)' },
    { tag: [tags.string, tags.special(tags.string), tags.character], color: 'var(--art-success)' },
    { tag: [tags.number, tags.bool, tags.atom, tags.null], color: 'var(--art-warning)' },
    { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: 'var(--art-gray-500)', fontStyle: 'italic' },
    { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--art-secondary)' },
    { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName], color: 'var(--art-primary)' },
    { tag: [tags.propertyName, tags.attributeName], color: 'var(--art-gray-800)' },
    { tag: [tags.invalid], color: 'var(--art-danger)', textDecoration: 'underline' },
    { tag: [tags.heading], color: 'var(--art-gray-900)', fontWeight: '600' },
    { tag: [tags.link, tags.url], color: 'var(--theme-color)', textDecoration: 'underline' },
    { tag: [tags.emphasis], fontStyle: 'italic' },
    { tag: [tags.strong], fontWeight: '600' },
    { tag: [tags.deleted], color: 'var(--art-danger)' },
    { tag: [tags.inserted], color: 'var(--art-success)' }
  ])

  return [editorTheme, syntaxHighlighting(highlightStyle)]
}
