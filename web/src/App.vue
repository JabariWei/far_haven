<script setup lang="ts">
import { computed, ref, watchEffect } from 'vue'
import { useRoute } from 'vue-router'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import { hasUnsavedEditors, useServer } from './store'
import brandIcon from '../../docs/assets/farhaven.png'
import ServerArt from './ServerArt.vue'

const server = useServer()
const route = useRoute()
const viewLabel = computed(() => (route.name === 'workbench' ? '工作台' : '开发工作站'))
const dark = ref(localStorage.getItem('theme') === 'dark')
const key = ref('')
const error = ref('')
const pending = ref(false)
const loggingOut = ref(false)
const logoutConfirmOpen = ref(false)
const isWorkbench = computed(() => route.name === 'workbench')
watchEffect(() => {
  document.documentElement.classList.toggle('dark', dark.value)
  localStorage.setItem('theme', dark.value ? 'dark' : 'light')
})

async function executeLogout() {
  if (loggingOut.value) return
  logoutConfirmOpen.value = false
  loggingOut.value = true
  try {
    await server.logout()
  } finally {
    loggingOut.value = false
  }
}

async function logout() {
  if (loggingOut.value) return
  // 只拦截用户主动退出；401 触发的自动注销由 store.clear() 直接完成，不经过这里。
  if (hasUnsavedEditors()) {
    logoutConfirmOpen.value = true
    return
  }
  await executeLogout()
}

async function submit() {
  if (pending.value || !key.value) return
  pending.value = true
  error.value = ''
  try {
    await server.login(key.value)
    key.value = ''
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <ElConfigProvider :locale="zhCn">
    <header class="app-header h-15 border-b border-card-border"
            :class="server.session ? 'bg-box' : 'login-topbar'">
      <div class="h-full flex-cb"
           :class="server.session ? (isWorkbench ? 'w-full px-4' : 'max-w-6xl px-5 mx-auto') : 'login-topbar-inner'">
        <RouterLink to="/" class="brand-link flex-c gap-2 min-w-0 font-medium no-underline"
                    :class="server.session ? 'text-g-900' : 'login-brand'"
                    :aria-label="server.session ? 'FarHaven（远栖）· 返回实例列表' : 'FarHaven（远栖）'"
                    title="FarHaven（远栖）">
          <img class="brand-mark" :src="brandIcon" width="32" height="32" alt="" aria-hidden="true" draggable="false" />
          <span class="truncate text-base sm:text-lg">FarHaven（远栖）</span>
          <span v-if="server.session" class="hidden sm:block text-xs font-normal text-g-600 border-l border-border pl-3 ml-1">{{ viewLabel }}</span>
        </RouterLink>
        <div class="flex-c gap-4">
          <button class="flex-cc cursor-pointer"
                  :class="server.session ? 'text-g-700 hover:text-theme' : 'login-theme-toggle'"
                  type="button" :aria-label="dark ? '切换浅色' : '切换深色'" @click="dark = !dark">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
              <path v-if="!dark" d="M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z"/>
              <path v-else d="M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 1v2m0 18v2M1 12h2m18 0h2M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/>
            </svg>
          </button>
          <ElButton v-if="server.session" text :loading="loggingOut" @click="logout">退出登录</ElButton>
        </div>
      </div>
    </header>
    <RouterView v-if="server.session" />
    <main v-else class="login">
      <ServerArt :dark="dark" />
      <div class="login-stage">
        <section class="login-copy" aria-labelledby="login-slogan">
          <h1 id="login-slogan" class="login-slogan">
            <span class="slogan-line slogan-line--lead">带着 <em>Claude</em> <span class="slogan-keep">逃离原生家庭，</span></span>
            <span class="slogan-line slogan-line--gold">去远方安家。</span>
          </h1>
          <p class="login-lead">
            <span>每一座岛屿，都是一个独立的 Docker 容器。</span>
            <span>每个 Claude，都拥有自己的世界。</span>
          </p>
        </section>
        <form class="login-card art-card" @submit.prevent="submit">
          <h2 class="login-title">登录工作站</h2>
          <label for="key" class="login-label">管理员密钥</label>
          <ElInput id="key" v-model="key" class="login-input" type="password" autocomplete="current-password"
                   show-password placeholder="输入管理员密钥" />
          <p v-if="error" role="alert" class="login-error">{{ error }}</p>
          <ElButton class="login-submit" native-type="submit" type="primary" :loading="pending" :disabled="!key">登录</ElButton>
          <p class="login-hint">远程访问时，请先建立到服务器的 SSH 隧道。</p>
        </form>
      </div>
    </main>
    <ElDialog v-model="logoutConfirmOpen" title="退出登录" width="440px" align-center append-to-body>
      <p class="m-0 text-sm text-g-800">当前有未保存的草稿，退出登录将丢失这些修改。确定要退出登录吗？</p>
      <template #footer>
        <div class="flex justify-end gap-2">
          <ElButton @click="logoutConfirmOpen = false">取消</ElButton>
          <ElButton type="danger" :loading="loggingOut" @click="executeLogout">确定退出</ElButton>
        </div>
      </template>
    </ElDialog>
  </ElConfigProvider>
</template>

<style scoped>
.login {
  position: relative;
  isolation: isolate;
  min-height: 100vh;
  min-height: 100dvh;
  overflow: hidden;
}

.login::before {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  content: '';
  background: var(--login-scrim);
}

.login-stage {
  position: relative;
  z-index: 2;
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(360px, 28vw, 390px);
  column-gap: clamp(24px, 4vw, 64px);
  align-items: start;
  width: min(1240px, calc(100% - clamp(144px, 16vw, 240px)));
  min-height: 100vh;
  min-height: 100dvh;
  margin: 0 auto;
  padding: 0 0 32px;
}

.brand-link { line-height: 1; }

.brand-mark {
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  object-fit: cover;
  border-radius: 8px;
}

.login-topbar {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  z-index: 3;
  color: var(--login-topbar-ink);
  background: transparent;
  border-bottom-color: transparent;
}

.login-topbar-inner {
  width: min(1240px, calc(100% - clamp(144px, 16vw, 240px)));
  margin-inline: auto;
}

.login-brand {
  color: var(--login-topbar-ink);
  text-shadow: var(--login-topbar-shadow);
}

.login-brand:hover { color: var(--login-slogan-gold); }

.login-theme-toggle {
  width: 36px;
  height: 36px;
  padding: 0;
  color: var(--login-toggle-ink);
  background: var(--login-toggle-bg);
  border: 1px solid var(--login-toggle-border);
  border-radius: 50%;
  box-shadow: var(--login-toggle-shadow);
  -webkit-backdrop-filter: blur(12px);
  backdrop-filter: blur(12px);
  transition: background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease;
}

.login-theme-toggle:hover { background: var(--login-toggle-bg-hover); }

.login-theme-toggle:focus-visible {
  outline: 2px solid var(--login-toggle-focus);
  outline-offset: 2px;
}

.login-copy {
  position: relative;
  isolation: isolate;
  justify-self: start;
  min-width: 0;
  max-width: 640px;
  margin-top: calc(45dvh - var(--login-slogan-size) * 1.38 - var(--login-lead-size) * 1.65 - 14px);
  color: var(--login-slogan-ink);
  text-shadow: var(--login-title-shadow);
}

/* 无边界椭圆暗色渐变：始终罩住文案范围，夜色约 0.5，向四周缓慢淡出。 */
.login-copy::before {
  position: absolute;
  inset: -90% -35%;
  z-index: 0;
  pointer-events: none;
  content: '';
  background: var(--login-copy-aura);
}

.login-copy > * {
  position: relative;
  z-index: 1;
}

.login-slogan {
  margin: 0;
  font-family: "Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", STSong, SimSun, serif;
  font-size: var(--login-slogan-size);
  font-weight: 600;
  line-height: 1.38;
  letter-spacing: 0.02em;
}

.slogan-line {
  display: block;
  white-space: nowrap;
}

.slogan-line--gold { color: var(--login-slogan-gold); }

.login-slogan em {
  font-family: Georgia, "Times New Roman", serif;
  font-style: italic;
  font-weight: 500;
  letter-spacing: 0.01em;
}

.slogan-keep { white-space: nowrap; }

.login-lead {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 24px 0 0;
  color: var(--login-lead-ink);
  font-size: var(--login-lead-size);
  font-weight: 400;
  line-height: 1.65;
  letter-spacing: 0.02em;
  text-shadow: var(--login-lead-shadow);
}

.login-lead span { display: block; }

.login-card.art-card {
  position: relative;
  z-index: 1;
  justify-self: end;
  display: flex;
  flex-direction: column;
  justify-content: center;
  width: 100%;
  max-width: 390px;
  min-height: 300px;
  margin-top: clamp(88px, 50.5dvh, calc(100dvh - 300px - 32px));
  padding: 32px;
  color: var(--login-card-ink);
  background: var(--login-card-bg);
  border: 1px solid var(--login-card-border);
  box-shadow: var(--login-card-shadow);
  -webkit-backdrop-filter: var(--login-card-backdrop);
  backdrop-filter: var(--login-card-backdrop);
}

.login-title {
  margin: 0 0 24px;
  color: var(--login-card-ink);
  font-size: var(--login-title-size);
  font-weight: 500;
  line-height: 1.4;
  letter-spacing: 0.01em;
}

.login-label {
  display: block;
  margin-bottom: 8px;
  color: var(--login-card-ink);
  font-size: var(--login-label-size);
  font-weight: 500;
  line-height: 1.4;
}

.login-input {
  --el-input-text-color: var(--login-card-ink);
  --el-input-bg-color: var(--login-field-bg);
  --el-input-border-color: var(--login-field-border);
  --el-input-hover-border-color: var(--login-field-border-hover);
  --el-input-focus-border-color: var(--login-focus-border);
  --el-input-icon-color: var(--login-field-placeholder);
  --el-input-placeholder-color: var(--login-field-placeholder);
  --el-input-clear-hover-color: var(--login-card-ink);
  width: 100%;
}

.login-input :deep(.el-input__wrapper) {
  background-color: var(--login-field-bg);
  box-shadow: 0 0 0 1px var(--login-field-border) inset;
  transition: box-shadow 0.2s ease, background-color 0.2s ease;
}

.login-input :deep(.el-input__wrapper:hover) {
  box-shadow: 0 0 0 1px var(--login-field-border-hover) inset;
}

.login-input :deep(.el-input__wrapper.is-focus) {
  background-color: var(--login-field-bg);
  box-shadow: 0 0 0 2px var(--login-focus-border) inset, 0 0 0 4px var(--login-focus-ring);
}

.login-error {
  margin: 8px 0 0;
  color: var(--login-error-text);
  font-size: var(--login-note-size);
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.login-submit.el-button {
  width: 100%;
  height: 36px;
  margin: 24px 0 0;
  font-weight: 500;
  box-shadow: var(--login-submit-shadow);
  --el-button-text-color: var(--login-submit-text);
  --el-button-bg-color: var(--login-submit-bg);
  --el-button-border-color: var(--login-submit-bg);
  --el-button-hover-text-color: var(--login-submit-text);
  --el-button-hover-bg-color: var(--login-submit-bg-hover);
  --el-button-hover-border-color: var(--login-submit-bg-hover);
  --el-button-active-text-color: var(--login-submit-text);
  --el-button-active-bg-color: var(--login-submit-bg-active);
  --el-button-active-border-color: var(--login-submit-bg-active);
  --el-button-disabled-text-color: var(--login-submit-disabled-text);
  --el-button-disabled-bg-color: var(--login-submit-disabled-bg);
  --el-button-disabled-border-color: var(--login-submit-disabled-border);
  --el-button-outline-color: var(--login-focus-border);
  --el-mask-color-extra-light: transparent;
}

.login-submit.el-button:focus-visible {
  outline: 2px solid var(--login-focus-border);
  outline-offset: 2px;
}

.login-submit.el-button.is-disabled { box-shadow: none; }

.login-hint {
  margin: 16px 0 0;
  color: var(--login-card-muted);
  font-size: var(--login-note-size);
  line-height: 1.7;
  text-align: center;
  overflow-wrap: anywhere;
}

/* 窄屏与竖屏平板：顶栏下方依次排口号与表单，保留两侧场景。 */
@media (max-width: 1023px) {
  .login::before { background: var(--login-scrim-narrow); }

  .login-topbar-inner {
    width: 100%;
    padding-inline: 20px;
  }

  .login-stage {
    --login-stage-top: 92px;
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 100%;
    max-width: 430px;
    padding: var(--login-stage-top) 20px 28px;
  }

  .login-copy {
    justify-self: auto;
    width: 100%;
    max-width: 390px;
    margin-top: 0;
  }

  .slogan-line--lead { white-space: normal; }

  .login-lead { margin-top: 16px; }

  .login-card.art-card {
    justify-self: auto;
    min-height: 0;
    max-width: 390px;
    margin-top: 24px;
    padding: 28px 24px;
  }
}

@media (min-width: 640px) and (max-width: 1023px) {
  .login-stage {
    --login-stage-top: 96px;
    padding-bottom: 32px;
  }

  .login-lead { margin-top: 20px; }

  .login-card.art-card {
    margin-top: 32px;
    padding: 32px;
  }
}

/* 竖屏椭圆纵向略收紧：保持文案暗度，同时少压暗文案与卡片之间的小屋区域。 */
@media (max-width: 1023px) and (orientation: portrait) {
  .login-copy::before { inset: -55% -35%; }
}

/* 单列竖屏且高度足够：文案与表单错开，卡片顶边约 51dvh，给小屋留出空间。 */
@media (max-width: 1023px) and (orientation: portrait) and (min-height: 650px) {
  .login-stage {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    align-items: start;
  }

  .login-copy,
  .login-card.art-card {
    grid-area: 1 / 1;
    justify-self: center;
  }

  .login-card.art-card { margin-top: calc(51dvh - var(--login-stage-top)); }
}

/* 短竖屏隐藏副文案；极短屏由页面自然滚动。 */
@media (max-width: 639px) and (max-height: 640px) {
  .login-lead { display: none; }

  .login-card.art-card { margin-top: 20px; }
}

/* 手机极短屏（如 375×460）：压缩上下留白与卡片，登录按钮尽量留在首屏。 */
@media (max-width: 639px) and (max-height: 500px) {
  .login-stage {
    --login-stage-top: 76px;
    padding-bottom: 16px;
  }

  .login-card.art-card {
    margin-top: 16px;
    padding: 20px;
  }

  .login-title { margin-bottom: 12px; }

  .login-label { margin-bottom: 4px; }

  .login-submit.el-button { margin-top: 12px; }

  .login-hint { margin-top: 8px; }
}

/* 横屏平板（含 640~767 窄横屏）：桌面般的纵坐标（45dvh / 50.5dvh），字号由排版变量控制，不挤压标题。 */
@media (min-width: 640px) and (max-width: 1023px) and (orientation: landscape) {
  .login::before { background: var(--login-scrim); }

  .login-topbar-inner { padding-inline: 24px; }

  .login-stage {
    display: grid;
    grid-template-columns: minmax(0, 1fr) clamp(320px, 38vw, 350px);
    column-gap: clamp(24px, 4vw, 40px);
    align-items: start;
    width: 100%;
    max-width: 920px;
    padding: 0 24px 24px;
  }

  .login-copy {
    justify-self: start;
    max-width: none;
    margin-top: calc(45dvh - var(--login-slogan-size) * 1.38 - var(--login-lead-size) * 1.55 - 7px);
  }

  .slogan-line--lead { white-space: nowrap; }

  .login-lead {
    gap: 2px;
    margin-top: 12px;
    line-height: 1.55;
  }

  .login-card.art-card {
    justify-self: end;
    min-height: 300px;
    margin-top: clamp(88px, 50.5dvh, calc(100dvh - 300px - 24px));
    padding: 32px;
  }
}

/* 矮横屏平板保留紧凑排布。 */
@media (min-width: 640px) and (max-width: 1023px) and (orientation: landscape) and (max-height: 480px) {
  .login-stage {
    padding-top: 80px;
    padding-bottom: 24px;
  }

  .login-copy { margin-top: 0; }

  .login-card.art-card {
    min-height: 0;
    margin-top: clamp(0px, 8dvh, 40px);
    padding: 20px 24px;
  }

  .login-title { margin-bottom: 12px; }

  .login-label { margin-bottom: 4px; }

  .login-submit.el-button { margin-top: 12px; }

  .login-hint { margin-top: 8px; }
}

/* 超矮横屏（如 667×375、740×360、844×390）：顶部 68px、卡片贴齐、底部 12px，表单与按钮完整可见。 */
@media (min-width: 640px) and (max-width: 1023px) and (orientation: landscape) and (max-height: 400px) {
  .login-stage {
    padding-top: 68px;
    padding-bottom: 12px;
  }

  .login-card.art-card { margin-top: 0; }
}

/* 640~767 窄横屏：左右 16px、栏间距 16px、右栏 280px，卡片左右内边距 16px。 */
@media (min-width: 640px) and (max-width: 767px) and (orientation: landscape) {
  .login-topbar-inner { padding-inline: 16px; }

  .login-stage {
    grid-template-columns: minmax(0, 1fr) 280px;
    column-gap: 16px;
    padding-right: 16px;
    padding-left: 16px;
  }

  .login-card.art-card {
    padding-right: 16px;
    padding-left: 16px;
  }
}

/* 矮横屏桌面（如 1024×600 及以下）压缩纵向间距，卡片自动上提。 */
@media (min-width: 1024px) and (max-height: 560px) and (orientation: landscape) {
  .login-stage { padding-bottom: 20px; }

  .login-copy { margin-top: calc(45dvh - var(--login-slogan-size) * 1.38 - var(--login-lead-size) * 1.55 - 7px); }

  .login-lead {
    gap: 2px;
    margin-top: 12px;
    line-height: 1.55;
  }

  .login-card.art-card {
    min-height: 0;
    margin-top: clamp(72px, 48dvh, calc(100dvh - 230px - 24px));
    padding: 20px 24px;
  }

  .login-title { margin-bottom: 12px; }

  .login-label { margin-bottom: 4px; }

  .login-submit.el-button { margin-top: 12px; }

  .login-hint { margin-top: 8px; }
}

:global(html.compact-viewport .app-header) {
  display: none;
}
</style>
