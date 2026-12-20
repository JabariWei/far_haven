<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Compartment, EditorState } from '@codemirror/state'
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, indentUnit } from '@codemirror/language'
import { openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { cmLanguageForPath } from './languages'
import { createFarHavenEditorTheme } from './theme'

defineOptions({ name: 'CodeMirrorSurface' })

const props = withDefaults(
  defineProps<{
    modelValue: string
    path: string
    readOnly?: boolean
    wordWrap?: boolean
    active?: boolean
  }>(),
  { readOnly: false, wordWrap: false, active: true }
)

const emit = defineEmits<{
  'update:modelValue': [value: string]
  cursor: [info: { line: number; column: number; selected: number }]
  save: []
}>()

const hostRef = ref<HTMLElement | null>(null)
const languageCompartment = new Compartment()
const readOnlyCompartment = new Compartment()
const wrapCompartment = new Compartment()

let view: EditorView | null = null
let applyingExternal = false

function readOnlyExt(ro: boolean) {
  return [EditorView.editable.of(!ro), EditorState.readOnly.of(ro)]
}

function wrapExt(wrap: boolean) {
  return wrap ? EditorView.lineWrapping : []
}

function emitCursor(state: EditorState) {
  const sel = state.selection.main
  const line = state.doc.lineAt(sel.head)
  emit('cursor', {
    line: line.number,
    column: sel.head - line.from + 1,
    selected: Math.abs(sel.to - sel.from)
  })
}

function mountEditor() {
  if (!hostRef.value || view) return
  const lang = cmLanguageForPath(props.path)
  const state = EditorState.create({
    doc: props.modelValue,
    extensions: [
      lineNumbers(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      bracketMatching(),
      history(),
      indentUnit.of('  '),
      search({ top: true }),
      languageCompartment.of(lang.extension ?? []),
      readOnlyCompartment.of(readOnlyExt(props.readOnly)),
      wrapCompartment.of(wrapExt(props.wordWrap)),
      createFarHavenEditorTheme(),
      keymap.of([
        {
          key: 'Mod-s',
          run: () => {
            emit('save')
            return true
          }
        },
        ...searchKeymap,
        ...defaultKeymap,
        ...historyKeymap,
        indentWithTab
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !applyingExternal) {
          emit('update:modelValue', update.state.doc.toString())
        }
        if (update.selectionSet || update.docChanged) {
          emitCursor(update.state)
        }
      })
    ]
  })
  view = new EditorView({ state, parent: hostRef.value })
  emitCursor(view.state)
}

watch(
  () => props.modelValue,
  (next) => {
    if (!view) return
    const current = view.state.doc.toString()
    if (next === current) return
    applyingExternal = true
    try {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: next }
      })
    } finally {
      applyingExternal = false
    }
  }
)

watch(
  () => props.path,
  (path) => {
    if (!view) return
    const lang = cmLanguageForPath(path)
    view.dispatch({
      effects: languageCompartment.reconfigure(lang.extension ?? [])
    })
  }
)

watch(
  () => props.readOnly,
  (ro) => {
    if (!view) return
    view.dispatch({
      effects: readOnlyCompartment.reconfigure(readOnlyExt(ro))
    })
  }
)

watch(
  () => props.wordWrap,
  (wrap) => {
    if (!view) return
    view.dispatch({
      effects: wrapCompartment.reconfigure(wrapExt(wrap))
    })
  }
)

onMounted(mountEditor)

onBeforeUnmount(() => {
  view?.destroy()
  view = null
})

defineExpose({
  focus: () => view?.focus(),
  openSearch: () => {
    if (!view) return
    view.focus()
    openSearchPanel(view)
  },
  getScrollTop: () => view?.scrollDOM.scrollTop ?? 0,
  setScrollTop: (top: number) => {
    if (view) view.scrollDOM.scrollTop = top
  }
})
</script>

<template>
  <div ref="hostRef" class="cm-surface-host"></div>
</template>

<style scoped>
.cm-surface-host {
  width: 100%;
  height: 100%;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
}
</style>
