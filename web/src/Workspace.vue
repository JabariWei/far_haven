<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { useServer, type Instance } from './store'

const server = useServer()
const router = useRouter()
const labels = { ready: '桌面就绪', stopped: '已停止', partial: '未就绪', unknown: '状态未知' }
const ready = computed(() => server.instances.filter(i => i.status === 'ready').length)
const busy = computed(() => server.instances.some(i => i.job === 'starting' || i.job === 'stopping'))
const titles = { new: '新建实例', logs: '容器日志', connect: '连接桌面', stop: '停止实例' }
const dialog = ref<keyof typeof titles>('new')
const visible = ref(false)
const selected = ref<Instance>()
const draft = reactive({ name: '', host: 'host.docker.internal', socks: '7890', http: '' })
const pending = ref(false)
const error = ref('')
const logs = ref('')
let timer: number
onMounted(() => {
  server.refresh()
  timer = window.setInterval(() => {
    if (!document.hidden) server.refresh()
  }, 5000)
})
onUnmounted(() => window.clearInterval(timer))

function open(which: typeof dialog.value, item?: Instance) {
  selected.value = item
  error.value = ''
  dialog.value = which
  visible.value = true
  if (which === 'logs') loadLogs()
}

async function perform(fn: () => Promise<void>) {
  if (pending.value) return
  pending.value = true
  error.value = ''
  try {
    await fn()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    pending.value = false
  }
}

function create() {
  perform(async () => {
    await server.request('instances', {
      name: draft.name.trim(), host: draft.host.trim(), socks: Number(draft.socks),
      http: draft.http ? Number(draft.http) : null
    })
    draft.name = ''
    visible.value = false
    await server.refresh()
  })
}

function action(item: Instance, op: 'start' | 'stop') {
  perform(async () => {
    await server.request(`instances/${item.name}/${op}`, {})
    visible.value = false
    item.job = op === 'start' ? 'starting' : 'stopping'
    await server.refresh()
  })
}

function loadLogs() {
  logs.value = ''
  perform(async () => {
    const response = await server.request(`instances/${selected.value?.name}/logs`)
    logs.value = await response.text() || '暂无容器日志'
  })
}

function enterWorkbench(item: Instance) {
  void router.push({ name: 'workbench', params: { name: item.name } })
}
</script>

<template>
  <main class="mx-auto max-w-6xl p-5 min-h-[80vh]">
    <div class="flex-cb flex-wrap gap-4 my-5">
      <div>
        <h1 class="text-xl font-medium mb-2">开发实例</h1>
        <p class="text-g-700 text-sm" aria-live="polite">
          {{ server.platform || '连接中' }} · {{ server.instances.length }} 个实例 · {{ ready }} 个就绪
        </p>
      </div>
      <div>
        <ElButton :loading="server.refreshing" @click="server.refresh">刷新</ElButton>
        <ElButton type="primary" :disabled="busy || pending || !!server.error" @click="open('new')">＋ 新建实例</ElButton>
      </div>
    </div>
    <ElAlert v-if="server.error" type="warning" :title="server.error" :closable="false" class="mb-5" />
    <ElAlert v-if="!visible && error" type="error" :title="error" @close="error = ''" class="mb-5" />
    <section v-if="!server.instances.length" class="page-content">
      <ElEmpty :image-size="120" :description="server.refreshing ? '正在获取实例…' : server.error ? '无法获取实例状态' : '还没有实例。新建后，启动你的第一个开发桌面。'" />
    </section>
    <section v-else class="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
      <article v-for="item in server.instances" :key="item.name" class="art-card p-5 flex flex-col gap-5">
        <div class="flex-cb gap-2">
          <div class="flex-c gap-3 min-w-0">
            <svg class="text-theme shrink-0" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
              <rect x="2" y="4" width="20" height="13" rx="2"/><path d="M12 17v4m-5 0h10M6 8l3 2.5L6 13m5 0h5"/>
            </svg>
            <h2 class="font-medium text-lg truncate" :title="item.name">{{ item.name }}</h2>
          </div>
          <span class="text-xs shrink-0 flex-c gap-2 text-g-700">
            <span class="w-2 h-2 rounded-full" :class="item.status === 'ready' ? 'bg-success' : item.status === 'partial' ? 'bg-warning' : 'bg-g-500'"></span>
            {{ item.job === 'starting' ? '启动中' : item.job === 'stopping' ? '停止中' : labels[item.status] }}
          </span>
        </div>
        <div class="flex-cb bg-g-100 p-3 rounded-custom-sm text-g-700">
          <span>桌面地址</span><code>127.0.0.1:{{ item.port }}</code>
        </div>
        <p v-if="item.job === 'starting'" class="text-xs text-g-600">首次构建镜像可能需要数十分钟，可稍后回来查看。</p>
        <p v-else-if="item.job && item.job !== 'stopping'" role="alert" class="text-danger text-xs">{{ item.job }}</p>
        <p v-else-if="item.status === 'ready'" class="text-xs text-g-700">出口校验与断流保护已启用 · 非代理或中国出口自动断网</p>
        <p v-else-if="item.status === 'partial'" class="text-xs text-g-700">请检查网关和桌面日志。旧版实例需停止再启动以加载断流保护。</p>
        <div class="mt-auto grid gap-3">
          <div class="flex-cb flex-wrap gap-2">
            <ElButton link :disabled="pending" @click="open('logs', item)">查看日志</ElButton>
            <div class="action-group flex-c gap-2">
              <ElButton v-if="['ready','partial'].includes(item.status)" :disabled="busy || pending || !!server.error" @click="open('stop',item)">停止</ElButton>
              <ElButton v-if="item.status !== 'ready'" type="primary" :disabled="busy || pending || !!server.error" :loading="item.job === 'starting'" @click="action(item,'start')">
                {{ item.status === 'partial' ? '重试启动' : '启动' }}
              </ElButton>
            </div>
          </div>
          <div v-if="item.status === 'ready'" class="action-group grid grid-cols-2 gap-2">
            <ElButton :disabled="!!server.error" @click="open('connect',item)">连接桌面</ElButton>
            <ElButton type="primary" :disabled="item.job === 'stopping' || !!server.error" @click="enterWorkbench(item)">进入工作台</ElButton>
          </div>
        </div>
      </article>
    </section>

    <ElDialog v-model="visible" :width="dialog === 'logs' ? '860px' : '520px'" align-center
              :title="titles[dialog] + (selected ? ` · ${selected.name}` : '')"
              :close-on-click-modal="false" :show-close="!pending" :close-on-press-escape="!pending" @close="error = ''">
      <form v-if="dialog === 'new'" id="new" class="grid gap-4" @submit.prevent="create">
        <label>实例名称
          <ElInput v-model="draft.name" class="mt-2" maxlength="20" required placeholder="例如 work，限小写字母、数字和连字符" />
        </label>
        <label>代理主机
          <ElInput v-model="draft.host" class="mt-2" required placeholder="host.docker.internal 或代理 IPv4" />
        </label>
        <div class="grid grid-cols-2 gap-4">
          <label>SOCKS5 端口
            <ElInput v-model="draft.socks" class="mt-2" type="number" min="1" max="65535" required />
          </label>
          <label>构建 HTTP 端口
            <ElInput v-model="draft.http" class="mt-2" type="number" min="1" max="65535" placeholder="留空直连" />
          </label>
        </div>
        <p class="text-g-700 text-xs">桌面仅通过已验证的海外全局 SOCKS5 代理联网；检测到直连、分流、中国出口或代理中断时自动断网，本地桌面仍可使用。构建代理仅用于镜像构建。</p>
      </form>
      <div v-else-if="dialog === 'logs'" class="grid gap-3">
        <p class="text-xs text-g-600">net 和 desktop 各最近 100 行</p>
        <pre class="bg-g-100 p-4 overflow-auto max-h-[50vh] text-xs rounded-custom-sm">{{ pending ? '正在读取…' : logs }}</pre>
      </div>
      <div v-else-if="dialog === 'connect' && selected" class="grid gap-4">
        <p>本机部署或已转发桌面端口时，直接打开桌面即可。</p>
        <p>远程部署时，在本地终端执行以下命令。将 <code>user@server</code> 替换为你的 SSH 地址，保持连接。</p>
        <pre class="p-3 bg-g-100 rounded-custom-sm whitespace-pre-wrap break-all">ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:{{ selected.port }}:127.0.0.1:{{ selected.port }} user@server</pre>
        <a class="text-theme underline" :href="`http://127.0.0.1:${selected.port}/`" target="_blank" rel="noopener noreferrer">打开桌面 · 127.0.0.1:{{ selected.port }} ↗</a>
      </div>
      <p v-else-if="dialog === 'stop'">停止后，桌面里的任务将中断。请先保存工作。实例配置和数据卷会保留。</p>
      <p v-if="error" class="mt-4 text-danger" role="alert">{{ error }}</p>
      <template #footer>
        <ElButton :disabled="pending" @click="visible = false">关闭</ElButton>
        <ElButton v-if="dialog === 'new'" form="new" native-type="submit" type="primary" :loading="pending">创建实例</ElButton>
        <ElButton v-if="dialog === 'stop' && selected" type="danger" :loading="pending" @click="action(selected,'stop')">确认停止</ElButton>
        <ElButton v-if="dialog === 'logs'" type="primary" :loading="pending" @click="loadLogs">刷新日志</ElButton>
      </template>
    </ElDialog>
  </main>
</template>

<style>
.el-dialog { max-width: calc(100vw - 32px); }
</style>

<style scoped>
.action-group :deep(.el-button + .el-button) {
  margin-left: 0;
}
</style>
