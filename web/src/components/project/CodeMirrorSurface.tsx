import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { Compartment, EditorState } from '@codemirror/state'
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { highlightSelectionMatches, openSearchPanel, searchKeymap } from '@codemirror/search'
import { tags } from '@lezer/highlight'
import { cmLanguageForPath } from '@/project/codemirror/languages'
import { createFarHavenEditorTheme } from '@/project/codemirror/theme'

export interface CodeMirrorCursor {
  line: number
  column: number
  selected: number
}

export interface CodeMirrorSurfaceHandle {
  openSearch: () => void
  focus: () => void
}

interface CodeMirrorSurfaceProps {
  value: string
  path: string
  wordWrap?: boolean
  active?: boolean
  onChange: (value: string) => void
  onCursor?: (cursor: CodeMirrorCursor) => void
  onSave?: () => void
}

function createOpenChamberSyntaxTheme() {
  const layoutTheme = EditorView.theme({
    '&': {
      height: '100%',
      backgroundColor: 'var(--syntax-background)',
      color: 'var(--surface-foreground)',
      fontSize: 'var(--text-code, 12.5px)',
      fontFamily: 'var(--font-mono)'
    },
    '.cm-scroller': {
      overflow: 'auto',
      lineHeight: '1.6',
      fontFamily: 'inherit'
    },
    '.cm-content': {
      padding: '8px 0',
      caretColor: 'var(--interactive-cursor, var(--primary-base))'
    },
    '.cm-gutters': {
      backgroundColor: 'var(--syntax-background)',
      color: 'var(--surface-muted-foreground)',
      borderRight: '1px solid var(--oc-edge-muted)',
      minWidth: '42px'
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'var(--interactive-hover)',
      color: 'var(--surface-foreground)'
    },
    '.cm-activeLine': {
      backgroundColor: 'color-mix(in srgb, var(--surface-foreground) 4%, transparent)'
    },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: 'var(--interactive-selection)'
    },
    '.cm-panels': {
      backgroundColor: 'var(--surface-elevated)',
      color: 'var(--surface-foreground)'
    }
  })

  const highlightStyle = HighlightStyle.define([
    { tag: [tags.keyword, tags.operatorKeyword, tags.controlKeyword, tags.moduleKeyword], color: 'var(--syntax-keyword)' },
    { tag: [tags.string, tags.special(tags.string), tags.character], color: 'var(--syntax-string)' },
    { tag: [tags.number, tags.bool, tags.atom, tags.null], color: 'var(--syntax-number)' },
    { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: 'var(--syntax-comment)', fontStyle: 'italic' },
    { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--syntax-function)' },
    { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName], color: 'var(--syntax-type)' },
    { tag: [tags.variableName, tags.definition(tags.variableName)], color: 'var(--syntax-variable)' },
    { tag: [tags.operator, tags.punctuation], color: 'var(--syntax-operator)' },
    { tag: [tags.deleted], color: 'var(--syntax-diff-removed)' },
    { tag: [tags.inserted], color: 'var(--syntax-diff-added)' },
    { tag: [tags.invalid], color: 'var(--status-error)', textDecoration: 'underline' }
  ])

  return [layoutTheme, syntaxHighlighting(highlightStyle)]
}

export const CodeMirrorSurface = forwardRef<CodeMirrorSurfaceHandle, CodeMirrorSurfaceProps>(
  function CodeMirrorSurface({ value, path, wordWrap = false, active = true, onChange, onCursor, onSave }, ref) {
    const containerRef = useRef<HTMLDivElement | null>(null)
    const viewRef = useRef<EditorView | null>(null)
    const langCompartmentRef = useRef(new Compartment())
    const wrapCompartmentRef = useRef(new Compartment())
    const onChangeRef = useRef(onChange)
    const onCursorRef = useRef(onCursor)
    const onSaveRef = useRef(onSave)
    const applyingExternalRef = useRef(false)

    onChangeRef.current = onChange
    onCursorRef.current = onCursor
    onSaveRef.current = onSave

    useImperativeHandle(ref, () => ({
      openSearch: () => {
        if (viewRef.current) openSearchPanel(viewRef.current)
      },
      focus: () => {
        viewRef.current?.focus()
      }
    }))

    useEffect(() => {
      const host = containerRef.current
      if (!host) return

      const langInfo = cmLanguageForPath(path)

      const state = EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          drawSelection(),
          history(),
          bracketMatching(),
          highlightSelectionMatches(),
          createFarHavenEditorTheme(),
          createOpenChamberSyntaxTheme(),
          langCompartmentRef.current.of(langInfo.extension ?? []),
          wrapCompartmentRef.current.of(wordWrap ? EditorView.lineWrapping : []),
          keymap.of([
            {
              key: 'Mod-s',
              run: () => {
                onSaveRef.current?.()
                return true
              }
            },
            indentWithTab,
            ...defaultKeymap,
            ...historyKeymap,
            ...searchKeymap
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !applyingExternalRef.current) {
              onChangeRef.current(update.state.doc.toString())
            }
            if (update.selectionSet || update.docChanged) {
              const sel = update.state.selection.main
              const line = update.state.doc.lineAt(sel.head)
              onCursorRef.current?.({
                line: line.number,
                column: sel.head - line.from + 1,
                selected: Math.abs(sel.to - sel.from)
              })
            }
          })
        ]
      })

      const view = new EditorView({ state, parent: host })
      viewRef.current = view

      return () => {
        view.destroy()
        viewRef.current = null
      }
    }, [])

    // Sync document when switching tabs or external reload
    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      const current = view.state.doc.toString()
      if (current === value) return
      applyingExternalRef.current = true
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value }
      })
      applyingExternalRef.current = false
    }, [value])

    // Sync syntax language on path change
    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      const langInfo = cmLanguageForPath(path)
      view.dispatch({
        effects: langCompartmentRef.current.reconfigure(langInfo.extension ?? [])
      })
    }, [path])

    // Sync word wrapping
    useEffect(() => {
      const view = viewRef.current
      if (!view) return
      view.dispatch({
        effects: wrapCompartmentRef.current.reconfigure(wordWrap ? EditorView.lineWrapping : [])
      })
    }, [wordWrap])

    useEffect(() => {
      if (active) {
        viewRef.current?.requestMeasure()
      }
    }, [active])

    return <div ref={containerRef} className="w-full h-full min-h-0 min-w-0 overflow-hidden" />
  }
)
