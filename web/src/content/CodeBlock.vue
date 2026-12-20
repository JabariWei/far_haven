<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  highlightCode,
  isPlainLanguage,
  looksLikeDiff,
  parseDiff,
  type CodeToken,
  type DiffResult
} from './highlight'

const props = withDefaults(
  defineProps<{
    code: string
    language?: string
    streaming?: boolean
  }>(),
  { language: '', streaming: false }
)

const COPY_RESET_MS = 1800

const collapsed = ref(false)
const copyState = ref<'idle' | 'ok' | 'fail'>('idle')
let copyTimer: number | undefined
let alive = true

const rawLanguage = computed(() => props.language.trim().toLowerCase())

const diffMode = computed(() => {
  const lang = rawLanguage.value
  if (lang === 'diff' || lang === 'patch') return true
  if (!isPlainLanguage(lang)) return false
  return looksLikeDiff(props.code)
})

const diff = computed<DiffResult | null>(() => (diffMode.value ? parseDiff(props.code) : null))

const highlighted = computed<CodeToken[] | null>(() => {
  if (collapsed.value || diffMode.value) return null
  return highlightCode(props.code, rawLanguage.value, props.streaming)
})

const displayLanguage = computed(() => {
  if (diffMode.value) return rawLanguage.value === 'patch' ? 'patch' : 'diff'
  const lang = rawLanguage.value
  return lang ? lang.slice(0, 24) : 'text'
})

const copyAnnouncement = computed(() => {
  if (copyState.value === 'ok') return '原始代码已复制'
  if (copyState.value === 'fail') return '复制失败，请重试'
  return ''
})

function clearCopyTimer() {
  if (copyTimer !== undefined) {
    window.clearTimeout(copyTimer)
    copyTimer = undefined
  }
}

function resetCopyState() {
  clearCopyTimer()
  copyState.value = 'idle'
}

function legacyCopy(text: string): boolean {
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.setAttribute('aria-hidden', 'true')
  area.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0;pointer-events:none'
  document.body.appendChild(area)
  let ok = false
  try {
    area.select()
    ok = document.execCommand('copy')
  } catch {
    ok = false
  } finally {
    area.remove()
  }
  return ok
}

async function copyCode() {
  clearCopyTimer()
  const raw = props.code
  let ok = false
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(raw)
      ok = true
    }
  } catch {
    ok = false
  }
  if (!alive) return
  if (!ok) ok = legacyCopy(raw)
  copyState.value = ok ? 'ok' : 'fail'
  copyTimer = window.setTimeout(resetCopyState, COPY_RESET_MS)
}

watch(() => props.code, resetCopyState)
onBeforeUnmount(() => {
  alive = false
  clearCopyTimer()
})
</script>

<template>
  <section class="code-block" :class="{ 'is-collapsed': collapsed }" :aria-label="`${displayLanguage} 代码块`">
    <header class="code-head">
      <div class="code-meta">
        <span class="code-lang" :title="displayLanguage">{{ displayLanguage }}</span>
        <span
          v-if="diff"
          class="diff-stats"
          :aria-label="`新增 ${diff.additions} 行，删除 ${diff.deletions} 行`"
        >
          <span class="stat-add">+{{ diff.additions }}</span>
          <span class="stat-del">-{{ diff.deletions }}</span>
        </span>
        <span v-if="streaming" class="code-streaming">生成中</span>
      </div>
      <div class="code-actions">
        <button
          type="button"
          class="code-btn"
          :class="{ 'is-ok': copyState === 'ok', 'is-fail': copyState === 'fail' }"
          :aria-label="copyState === 'ok' ? '原始代码已复制' : copyState === 'fail' ? '复制失败，点击重试' : '复制原始代码'"
          @click="copyCode"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="9" y="9" width="11" height="11" rx="2" />
            <path d="M5 15V6a2 2 0 0 1 2-2h9" />
          </svg>
          <span>{{ copyState === 'ok' ? '已复制' : copyState === 'fail' ? '复制失败' : '复制' }}</span>
        </button>
        <button type="button" class="code-btn" :aria-expanded="!collapsed" @click="collapsed = !collapsed">
          <svg class="chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
          </svg>
          <span>{{ collapsed ? '展开' : '折叠' }}</span>
        </button>
      </div>
      <span class="sr-only" role="status" aria-live="polite">{{ copyAnnouncement }}</span>
    </header>

    <div v-if="!collapsed" class="code-body">
      <template v-if="diff">
        <div class="diff-scroll" tabindex="0" role="group" :aria-label="`${displayLanguage} 差异内容`">
          <div class="diff-lines">
            <div v-for="(line, index) in diff.visibleLines" :key="index" class="diff-line" :class="`diff-${line.kind}`"><span class="diff-sign" aria-hidden="true">{{ line.sign }}</span><span class="diff-text">{{ line.text }}</span></div>
          </div>
        </div>
        <p v-if="diff.truncated" class="diff-more">仅显示前 {{ diff.visibleLines.length }} 行，复制仍为完整内容。</p>
      </template>
      <pre v-else-if="highlighted" class="code-pre" tabindex="0"><code><template v-for="(token, index) in highlighted" :key="index"><span v-if="token.cls" :class="token.cls">{{ token.text }}</span><template v-else>{{ token.text }}</template></template></code></pre>
      <pre v-else class="code-pre" tabindex="0"><code>{{ code }}</code></pre>
    </div>
  </section>
</template>

<style scoped>
.code-block {
  --code-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', 'PingFang SC', 'Microsoft YaHei', monospace;
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  margin: 0;
  overflow: hidden;
  border: 1px solid var(--art-card-border);
  border-radius: calc(var(--custom-radius) - 4px);
  background: var(--art-gray-100);
  color: var(--art-gray-900);
  text-align: left;
  white-space: normal;
  overflow-wrap: normal;
  word-break: normal;
}

.code-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--art-card-border);
  background: var(--art-gray-200);
}

.code-block.is-collapsed .code-head {
  border-bottom-color: transparent;
}

.code-meta {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.code-lang {
  max-width: 140px;
  overflow: hidden;
  color: var(--art-gray-700);
  font-family: var(--code-mono);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.diff-stats {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-family: var(--code-mono);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
}

.stat-add,
.diff-line.diff-add .diff-sign {
  color: color-mix(in srgb, var(--art-success) 60%, var(--art-gray-900));
}

.stat-del,
.diff-line.diff-del .diff-sign {
  color: color-mix(in srgb, var(--art-danger) 68%, var(--art-gray-900));
}

.code-streaming {
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: 1.4;
}

.code-actions {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 4px;
  margin-left: auto;
}

.code-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 32px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: calc(var(--custom-radius) / 2);
  background: transparent;
  color: var(--art-gray-700);
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: all 0.2s;
}

.code-btn:hover {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.code-btn:focus-visible,
.code-pre:focus-visible,
.diff-scroll:focus-visible {
  outline: 2px solid var(--theme-color);
  outline-offset: 2px;
}

.code-pre:focus-visible,
.diff-scroll:focus-visible {
  outline-offset: -2px;
}

.code-btn.is-ok {
  color: var(--theme-color);
}

.code-btn.is-fail {
  color: color-mix(in srgb, var(--art-danger) 75%, var(--art-gray-900));
}

.chevron {
  transition: transform 0.2s;
}

.is-collapsed .chevron {
  transform: rotate(-90deg);
}

.code-body {
  min-width: 0;
}

.code-pre {
  box-sizing: border-box;
  margin: 0;
  padding: 12px 16px;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  background: var(--art-gray-100);
  color: var(--art-gray-900);
  font-family: var(--code-mono);
  font-size: 12px;
  line-height: 1.65;
  tab-size: 2;
  white-space: pre;
  -webkit-overflow-scrolling: touch;
}

.code-pre code {
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  white-space: inherit;
}

.diff-scroll {
  max-width: 100%;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  background: var(--art-gray-100);
  -webkit-overflow-scrolling: touch;
}

.diff-lines {
  width: max-content;
  min-width: 100%;
  color: var(--art-gray-900);
  font-family: var(--code-mono);
  font-size: 12px;
  line-height: 1.65;
}

.diff-line {
  display: flex;
  align-items: flex-start;
  width: max-content;
  min-width: 100%;
  padding-right: 16px;
}

.diff-sign {
  flex: 0 0 32px;
  width: 32px;
  color: var(--art-gray-500);
  text-align: center;
  user-select: none;
  -webkit-user-select: none;
}

.diff-line.diff-add .diff-sign,
.diff-line.diff-del .diff-sign {
  font-weight: 600;
}

.diff-text {
  flex: 1 1 auto;
  min-width: 0;
  white-space: pre;
  tab-size: 2;
}

.diff-line.diff-add {
  background: color-mix(in srgb, var(--art-success) 14%, transparent);
}

.diff-line.diff-del {
  background: color-mix(in srgb, var(--art-danger) 13%, transparent);
}

.diff-line.diff-hunk {
  background: color-mix(in srgb, var(--theme-color) 8%, transparent);
  color: var(--art-gray-700);
}

.diff-line.diff-meta .diff-text {
  color: var(--art-gray-600);
}

.diff-more {
  margin: 0;
  padding: 8px 12px;
  border-top: 1px solid var(--art-card-border);
  background: var(--art-gray-200);
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: 1.5;
}

.code-pre .hljs-comment,
.code-pre .hljs-quote {
  color: var(--art-gray-600);
}

.code-pre .hljs-keyword,
.code-pre .hljs-literal,
.code-pre .hljs-name,
.code-pre .hljs-tag,
.code-pre .hljs-selector-tag,
.code-pre .hljs-doctag {
  color: var(--theme-color);
}

.code-pre .hljs-string,
.code-pre .hljs-regexp,
.code-pre .hljs-addition,
.code-pre .hljs-attribute,
.code-pre .hljs-template-tag {
  color: color-mix(in srgb, var(--art-success) 58%, var(--art-gray-900));
}

.code-pre .hljs-number,
.code-pre .hljs-symbol,
.code-pre .hljs-bullet,
.code-pre .hljs-variable,
.code-pre .hljs-template-variable,
.code-pre .hljs-link,
.code-pre .hljs-selector-class,
.code-pre .hljs-selector-id,
.code-pre .hljs-attr,
.code-pre .hljs-property,
.code-pre .hljs-meta {
  color: color-mix(in srgb, var(--art-warning) 62%, var(--art-gray-900));
}

.code-pre .hljs-title,
.code-pre .hljs-section,
.code-pre .hljs-built_in,
.code-pre .hljs-type,
.code-pre .hljs-params {
  color: color-mix(in srgb, var(--art-secondary) 70%, var(--art-gray-900));
}

.code-pre .hljs-deletion {
  color: color-mix(in srgb, var(--art-danger) 70%, var(--art-gray-900));
}

.code-pre .hljs-emphasis {
  font-style: italic;
}

.code-pre .hljs-strong {
  font-weight: 600;
}

@media (max-width: 640px) {
  .code-head {
    padding: 8px;
  }

  .code-pre {
    padding: 12px;
  }

  .diff-line {
    padding-right: 12px;
  }
}
</style>
