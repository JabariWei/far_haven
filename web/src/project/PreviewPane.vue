<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { project } from './api'
import MessageContent from '../content/MessageContent.vue'
import { errorMessage, normalizeWorkspacePath } from './paths'
import {
  MAX_PREVIEW_TEXT,
  PREVIEW_HTTP_PORTS,
  buildPreviewDocument,
  canReturnToSource,
  isAllowedPreviewImage,
  normalizePreviewHttpPath,
  parsePreviewPort,
  previewFileKind,
  type PreviewHttpPort,
  type PreviewKind
} from './preview'

defineOptions({ name: 'PreviewPane' })

interface OpenFile {
  path: string
  seq: number
}
interface PreviewResponse {
  ok: true
  kind: PreviewKind
  content: string
}
type PreviewTarget =
  | { source: 'file'; path: string; label: string; kind: PreviewKind }
  | { source: 'http'; port: PreviewHttpPort; path: string; label: string }

const WIDE_BREAKPOINT = 680
const DEFAULT_HTTP_PORT: PreviewHttpPort = 5173
const KIND_LABELS: Record<PreviewKind, string> = {
  html: 'HTML',
  markdown: 'Markdown',
  text: '文本',
  image: '图片'
}

const props = withDefaults(
  defineProps<{
    name: string
    active: boolean
    openFile?: OpenFile | null
  }>(),
  { openFile: null }
)
const emit = defineEmits<{ (e: 'open', path: string): void }>()

const rootEl = ref<HTMLElement | null>(null)
const wide = ref(true)
const darkMode = ref(false)

const sourceTab = ref<'file' | 'http'>('file')
const fileInput = ref('')
const httpPort = ref<PreviewHttpPort>(DEFAULT_HTTP_PORT)
const httpPath = ref('/')
const formError = ref('')

const current = ref<PreviewTarget | null>(null)
const result = ref<{ kind: PreviewKind; content: string } | null>(null)
const loading = ref(false)
const error = ref('')
const mobileView = ref<'setup' | 'preview'>('setup')

let appliedOpenSeq = 0
let mountedFlag = false
let disposed = false
let reqSeq = 0
let resizeObserver: ResizeObserver | null = null
let themeObserver: MutationObserver | null = null

const currentLabel = computed(() => current.value?.label ?? '预览')
// Image/binary previews never offer "back to source": opening a png/jpeg/webp
// in a text editor is useless, so the button is hidden for kind === 'image'.
const canBackToSource = computed(() => {
  const target = current.value
  if (!target || target.source !== 'file') return false
  return canReturnToSource('file', result.value?.kind ?? target.kind)
})
const kindLabel = computed(() => (result.value ? KIND_LABELS[result.value.kind] : ''))

const frameSrcdoc = computed(() => {
  const res = result.value
  if (!res || res.kind !== 'html') return ''
  return buildPreviewDocument(res.content, darkMode.value ? 'dark' : 'light')
})

const imageSrc = computed(() => {
  const res = result.value
  if (!res || res.kind !== 'image') return ''
  return isAllowedPreviewImage(res.content) ? res.content : ''
})

function syncTheme() {
  if (typeof document === 'undefined') return
  darkMode.value = document.documentElement.classList.contains('dark')
}

function syncWidth(width: number) {
  if (!Number.isFinite(width) || width <= 0) return
  wide.value = width >= WIDE_BREAKPOINT
}

function rejectClient(message: string) {
  reqSeq += 1
  loading.value = false
  result.value = null
  current.value = null
  error.value = message
  mobileView.value = 'preview'
}

function resetForInstance() {
  reqSeq += 1
  appliedOpenSeq = 0
  loading.value = false
  error.value = ''
  formError.value = ''
  result.value = null
  current.value = null
  sourceTab.value = 'file'
  fileInput.value = ''
  httpPort.value = DEFAULT_HTTP_PORT
  httpPath.value = '/'
  mobileView.value = 'setup'
}

async function runRequest(target: PreviewTarget) {
  const token = ++reqSeq
  const name = props.name
  current.value = target
  loading.value = true
  error.value = ''
  result.value = null
  mobileView.value = 'preview'
  try {
    let res: PreviewResponse
    if (target.source === 'file') {
      res = await project<PreviewResponse>(name, { op: 'preview_file', path: target.path })
    } else {
      res = await project<PreviewResponse>(name, { op: 'preview_http', port: target.port, path: target.path })
    }
    if (disposed || token !== reqSeq || name !== props.name) return
    if (!res || res.ok !== true) throw new Error('返回数据格式无效')
    const kind = res.kind
    if (kind !== 'html' && kind !== 'markdown' && kind !== 'text' && kind !== 'image') {
      throw new Error('预览响应格式无效')
    }
    if (typeof res.content !== 'string') throw new Error('预览响应格式无效')
    if (kind !== 'image' && res.content.length > MAX_PREVIEW_TEXT) {
      throw new Error('内容过大，无法在预览中显示')
    }
    result.value = { kind, content: res.content }
  } catch (err) {
    if (disposed || token !== reqSeq || name !== props.name) return
    result.value = null
    error.value = errorMessage(err, '加载预览失败')
  } finally {
    if (!disposed && token === reqSeq && name === props.name) loading.value = false
  }
}

function loadFile(raw: string) {
  formError.value = ''
  sourceTab.value = 'file'
  // Paths handed over from FilesPane are used verbatim (no trimming): a name
  // such as " notes.md " must target that exact file, never "notes.md".
  const path = normalizeWorkspacePath(raw)
  if (!path.ok) {
    fileInput.value = typeof raw === 'string' ? raw : ''
    rejectClient(path.error)
    return
  }
  fileInput.value = path.rel
  const kind = previewFileKind(path.rel)
  if (!kind) {
    rejectClient(`不支持预览该文件类型（仅支持 html、md、txt、json、png、jpeg、webp）：${path.rel}`)
    return
  }
  void runRequest({ source: 'file', path: path.rel, label: path.rel, kind })
}

function submitFile() {
  loadFile(fileInput.value)
}

/** Only ever called from an explicit form submit / button click. */
function submitHttp() {
  formError.value = ''
  const port = parsePreviewPort(httpPort.value)
  if (port === null) {
    formError.value = `仅允许 127.0.0.1 上的白名单端口：${PREVIEW_HTTP_PORTS.join('、')}`
    return
  }
  const path = normalizePreviewHttpPath(httpPath.value)
  if (!path.ok) {
    formError.value = path.error
    return
  }
  httpPort.value = port
  httpPath.value = path.path
  void runRequest({
    source: 'http',
    port,
    path: path.path,
    label: `http://127.0.0.1:${port}${path.path}`
  })
}

function refreshPreview() {
  if (loading.value || !current.value) return
  void runRequest(current.value)
}

function backToSource() {
  const target = current.value
  if (!target || target.source !== 'file') return
  if (!canReturnToSource('file', result.value?.kind ?? target.kind)) return
  emit('open', target.path)
}

function applyOpenFile(value: OpenFile) {
  const raw = typeof value.path === 'string' ? value.path : ''
  loadFile(raw)
}

watch(sourceTab, () => {
  formError.value = ''
})

watch(
  () => props.openFile,
  (value) => {
    if (!value || value.seq === appliedOpenSeq) return
    if (!props.active) return
    appliedOpenSeq = value.seq
    applyOpenFile(value)
  },
  { immediate: true }
)

watch(
  () => props.active,
  (on) => {
    if (!on || !mountedFlag) return
    const value = props.openFile
    if (value && value.seq !== appliedOpenSeq) {
      appliedOpenSeq = value.seq
      applyOpenFile(value)
    }
  }
)

watch(
  () => props.name,
  () => {
    resetForInstance()
    if (props.active) {
      const value = props.openFile
      if (value) {
        appliedOpenSeq = value.seq
        applyOpenFile(value)
      }
    }
  }
)

onMounted(() => {
  mountedFlag = true
  syncTheme()
  if (typeof MutationObserver !== 'undefined') {
    themeObserver = new MutationObserver(syncTheme)
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  }
  const width = rootEl.value?.clientWidth ?? 0
  syncWidth(width > 0 ? width : window.innerWidth)
  if (typeof ResizeObserver !== 'undefined' && rootEl.value) {
    resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) syncWidth(entry.contentRect.width)
    })
    resizeObserver.observe(rootEl.value)
  }
})

onBeforeUnmount(() => {
  disposed = true
  mountedFlag = false
  reqSeq += 1
  resizeObserver?.disconnect()
  resizeObserver = null
  themeObserver?.disconnect()
  themeObserver = null
})
</script>

<template>
  <div ref="rootEl" class="preview-pane" :class="{ 'is-wide': wide }">
    <aside v-show="wide || mobileView === 'setup'" class="setup-side" aria-label="预览来源">
      <div class="setup-scroll">
        <div class="source-tabs" role="tablist" aria-label="预览来源类型">
          <button
            id="preview-tab-file"
            type="button"
            role="tab"
            class="source-tab"
            :class="{ 'is-active': sourceTab === 'file' }"
            :aria-selected="sourceTab === 'file'"
            aria-controls="preview-form-file"
            @click="sourceTab = 'file'"
          >工作区文件</button>
          <button
            id="preview-tab-http"
            type="button"
            role="tab"
            class="source-tab"
            :class="{ 'is-active': sourceTab === 'http' }"
            :aria-selected="sourceTab === 'http'"
            aria-controls="preview-form-http"
            @click="sourceTab = 'http'"
          >本地服务</button>
        </div>

        <form
          v-if="sourceTab === 'file'"
          id="preview-form-file"
          class="source-form"
          role="tabpanel"
          aria-labelledby="preview-tab-file"
          @submit.prevent="submitFile"
        >
          <label class="field-label" for="preview-file-path">文件路径（相对 /workspace/code）</label>
          <ElInput
            id="preview-file-path"
            v-model="fileInput"
            placeholder="例如 index.html、README.md"
            clearable
            autocomplete="off"
            spellcheck="false"
            aria-label="预览文件路径"
          />
          <p class="field-hint">支持 html、md、txt、json、png、jpeg、webp；仅生成静态快照，脚本不运行。HTML 嵌套超过 128 层或标签/文本片段超过 60000 个时会停止解析。</p>
          <div class="form-actions">
            <ElButton type="primary" native-type="submit" :disabled="!fileInput.trim()">预览文件</ElButton>
          </div>
        </form>

        <form
          v-else
          id="preview-form-http"
          class="source-form"
          role="tabpanel"
          aria-labelledby="preview-tab-http"
          @submit.prevent="submitHttp"
        >
          <label class="field-label" for="preview-http-port">服务端口（仅实例 127.0.0.1）</label>
          <select id="preview-http-port" v-model="httpPort" class="field-select" aria-label="本地服务端口">
            <option v-for="port in PREVIEW_HTTP_PORTS" :key="port" :value="port">{{ port }}</option>
          </select>
          <label class="field-label field-gap" for="preview-http-path">服务路径</label>
          <ElInput
            id="preview-http-path"
            v-model="httpPath"
            placeholder="/"
            autocomplete="off"
            spellcheck="false"
            aria-label="本地服务路径"
          />
          <p class="field-hint">仅允许白名单端口，由实例代理访问 127.0.0.1；点击“加载本地服务”后才会发出请求。</p>
          <div class="form-actions">
            <ElButton type="primary" native-type="submit">加载本地服务</ElButton>
          </div>
        </form>

        <div v-if="formError" class="w-full">
          <ElAlert type="error" :title="formError" :closable="false" show-icon />
        </div>

        <div class="current-box">
          <div class="field-label">当前预览</div>
          <p v-if="current" class="current-target" :title="current.label">{{ current.label }}</p>
          <p v-else class="current-empty">尚未选择预览内容</p>
          <div v-if="current || error" class="current-actions">
            <button
              v-if="!wide && (loading || result || error)"
              type="button"
              class="pane-btn"
              @click="mobileView = 'preview'"
            >查看预览</button>
            <button v-if="current" type="button" class="pane-btn" :disabled="loading" @click="refreshPreview">刷新</button>
            <button v-if="canBackToSource" type="button" class="pane-btn" @click="backToSource">回到源码</button>
          </div>
        </div>
      </div>
    </aside>

    <section v-show="wide || mobileView === 'preview'" class="preview-side" aria-label="预览内容">
      <header class="preview-head">
        <button v-if="!wide" type="button" class="back-btn" aria-label="返回预览来源" @click="mobileView = 'setup'">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
          </svg>
          <span>返回</span>
        </button>
        <div class="preview-title">
          <span class="preview-name" :title="currentLabel">{{ currentLabel }}</span>
          <span v-if="result" class="kind-chip">{{ kindLabel }}</span>
        </div>
        <div class="head-actions">
          <button
            v-if="current"
            type="button"
            class="pane-btn"
            :disabled="loading"
            :aria-label="loading ? '正在刷新预览' : '刷新预览'"
            title="刷新预览"
            @click="refreshPreview"
          >
            <svg :class="{ 'is-spinning': loading }" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <path d="M21 3v6h-6" />
            </svg>
            <span v-if="wide">刷新</span>
          </button>
          <button
            v-if="canBackToSource"
            type="button"
            class="pane-btn"
            aria-label="回到源码"
            title="回到源码"
            @click="backToSource"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="m8 6-6 6 6 6M2 12h14" />
              <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4" />
            </svg>
            <span v-if="wide">回到源码</span>
          </button>
        </div>
      </header>

      <div class="preview-body" :aria-busy="loading">
        <div v-if="loading" class="state-box" role="status" aria-live="polite">
          <span class="spinner" aria-hidden="true"></span>
          <span>正在加载预览…</span>
        </div>

        <div v-else-if="error" class="state-box">
          <div class="w-full max-w-md">
            <ElAlert type="error" :title="error" :closable="false" show-icon />
          </div>
          <div class="state-actions">
            <button v-if="current" type="button" class="pane-btn" @click="refreshPreview">重试</button>
            <button v-if="!wide" type="button" class="pane-btn" @click="mobileView = 'setup'">修改来源</button>
          </div>
        </div>

        <div v-else-if="!result" class="state-box">
          <ElEmpty :image-size="120" description="选择文件或本地服务后开始预览" />
          <p class="hint-center">预览为静态快照，不会运行脚本。</p>
          <p v-if="!wide" class="hint-center">需要切换来源或重新选择时，点击“返回”。</p>
        </div>

        <template v-else-if="result.kind === 'html'">
          <iframe
            class="preview-frame"
            :srcdoc="frameSrcdoc"
            sandbox=""
            referrerpolicy="no-referrer"
            :title="`HTML 预览：${currentLabel}`"
          ></iframe>
        </template>

        <div v-else-if="result.kind === 'markdown'" class="preview-scroll">
          <div class="preview-doc">
            <MessageContent :source="result.content" />
          </div>
        </div>

        <div v-else-if="result.kind === 'text'" class="preview-scroll">
          <pre class="preview-text" tabindex="0">{{ result.content }}</pre>
        </div>

        <div v-else-if="result.kind === 'image'" class="preview-scroll image-scroll">
          <img v-if="imageSrc" class="preview-image" :src="imageSrc" :alt="currentLabel" />
          <div v-else class="state-box">
            <div class="w-full max-w-md">
              <ElAlert
                type="warning"
                title="图片内容不是允许的 png、jpeg 或 webp base64 数据，已拒绝显示。"
                :closable="false"
                show-icon
              />
            </div>
          </div>
        </div>
      </div>

      <footer class="preview-foot">
        <span class="foot-dot" aria-hidden="true"></span>
        <span>静态快照 · 脚本不运行</span>
      </footer>
    </section>
  </div>
</template>

<style scoped>
.preview-pane {
  display: flex;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  color: var(--art-gray-900);
  font-size: 14px;
}

.setup-side {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--art-gray-100);
}

.preview-pane.is-wide .setup-side {
  flex: 0 0 300px;
  width: 300px;
  border-right: 1px solid var(--art-card-border);
}

.preview-side {
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--default-box-color);
}

.setup-scroll {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  padding: 16px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.source-tabs {
  display: flex;
  flex: 0 0 auto;
  gap: 4px;
  padding: 4px;
  border-radius: calc(var(--custom-radius) / 2 + 2px);
  background: var(--art-gray-200);
}

.source-tab {
  flex: 1 1 0%;
  height: 32px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: calc(var(--custom-radius) / 2);
  background: transparent;
  color: var(--art-gray-700);
  font-size: 14px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: all 0.2s;
}

.source-tab:hover:not(.is-active) {
  color: var(--art-gray-900);
}

.source-tab.is-active {
  border-color: var(--art-card-border);
  background: var(--default-box-color);
  color: var(--art-gray-900);
  font-weight: 500;
}

.source-tab:focus-visible,
.pane-btn:focus-visible,
.back-btn:focus-visible,
.field-select:focus-visible {
  outline: 2px solid var(--theme-color);
  outline-offset: 2px;
}

.source-form {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.field-label {
  color: var(--art-gray-700);
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
}

.field-gap {
  margin-top: 4px;
}

.field-hint {
  margin: 0;
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: 18px;
}

.field-select {
  width: 100%;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--default-border);
  border-radius: calc(var(--custom-radius) / 2);
  background: var(--default-box-color);
  color: var(--art-gray-800);
  font-size: 14px;
  line-height: 36px;
}

html.dark .field-select {
  color-scheme: dark;
}

.form-actions {
  display: flex;
  justify-content: flex-end;
  padding-top: 4px;
}

.current-box {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: 8px;
  margin-top: 4px;
  padding: 12px;
  border: 1px solid var(--art-card-border);
  border-radius: calc(var(--custom-radius) + 2px);
  background: var(--default-box-color);
}

.current-target {
  margin: 0;
  color: var(--art-gray-900);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.current-empty {
  margin: 0;
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: 18px;
}

.current-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.pane-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 36px;
  padding: 0 12px;
  border: 1px solid var(--default-border);
  border-radius: calc(var(--custom-radius) / 2);
  background: var(--default-box-color);
  color: var(--art-gray-800);
  font-size: 14px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: all 0.2s;
}

.pane-btn:hover:not(:disabled) {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.pane-btn:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.is-spinning {
  animation: preview-spin 0.9s linear infinite;
}

.spinner {
  width: 16px;
  height: 16px;
  border: 2px solid var(--default-border);
  border-top-color: var(--theme-color);
  border-radius: 50%;
  animation: preview-spin 0.8s linear infinite;
}

@keyframes preview-spin {
  to {
    transform: rotate(360deg);
  }
}

.preview-head {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
  min-height: 52px;
  padding: 8px 12px 8px 16px;
  border-bottom: 1px solid var(--art-card-border);
  background: var(--default-box-color);
}

.preview-pane:not(.is-wide) .preview-head {
  gap: 4px;
  padding: 8px;
}

.back-btn {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
  height: 32px;
  padding: 0 8px 0 4px;
  border: 0;
  border-radius: calc(var(--custom-radius) / 2);
  background: transparent;
  color: var(--art-gray-800);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}

.back-btn:hover {
  background: var(--art-hover-color);
}

.preview-title {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.preview-name {
  min-width: 0;
  overflow: hidden;
  color: var(--art-gray-900);
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.kind-chip {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: 9999px;
  background: var(--art-gray-200);
  color: var(--art-gray-700);
  font-size: 12px;
  line-height: 1;
}

.head-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
}

.preview-pane:not(.is-wide) .head-actions {
  gap: 4px;
}

.preview-pane:not(.is-wide) .head-actions .pane-btn {
  width: 36px;
  padding: 0;
}

.preview-body {
  display: flex;
  flex: 1 1 0%;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--default-box-color);
}

.preview-body > * {
  min-width: 0;
}

.preview-frame {
  display: block;
  flex: 1 1 0%;
  width: 100%;
  min-height: 0;
  border: 0;
  background: var(--default-box-color);
}

.preview-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}

.preview-doc {
  max-width: 100%;
  padding: 16px 20px;
}

.preview-text {
  min-height: 100%;
  margin: 0;
  padding: 16px 20px;
  background: transparent;
  color: var(--art-gray-900);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', 'PingFang SC', 'Microsoft YaHei', monospace;
  font-size: 14px;
  line-height: 24px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
  tab-size: 4;
}

.image-scroll {
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 16px;
}

.preview-image {
  display: block;
  max-width: 100%;
  height: auto;
  margin: 0 auto;
  border-radius: calc(var(--custom-radius) / 2);
}

.state-box {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  min-height: 160px;
  padding: 20px 16px;
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: 20px;
  text-align: center;
}

.state-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
}

.hint-center {
  margin: 0;
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: 18px;
}

.preview-foot {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  padding: 8px 16px;
  border-top: 1px solid var(--art-card-border);
  background: var(--art-gray-100);
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: 18px;
}

.preview-pane:not(.is-wide) .preview-foot {
  padding: 8px 12px;
}

.foot-dot {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--theme-color);
}

.foot-extra {
  color: var(--art-gray-700);
}
</style>
