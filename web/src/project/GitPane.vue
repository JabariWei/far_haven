<script setup lang="ts">
import CodeBlock from '../content/CodeBlock.vue'
import { useGitPane, type OpenRoot } from './useGitPane'

defineOptions({ name: 'GitPane' })

const props = withDefaults(
  defineProps<{
    name: string
    active: boolean
    openRoot?: OpenRoot | null
  }>(),
  { openRoot: null }
)
const emit = defineEmits<{ (e: 'open', path: string): void }>()

const {
  rootEl,
  wide,
  rootInput,
  rootError,
  appliedRoot,
  status,
  statusLoading,
  statusError,
  branchLabel,
  rows,
  selection,
  selectedRow,
  mobileDiff,
  diffText,
  diffTruncated,
  diffLoading,
  diffError,
  acting,
  actionError,
  batchBusy,
  commitMessage,
  committing,
  commitError,
  commitNotice,
  commitUnsupported,
  statusLabel,
  statusGlyph,
  statusTone,
  selectRow,
  backToList,
  refresh,
  loadDiff,
  submitRoot,
  openRow,
  toggleStage,
  toggleSelected,
  stageAll,
  unstageAll,
  submitCommit
} = useGitPane(props, emit)
</script>

<template>
  <div ref="rootEl" class="git-pane" :class="{ 'is-wide': wide }">
    <header class="pane-head">
      <div class="head-row">
        <span class="branch-chip" :title="`当前分支：${branchLabel}`">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="6" cy="5" r="2.2" />
            <circle cx="6" cy="19" r="2.2" />
            <circle cx="18" cy="8" r="2.2" />
            <path d="M6 7.2v9.6M18 10.2c0 3-2.4 4.3-5.2 4.6-2.8.3-4.6.9-6.8 2" />
          </svg>
          <span class="branch-name">{{ branchLabel }}</span>
        </span>
        <span class="root-path truncate" :title="appliedRoot">{{ appliedRoot }}</span>
        <button
          type="button"
          class="pane-btn shrink-0"
          :disabled="statusLoading"
          :aria-label="statusLoading ? '正在刷新 Git 状态' : '刷新 Git 状态'"
          @click="refresh"
        >
          <svg :class="{ 'is-spinning': statusLoading }" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <path d="M21 3v6h-6" />
          </svg>
          <span class="ml-1">刷新</span>
        </button>
      </div>

      <form class="root-form" @submit.prevent="submitRoot">
        <div class="min-w-0 flex-1">
          <ElInput
            v-model="rootInput"
            placeholder="相对根目录（留空代表 /workspace/code）"
            aria-label="Git 仓库相对根目录"
            autocomplete="off"
            spellcheck="false"
          />
        </div>
        <ElButton type="primary" native-type="submit" class="shrink-0">切换</ElButton>
      </form>

      <div v-if="rootError" class="w-full">
        <ElAlert type="error" :title="rootError" :closable="false" show-icon />
      </div>
    </header>

    <div v-if="actionError" class="px-4 pt-3">
      <ElAlert type="error" :title="actionError" :closable="false" show-icon />
    </div>

    <div class="pane-body">
      <section v-show="wide || !(selection && mobileDiff)" class="list-side" aria-label="Git 变更列表">
        <div v-if="statusError" class="state-box">
          <div class="w-full">
            <ElAlert type="error" :title="statusError" :closable="false" show-icon />
          </div>
          <button type="button" class="pane-btn" @click="refresh">重试</button>
        </div>

        <div v-else-if="statusLoading && !status" class="state-box" role="status" aria-live="polite">
          <span class="spinner" aria-hidden="true"></span>
          <span>正在读取 Git 状态…</span>
        </div>

        <div v-else-if="status && !rows.unstaged.length && !rows.staged.length" class="state-box">
          <ElEmpty :image-size="120" description="工作区干净，暂无变更" />
        </div>

        <template v-else-if="status">
          <div v-if="status.truncated" class="mb-3">
            <ElAlert type="warning" title="变更条目较多，仅显示部分内容。" :closable="false" show-icon />
          </div>

          <div class="group">
            <div class="group-head">
              <span>未暂存</span>
              <span class="count" :aria-label="`${rows.unstaged.length} 项未暂存`">{{ rows.unstaged.length }}</span>
              <button
                v-if="rows.unstaged.length > 0"
                type="button"
                class="mini-btn ml-auto"
                :disabled="batchBusy || !!acting"
                @click="stageAll"
              >
                {{ batchBusy ? '处理中' : '全部暂存' }}
              </button>
            </div>
            <p v-if="!rows.unstaged.length" class="group-empty">没有未暂存的变更</p>
            <ul v-else class="change-list">
              <li
                v-for="row in rows.unstaged"
                :key="row.key"
                class="change-row"
                :class="{ 'is-selected': selection?.key === row.key }"
              >
                <button
                  type="button"
                  class="row-main"
                  :aria-pressed="selection?.key === row.key"
                  :title="`查看 ${row.entry.path} 的未暂存差异`"
                  @click="selectRow(row)"
                >
                  <span class="status-badge" :class="`tone-${statusTone(row.code)}`" :title="statusLabel(row.code)" aria-hidden="true">{{ statusGlyph(row.code) }}</span>
                  <span class="row-text">
                    <span class="row-path" :title="row.entry.path">{{ row.entry.path }}</span>
                    <span class="row-sub">
                      <span>{{ statusLabel(row.code) }}</span>
                      <span v-if="row.entry.original" class="row-original" :title="row.entry.original">· 来自 {{ row.entry.original }}</span>
                    </span>
                  </span>
                </button>
                <div class="row-actions">
                  <button
                    type="button"
                    class="mini-btn"
                    :disabled="!!acting || !row.repoPath"
                    :aria-label="`暂存 ${row.entry.path}`"
                    :title="row.repoPath ? '' : '路径无效，无法暂存'"
                    @click="toggleStage(row)"
                  >{{ acting === row.key ? '处理中' : '暂存' }}</button>
                  <button
                    type="button"
                    class="mini-btn ghost"
                    :disabled="!row.openPath"
                    :aria-label="`打开 ${row.entry.path}`"
                    :title="row.openPath ? `打开 ${row.openPath}` : '路径包含不支持的字符，无法打开'"
                    @click="openRow(row)"
                  >打开</button>
                </div>
              </li>
            </ul>
          </div>

          <div class="group">
            <div class="group-head">
              <span>已暂存</span>
              <span class="count" :aria-label="`${rows.staged.length} 项已暂存`">{{ rows.staged.length }}</span>
              <button
                v-if="rows.staged.length > 0"
                type="button"
                class="mini-btn ml-auto"
                :disabled="batchBusy || !!acting"
                @click="unstageAll"
              >
                {{ batchBusy ? '处理中' : '全部取消' }}
              </button>
            </div>
            <p v-if="!rows.staged.length" class="group-empty">没有已暂存的变更</p>
            <ul v-else class="change-list">
              <li
                v-for="row in rows.staged"
                :key="row.key"
                class="change-row"
                :class="{ 'is-selected': selection?.key === row.key }"
              >
                <button
                  type="button"
                  class="row-main"
                  :aria-pressed="selection?.key === row.key"
                  :title="`查看 ${row.entry.path} 的已暂存差异`"
                  @click="selectRow(row)"
                >
                  <span class="status-badge" :class="`tone-${statusTone(row.code)}`" :title="statusLabel(row.code)" aria-hidden="true">{{ statusGlyph(row.code) }}</span>
                  <span class="row-text">
                    <span class="row-path" :title="row.entry.path">{{ row.entry.path }}</span>
                    <span class="row-sub">
                      <span>{{ statusLabel(row.code) }}</span>
                      <span v-if="row.entry.original" class="row-original" :title="row.entry.original">· 来自 {{ row.entry.original }}</span>
                    </span>
                  </span>
                </button>
                <div class="row-actions">
                  <button
                    type="button"
                    class="mini-btn"
                    :disabled="!!acting || !row.repoPath"
                    :aria-label="`取消暂存 ${row.entry.path}`"
                    :title="row.repoPath ? '' : '路径无效，无法取消暂存'"
                    @click="toggleStage(row)"
                  >{{ acting === row.key ? '处理中' : '取消暂存' }}</button>
                  <button
                    type="button"
                    class="mini-btn ghost"
                    :disabled="!row.openPath"
                    :aria-label="`打开 ${row.entry.path}`"
                    :title="row.openPath ? `打开 ${row.openPath}` : '路径包含不支持的字符，无法打开'"
                    @click="openRow(row)"
                  >打开</button>
                </div>
              </li>
            </ul>
          </div>
        </template>

        <div v-else class="state-box">
          <span>暂无状态，点击刷新读取。</span>
        </div>

        <form v-if="status" class="commit-box" @submit.prevent="submitCommit">
          <div class="commit-head">
            <span>提交变更</span>
            <span class="count">{{ rows.staged.length }} 已暂存</span>
          </div>
          <ElInput
            v-model="commitMessage"
            type="textarea"
            :rows="2"
            placeholder="输入提交说明（Ctrl/Cmd+Enter 提交）"
            aria-label="Git 提交说明"
            @keydown.ctrl.enter.prevent="submitCommit"
            @keydown.meta.enter.prevent="submitCommit"
          />
          <ElAlert
            v-if="commitError"
            :type="commitUnsupported ? 'warning' : 'error'"
            :title="commitError"
            :closable="false"
            show-icon
          />
          <ElAlert
            v-if="commitNotice"
            type="success"
            :title="commitNotice"
            :closable="false"
            show-icon
          />
          <div class="flex justify-end">
            <ElButton
              type="primary"
              size="small"
              native-type="submit"
              :loading="committing"
              :disabled="rows.staged.length === 0 || !commitMessage.trim() || committing"
            >
              提交
            </ElButton>
          </div>
        </form>
      </section>

      <section v-show="wide || (selection && mobileDiff)" class="diff-side" aria-label="差异内容">
        <template v-if="selection">
          <header class="diff-head">
            <button v-if="!wide" type="button" class="back-btn" aria-label="返回变更列表" @click="backToList">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="m15 18-6-6 6-6" />
              </svg>
              <span>返回</span>
            </button>
            <div class="diff-title">
              <span class="side-tag" :class="selection.side === 'staged' ? 'tag-staged' : 'tag-unstaged'">
                {{ selection.side === 'staged' ? '已暂存' : '未暂存' }}
              </span>
              <span class="diff-path" :title="selection.path">{{ selection.path }}</span>
            </div>
            <button
              type="button"
              class="pane-btn shrink-0"
              :disabled="!!acting || !selectedRow?.repoPath"
              :aria-label="selection.side === 'unstaged' ? `暂存 ${selection.path}` : `取消暂存 ${selection.path}`"
              @click="toggleSelected"
            >{{ acting === selection.key ? '处理中' : selection.side === 'unstaged' ? '暂存' : '取消暂存' }}</button>
          </header>

          <div class="diff-body" :aria-busy="diffLoading">
            <div v-if="diffLoading" class="state-box" role="status" aria-live="polite">
              <span class="spinner" aria-hidden="true"></span>
              <span>正在读取差异…</span>
            </div>

            <div v-else-if="diffError" class="state-box">
              <div class="w-full">
                <ElAlert type="error" :title="diffError" :closable="false" show-icon />
              </div>
              <button type="button" class="pane-btn" @click="loadDiff">重试</button>
            </div>

            <template v-else>
              <div v-if="diffTruncated" class="mb-3">
                <ElAlert type="warning" title="差异内容较长，仅显示部分内容。" :closable="false" show-icon />
              </div>
              <CodeBlock v-if="diffText" :code="diffText" language="diff" />
              <p v-else class="diff-empty">该文件没有可显示的文本差异（可能是二进制文件、空变更或仅重命名）。</p>
            </template>
          </div>
        </template>

        <div v-else class="state-box diff-placeholder">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
          </svg>
          <span>选择一项变更查看差异</span>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.git-pane {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  color: var(--art-gray-900);
  font-size: 14px;
}

.pane-head {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--art-card-border);
}

.commit-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--art-card-border);
}

.commit-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 500;
  color: var(--art-gray-800);
}

.head-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.branch-chip {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
  max-width: 180px;
  height: 28px;
  padding: 0 8px;
  border-radius: calc(var(--custom-radius) / 2);
  background: color-mix(in srgb, var(--theme-color) 12%, transparent);
  color: var(--theme-color);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
}

.branch-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.root-path {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--art-gray-600);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
}

.root-form {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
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

.pane-btn:focus-visible,
.back-btn:focus-visible,
.mini-btn:focus-visible,
.row-main:focus-visible {
  outline: 2px solid var(--theme-color);
  outline-offset: 2px;
}

.is-spinning {
  animation: git-spin 0.9s linear infinite;
}

.spinner {
  width: 16px;
  height: 16px;
  border: 2px solid var(--default-border);
  border-top-color: var(--theme-color);
  border-radius: 50%;
  animation: git-spin 0.8s linear infinite;
}

@keyframes git-spin {
  to {
    transform: rotate(360deg);
  }
}

.pane-body {
  display: flex;
  flex: 1 1 0%;
  min-height: 0;
}

.git-pane.is-wide .pane-body {
  display: grid;
  grid-template-columns: minmax(260px, 340px) minmax(0, 1fr);
}

.list-side,
.diff-side {
  flex: 1 1 0%;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.git-pane.is-wide .diff-side {
  border-left: 1px solid var(--art-card-border);
}

.list-side {
  padding: 12px 12px 16px;
}

.group + .group {
  margin-top: 16px;
}

.group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 4px 8px;
  color: var(--art-gray-700);
  font-size: 12px;
  font-weight: 500;
}

.count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 20px;
  padding: 0 8px;
  border-radius: 9999px;
  background: var(--art-gray-200);
  color: var(--art-gray-700);
  font-size: 12px;
  line-height: 1;
}

.group-empty {
  margin: 0;
  padding: 8px 4px 4px;
  color: var(--art-gray-600);
  font-size: 12px;
}

.change-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.change-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding-right: 4px;
  border: 1px solid transparent;
  border-radius: calc(var(--custom-radius) / 2 + 2px);
  transition: background-color 0.2s, border-color 0.2s;
}

.change-row:hover {
  background: var(--art-hover-color);
}

.change-row.is-selected {
  border-color: color-mix(in srgb, var(--theme-color) 40%, transparent);
  background: color-mix(in srgb, var(--theme-color) 8%, transparent);
}

.row-main {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 8px;
  min-width: 0;
  min-height: 40px;
  padding: 4px 4px 4px 8px;
  border: 0;
  border-radius: calc(var(--custom-radius) / 2);
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.status-badge {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: calc(var(--custom-radius) / 2);
  background: var(--art-gray-200);
  color: var(--art-gray-700);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
}

.status-badge.tone-add {
  background: color-mix(in srgb, var(--art-success) 16%, transparent);
  color: color-mix(in srgb, var(--art-success) 60%, var(--art-gray-900));
}

.status-badge.tone-del {
  background: color-mix(in srgb, var(--art-danger) 14%, transparent);
  color: color-mix(in srgb, var(--art-danger) 68%, var(--art-gray-900));
}

.status-badge.tone-mod {
  background: color-mix(in srgb, var(--theme-color) 14%, transparent);
  color: var(--theme-color);
}

.status-badge.tone-move {
  background: color-mix(in srgb, var(--art-info) 16%, transparent);
  color: color-mix(in srgb, var(--art-info) 70%, var(--art-gray-900));
}

.status-badge.tone-conflict {
  background: color-mix(in srgb, var(--art-warning) 18%, transparent);
  color: color-mix(in srgb, var(--art-warning) 60%, var(--art-gray-900));
}

.row-text {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
}

.row-path {
  overflow: hidden;
  color: var(--art-gray-900);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 14px;
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row-sub {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: 16px;
}

.row-original {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 4px;
}

.mini-btn {
  height: 28px;
  padding: 0 8px;
  border: 1px solid var(--default-border);
  border-radius: calc(var(--custom-radius) / 2);
  background: var(--default-box-color);
  color: var(--art-gray-800);
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: all 0.2s;
}

.mini-btn:hover:not(:disabled) {
  background: var(--art-hover-color);
  color: var(--art-gray-900);
}

.mini-btn.ghost {
  border-color: transparent;
  background: transparent;
  color: var(--art-gray-700);
}

.mini-btn:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.diff-head {
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 48px;
  padding: 8px 16px;
  border-bottom: 1px solid var(--art-card-border);
  background: var(--default-box-color);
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

.diff-title {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.side-tag {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: 9999px;
  font-size: 12px;
  line-height: 1;
}

.tag-staged {
  background: color-mix(in srgb, var(--art-success) 14%, transparent);
  color: color-mix(in srgb, var(--art-success) 60%, var(--art-gray-900));
}

.tag-unstaged {
  background: color-mix(in srgb, var(--theme-color) 12%, transparent);
  color: var(--theme-color);
}

.diff-path {
  min-width: 0;
  overflow: hidden;
  color: var(--art-gray-900);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.diff-body {
  padding: 12px 16px 0;
}

.diff-empty {
  margin: 0;
  padding: 20px 0;
  color: var(--art-gray-600);
  font-size: 12px;
  line-height: 20px;
}

.state-box {
  display: flex;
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

.list-side .state-box {
  min-height: 200px;
}

.diff-placeholder {
  height: 100%;
}

.diff-placeholder svg {
  color: var(--art-gray-500);
}
</style>
