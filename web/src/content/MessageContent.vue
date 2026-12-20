<script lang="ts">
import { defineComponent, h, onUnmounted, ref, watch, type VNode } from 'vue'
import { renderStreamedMarkdown } from './markdown'

const THROTTLE_MS = 50

export default defineComponent({
  name: 'MessageContent',
  props: {
    source: { type: String, required: true },
    streaming: { type: Boolean, default: false }
  },
  setup(props) {
    const view = ref<VNode | null>(null)
    let timer: number | null = null
    let lastRender = 0

    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer)
        timer = null
      }
    }
    const renderNow = () => {
      clearTimer()
      view.value = renderStreamedMarkdown(props.source, props.streaming)
      lastRender = Date.now()
    }
    const schedule = () => {
      if (!props.streaming) {
        renderNow()
        return
      }
      const wait = THROTTLE_MS - (Date.now() - lastRender)
      if (wait <= 0) {
        renderNow()
        return
      }
      if (timer !== null) return
      timer = window.setTimeout(() => {
        timer = null
        view.value = renderStreamedMarkdown(props.source, props.streaming)
        lastRender = Date.now()
      }, wait)
    }

    watch(() => [props.source, props.streaming] as const, schedule, { immediate: true })
    onUnmounted(clearTimer)

    return () => h('div', { class: 'md-body' }, view.value ? [view.value] : [])
  }
})
</script>

<style>
.md-body {
  color: var(--art-gray-900);
  font-size: 14px;
  line-height: 24px;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.md-body .md-content > :first-child { margin-top: 0; }
.md-body .md-content > :last-child { margin-bottom: 0; }
.md-body p { margin: 12px 0; }
.md-body h1, .md-body h2, .md-body h3, .md-body h4, .md-body h5, .md-body h6 { margin: 20px 0 8px; color: var(--art-gray-900); font-weight: 500; }
.md-body h1 { font-size: 20px; line-height: 28px; }
.md-body h2 { font-size: 18px; line-height: 24px; }
.md-body h3 { font-size: 16px; line-height: 24px; }
.md-body h4, .md-body h5, .md-body h6 { font-size: 14px; line-height: 20px; font-weight: 600; }
.md-body strong { font-weight: 600; }
.md-body a.md-link { color: var(--theme-color); text-decoration: underline; text-underline-offset: 2px; }
.md-body .md-link-blocked { color: inherit; text-decoration: none; }
.md-body .md-inline-code { padding: 2px 8px; border-radius: 6px; background: var(--art-gray-200); color: var(--art-gray-900); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.92em; white-space: pre-wrap; }
.md-body blockquote { margin: 12px 0; padding: 4px 0 4px 12px; border-left: 3px solid var(--art-gray-300); color: var(--art-gray-700); }
.md-body blockquote > :first-child { margin-top: 0; }
.md-body blockquote > :last-child { margin-bottom: 0; }
.md-body ul, .md-body ol { margin: 12px 0; padding-left: 24px; }
.md-body ul { list-style: disc; }
.md-body ol { list-style: decimal; }
.md-body li { margin: 4px 0; }
.md-body li > p { margin: 4px 0; }
.md-body li > ul, .md-body li > ol { margin: 4px 0; }
.md-body .md-task-list { list-style: none; padding-left: 4px; }
.md-body .md-task-item { list-style: none; }
.md-body .md-task-checkbox { margin: 0 8px 0 0; vertical-align: -2px; accent-color: var(--theme-color); }
.md-body hr { margin: 20px 0; border: 0; border-top: 1px solid var(--default-border); }
.md-body .md-table-wrap { max-width: 100%; margin: 12px 0; overflow-x: auto; border: 1px solid var(--art-card-border); border-radius: 8px; background: var(--default-box-color); -webkit-overflow-scrolling: touch; }
.md-body .md-table-wrap:focus-visible { outline: 2px solid var(--theme-color); outline-offset: 2px; }
.md-body table { width: max-content; min-width: 100%; border-collapse: collapse; font-size: 14px; line-height: 20px; }
.md-body th, .md-body td { min-width: 96px; max-width: 320px; padding: 8px 12px; border-right: 1px solid var(--art-card-border); border-bottom: 1px solid var(--art-card-border); text-align: left; vertical-align: top; }
.md-body th { background: var(--art-gray-100); color: var(--art-gray-900); font-weight: 500; }
.md-body tr > :last-child { border-right: 0; }
.md-body tbody tr:last-child td { border-bottom: 0; }
.md-body .md-align-left { text-align: left; }
.md-body .md-align-center { text-align: center; }
.md-body .md-align-right { text-align: right; }
.md-body .md-block { max-width: 100%; min-width: 0; margin: 12px 0; }
.md-body .md-image-alt { color: var(--art-gray-700); }
.md-body .md-plain-block { white-space: pre-wrap; }
.md-body .md-fallback-note { margin: 0 0 8px; color: var(--art-gray-600); font-size: 12px; line-height: 20px; }
.md-body .md-fallback-text { color: var(--art-gray-800); white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; }
.md-body .md-block-list > .md-block-wrap + .md-block-wrap { margin-top: 12px; }
.md-body .md-streaming-tail {
  margin-top: 12px;
  color: var(--art-gray-800);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.md-body .md-streaming-tail.is-code {
  padding: 12px;
  border: 1px solid var(--art-card-border);
  border-radius: 8px;
  background: var(--art-gray-100);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 0.92em;
  line-height: 20px;
}
.md-body .md-streaming-tail::after {
  display: inline-block;
  width: 6px;
  height: 14px;
  margin-left: 2px;
  vertical-align: -2px;
  border-radius: 4px;
  background: var(--theme-color);
  content: '';
  animation: md-caret-blink 1s ease-in-out infinite;
}
@keyframes md-caret-blink {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.25; }
}
@media (prefers-reduced-motion: reduce) {
  .md-body .md-streaming-tail::after { animation: none; }
}
</style>
