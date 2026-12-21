# Art Design Pro 设计语言规范

> 版本：1.0 ｜ 更新：2026-11-20 ｜ 适用：所有前端项目
>
> **这份文档是视觉与实现的唯一标准。** 不管用不用 art-design-pro 框架，都按这里的
> token、尺寸、类名、组件和页面骨架开发。变量名和类名与 art-design-pro-main **完全一致**，
> 所以样式、组件、页面可以直接复制，不需要改名。
>
> 复制本文件到项目根目录 `DESIGN.md`。第 1–9 章不要改；项目差异只写在第 10 章之后。

---

## 0. 铁律（先看这 10 条）

1. **技术栈固定**：Vue 3.5 + Vite 7 + TypeScript + Element Plus 2.11 + Tailwind CSS 4 + Pinia 3 + Vue Router 4 + SCSS。不用 React、不用第二套 UI 库。现有非 Vue 项目只复制 token/颜色，不改组件库（见 `references/stack-adapters.md` 第 9 节）。
2. **变量名固定**：`--theme-color`、`--default-bg-color`、`--art-gray-*`、`--custom-radius` 等，与 art-design-pro 一致，禁止改名。
3. **类名固定**：`.page-content`、`.art-card`、`.art-card-sm`、`.art-card-xs`、`.art-table-card`、`.art-full-height`、`.art-card-header`，禁止自创同类。
4. **页面骨架固定**：列表页 = `art-full-height` + 搜索栏 + `ElCard.art-table-card` + 表格；普通页 = `.page-content`。
5. **颜色只用变量**：业务代码不写 `#5D87FF`、`rgb()`、`oklch()`、Tailwind 默认色板（如 `bg-blue-500`、`text-gray-600`）或 `z-index: 9999`。
6. **间距只用 4px 刻度**：业务页面与新组件只用 4/8/12/16/20/24/32/40/48/64，禁止手写 5/7/9/13/15px（框架核心桥接层 `styles/core/` 与 `Art*` 组件内置的结构偏移除外）。
7. **圆角只用一套**：`--custom-radius` 派生；卡片 16 / 中卡 12 / 小卡 8 / 控件 6。
8. **组件只扩展不复制**：有 `ArtTable` 就不新建 `MyTable`；需要差异就加 variant/slot。
9. **暗色只换变量**：`html.dark` 下重定义同一组变量，不写两套 DOM。
10. **新增组件/变量必须写进本文件**；否则视为未完成。

---

## 1. 技术栈与工程初始化

### 1.1 固定依赖

```json
{
  "dependencies": {
    "@element-plus/icons-vue": "^2.3.2",
    "@iconify/vue": "^5.0.0",
    "@vueuse/core": "^13.9.0",
    "axios": "^1.12.2",
    "element-plus": "^2.11.2",
    "ohash": "^2.0.11",
    "pinia": "^3.0.3",
    "pinia-plugin-persistedstate": "^4.3.0",
    "vue": "^3.5.21",
    "vue-draggable-plus": "^0.6.0",
    "vue-i18n": "^9.14.0",
    "vue-router": "^4.5.1"
  },
  "devDependencies": {
    "@tailwindcss/vite": "^4.1.14",
    "@vitejs/plugin-vue": "^6.0.1",
    "sass": "^1.81.0",
    "tailwindcss": "^4.1.14",
    "typescript": "~5.6.3",
    "unplugin-auto-import": "^20.2.0",
    "unplugin-element-plus": "^0.10.0",
    "unplugin-vue-components": "^29.1.0",
    "vite": "^7.1.5",
    "vue-tsc": "~2.1.6"
  }
}
```

需要图表时再加 `echarts`；需要 Excel 时加 `xlsx` + `file-saver`；需要富文本加
`@wangeditor/editor` + `@wangeditor/editor-for-vue`；需要拖拽加 `vue-draggable-plus`。

### 1.2 创建项目

```bash
pnpm create vite@latest my-app -- --template vue-ts
cd my-app
pnpm add vue-router pinia pinia-plugin-persistedstate element-plus @element-plus/icons-vue @iconify/vue @vueuse/core axios vue-i18n vue-draggable-plus ohash
pnpm add -D tailwindcss @tailwindcss/vite sass unplugin-auto-import unplugin-vue-components unplugin-element-plus
```

### 1.3 `vite.config.ts`（固定）

```ts
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import ElementPlus from 'unplugin-element-plus/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@views': fileURLToPath(new URL('./src/views', import.meta.url)),
      '@imgs': fileURLToPath(new URL('./src/assets/images', import.meta.url)),
      '@styles': fileURLToPath(new URL('./src/assets/styles', import.meta.url))
    }
  },
  plugins: [
    vue(),
    tailwindcss(),
    AutoImport({
      imports: ['vue', 'vue-router', 'pinia', '@vueuse/core'],
      dts: 'src/types/import/auto-imports.d.ts',
      resolvers: [ElementPlusResolver()]
    }),
    Components({
      dts: 'src/types/import/components.d.ts',
      resolvers: [ElementPlusResolver()]
    }),
    ElementPlus({ useSource: true })
  ],
  css: {
    preprocessorOptions: {
      scss: {
        additionalData: `
          @use "@styles/core/el-light.scss" as *;
          @use "@styles/core/mixin.scss" as *;
        `
      }
    }
  }
})
```

### 1.4 `main.ts`（顺序固定）

```ts
import { createApp } from 'vue'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import 'element-plus/dist/index.css'
import '@styles/core/tokens.css'
import '@styles/core/tailwind.css'
import '@styles/index.scss'
import App from './App.vue'
import router from './router'
import { pinia } from './store'

createApp(App).use(pinia).use(router).use(ElementPlus, { locale: zhCn }).mount('#app')
```

```ts
// src/store/index.ts
import { createPinia } from 'pinia'
import piniaPluginPersistedstate from 'pinia-plugin-persistedstate'

export const pinia = createPinia()
pinia.use(piniaPluginPersistedstate)
```

```ts
// src/router/index.ts
import { createRouter, createWebHistory } from 'vue-router'

export default createRouter({
  history: createWebHistory(),
  routes: []
})
```

> 样式引入顺序不能变：EP 基础样式 → `tokens.css` → `tailwind.css` → 项目样式。
> EP 的暗色变量由 `core/el-dark.scss` 通过 Sass 引入，这样 `el-light.scss` 配置的 `$colors` 才能同步到暗色；
> 不要再单独 `import 'element-plus/theme-chalk/dark/css-vars.css'`，否则它的 `html.dark` 会把主色覆盖回 EP 默认的 `#409eff`。
> 如果复制框架的 `tailwind.css`，删掉其中重复的 `:root` 颜色块，只保留 `@theme` 和工具类，
> 否则会覆盖 `tokens.css` 的值。

### 1.5 目录（固定）

```
src/
  assets/styles/
    core/
      tailwind.css       # @theme 映射 + 工具类
      reset.scss         # 滚动条等
      app.scss           # 页面/卡片/表格卡片/全高
      el-ui.scss         # Element Plus 尺寸与圆角
      el-light.scss      # EP 编译期主题
      el-dark.scss       # EP 暗色变量
      dark.scss          # 暗色补充
      mixin.scss         # ellipsis 等
    index.scss
  components/
    core/                # 从 art-design-pro 复制的 Art* 组件
    business/            # 业务组件
  layouts/               # AppLayout
  views/                 # 页面
  router/
  store/
  types/
```

---

## 2. Design Tokens

> 以下变量名与 art-design-pro-main 完全一致。直接复制 `tokens.css`，不要改名。

### 2.1 颜色

| 用途 | 变量 | Light | Dark |
|---|---|---|---|
| 页面底色 | `--default-bg-color` | `#fafbfc` | `#070707` |
| 卡片/面板 | `--default-box-color` | `#ffffff` | `#161618` |
| 卡片边框 | `--art-card-border` | `rgba(0,0,0,.08)` | `rgba(255,255,255,.08)` |
| 默认边框 | `--default-border` | `#e2e8ee` | `rgba(255,255,255,.1)` |
| 虚线边框 | `--default-border-dashed` | `#dbdfe9` | `#363843` |
| Hover | `--art-hover-color` | `#edeff0` | `#252530` |
| Active | `--art-active-color` | `#f2f4f5` | `#202226` |
| Element 选中 | `--art-el-active-color` | `#f2f4f5` | `#2e2e38` |
| 主色 | `--theme-color` | `var(--el-color-primary)` | 同左 |
| 成功 | `--art-success` | `oklch(0.78 0.17 166.1)` | 同左 |
| 警告 | `--art-warning` | `oklch(0.78 0.14 75.5)` | 同左 |
| 危险 | `--art-danger` | `oklch(0.68 0.22 25.3)` | 同左 |
| 错误 | `--art-error` | `oklch(0.73 0.15 25.3)` | 同左 |
| 信息 | `--art-info` | `oklch(0.58 0.03 254.1)` | 同左 |

> 以上是 Tailwind 语义色（`text-success` / `bg-danger` 用的就是它们）。
> Element Plus 的状态色是另一套，由 `el-light.scss` 定义：
> success `#13DEB9`、warning `#FFAE1F`、danger `#FF4D4F`、error `#FA896B`。
> 两套同时存在是 art-design-pro 的现状，不要合并。

灰阶（**暗色是反向的：100 最深**）：

| 变量 | Light | Dark |
|---|---|---|
| `--art-gray-100` | `#f9fafb` | `#110f0f` |
| `--art-gray-200` | `#f2f4f5` | `#17171c` |
| `--art-gray-300` | `#e6eaeb` | `#393946` |
| `--art-gray-400` | `#dbdfe1` | `#505062` |
| `--art-gray-500` | `#949eb7` | `#73738c` |
| `--art-gray-600` | `#7987a1` | `#8f8fa3` |
| `--art-gray-700` | `#4d5875` | `#ababba` |
| `--art-gray-800` | `#383853` | `#c7c7d1` |
| `--art-gray-900` | `#323251` | `#e3e3e8` |

主色预设（来自 `systemMainColor`）：
`#5D87FF`、`#B48DF3`、`#1D84FF`、`#60C041`、`#38C0FC`、`#F9901F`、`#FF80C8`。

> 默认主色 `#5D87FF` + 白字约 3.3:1。若项目要求 WCAG AA，按钮改用深色文字，或把主色换成
> `#3F6AE8`（约 4.7:1）；这是唯一允许偏离默认值的地方，需写进第 10 章。

### 2.2 间距（4px 基准）

| Token | 值 | 唯一用途 |
|---|---|---|
| `--space-1` | 4px | 图标与文字、紧凑内边距 |
| `--space-2` | 8px | 按钮内、标签间距 |
| `--space-3` | 12px | 表单行内、卡片间距 |
| `--space-4` | 16px | 默认内边距、gutter |
| `--space-5` | 20px | 卡片内边距、页面 padding |
| `--space-6` | 24px | 区块间距 |
| `--space-8` | 32px | 大区块 |
| `--space-10` | 40px | 页面留白 |

实际写法直接用 Tailwind 刻度：`p-1`=4、`p-2`=8、`p-3`=12、`p-4`=16、`p-5`=20、`p-6`=24、`p-8`=32、`p-10`=40。

固定间距（写死）：

> 注意：下表中的非 4px 偏移（如 `15px`、`13px`、`25px`）已封装在 `styles/core/` 与 `Art*` 组件内部，业务页面直接复用对应类名和组件，**禁止在业务代码里手写这些数值**。

| 位置 | 值 |
|---|---|
| 页面内容区左右留白 | `calc(100% - 40px)`，移动端 `calc(100% - 30px)` |
| `.page-content` padding | 20px |
| 卡片 padding | 20px（`p-5`） |
| 卡片之间 | 20px（`mb-5` / `ElRow :gutter="20"`） |
| 搜索栏 padding（组件内置） | `15px 20px 0` |
| 搜索栏与表格卡片 | 12px（`.art-table-card` 默认 `margin-top: 12px`；无搜索栏时改为 0） |
| 搜索栏按钮下边距 | 12px |
| 表格与工具栏（组件内置） | 10px |
| 分页与表格（组件内置） | 13px |
| 弹窗 body（`el-ui.scss` 内置） | `25px 0` |
| 菜单项 | 高 42px，左右 8px，底部 4px |

### 2.3 字体

| 用途 | 大小/字重 | Tailwind |
|---|---|---|
| 页面标题 | 20px / 500 | `text-xl font-medium` |
| 卡片标题 | 18px / 500 | `text-lg font-medium text-g-900` |
| 卡片副标题 | 14px / 400 | `text-sm text-g-600` |
| 正文 | 14px / 400 | `text-sm` 或默认 |
| 辅助文字 | 12px / 400 | `text-xs` |
| 指标数字 | 24–26px / 500–600 | `text-2xl font-medium` / `text-metric font-medium`（禁止写 `text-[26px]` 任意值） |
| 大标题 | 24px / 500 | `text-2xl font-medium` |

字体栈（Tailwind 默认 + 中文）：

```css
font-family:
  ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto,
  'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif;
```

行高：正文 1.5；标题 1.3；表格 1.4。

### 2.4 圆角

`--custom-radius` 默认 `0.75rem`（12px），运行时写到 `<html>`。

| 类/用途 | 计算 | 默认值 |
|---|---|---|
| `.art-card` | `calc(var(--custom-radius) + 4px)` | 16px |
| `.art-card-sm` | `calc(var(--custom-radius))` | 12px |
| `.art-card-xs` | `calc(var(--custom-radius) - 4px)` | 8px |
| `.art-table-card` / `.page-content` | `calc(var(--custom-radius)/2 + 2px)` | 8px |
| Element 控件 | `calc(var(--custom-radius)/3 + 2px)` | 6px |
| Element 小圆角 | `calc(var(--custom-radius)/3 + 4px)` | 8px |
| 弹窗 | `calc(var(--custom-radius)/1.2 + 2px)` | 12px |
| 菜单项 | 6px | 6px |
| 图标按钮 | 4px | 4px |

### 2.5 阴影

默认**边框模式**（`data-box-mode="border-mode"`）：卡片 1px 边框、无阴影。
可选**阴影模式**（`data-box-mode="shadow-mode"`）：

```css
/* 卡片 */
box-shadow: 0 1px 3px 0 rgba(0, 0, 0, 0.03), 0 1px 2px -1px rgba(0, 0, 0, 0.08);
/* 表格卡片 */
box-shadow: 0 0 4px 0 rgba(0, 0, 0, 0.04);
```

### 2.6 层级

| 层 | z-index |
|---|---|
| 顶栏 sticky | 50 |
| 移动端侧栏 | 300 |
| 页面全屏（`isFullPage`） | 2500 |
| NProgress | 2400 |
| 表格全屏 | 2300 |
| Element Plus 全局 | 3000（`ElConfigProvider :z-index="3000"`） |

### 2.7 动效

- 页面切换：`0.25s cubic-bezier(0.25, 0.1, 0.25, 1)`，位移 15px。
- hover/颜色：`0.2s`。
- 菜单展开：`0.26s cubic-bezier(0.4, 0, 0.2, 1)`。
- 数字滚动：1300–2000ms。
- 主题切换：View Transition 圆形扩散，切换后整页 reload。

### 2.8 断点

| 断点 | 行为 |
|---|---|
| ≤ 1400 | 顶栏隐藏系统名 |
| ≤ 1180 | `#app-main` 高 `100dvh`；分页按钮 28px；隐藏部分顶栏项 |
| ≤ 800 | 侧栏固定/抽屉；内容宽度 `calc(100% - 40px)` |
| ≤ 768 | 搜索栏 padding 16px；按钮纵向排列 |
| ≤ 640 | 内容宽度 `calc(100% - 30px)`；`art-full-height` 改 auto；分页换行；表格横向滚动 |
| ≤ 500 | 表单按钮靠右 |

---

## 3. tokens.css（直接复制）

```css
/* src/assets/styles/core/tokens.css */

:root {
  /* 主色：运行时由 setThemeColor() 覆盖 */
  --el-color-primary: #5d87ff;
  --el-color-primary-light-1: #6d93ff;
  --el-color-primary-light-2: #7d9fff;
  --el-color-primary-light-3: #8dabff;
  --el-color-primary-light-4: #9db7ff;
  --el-color-primary-light-5: #aec3ff;
  --el-color-primary-light-6: #becfff;
  --el-color-primary-light-7: #cedbff;
  --el-color-primary-light-8: #dee7ff;
  --el-color-primary-light-9: #eef3ff;
  --el-color-primary-dark-2: #4a6ccc;

  --main-color: var(--el-color-primary);
  --theme-color: var(--main-color);

  /* Tailwind 语义色（与 art-design-pro 的 @theme 对应）
     --art-primary 是静态强调色，不跟主题；主品牌色用 --theme-color */
  --art-primary: oklch(0.7 0.23 260);
  --art-secondary: oklch(0.72 0.19 231.6);

  /* 基础 */
  --art-color: #ffffff;
  --default-bg-color: #fafbfc;
  --default-box-color: #ffffff;
  --art-card-border: rgba(0, 0, 0, 0.08);
  --default-border: #e2e8ee;
  --default-border-dashed: #dbdfe9;
  --art-hover-color: #edeff0;
  --art-active-color: #f2f4f5;
  --art-el-active-color: #f2f4f5;

  /* 灰阶 */
  --art-gray-100: #f9fafb;
  --art-gray-200: #f2f4f5;
  --art-gray-300: #e6eaeb;
  --art-gray-400: #dbdfe1;
  --art-gray-500: #949eb7;
  --art-gray-600: #7987a1;
  --art-gray-700: #4d5875;
  --art-gray-800: #383853;
  --art-gray-900: #323251;

  /* Tailwind 语义色（与 tailwind.css 的 @theme 对应） */
  --art-success: oklch(0.78 0.17 166.1);
  --art-warning: oklch(0.78 0.14 75.5);
  --art-danger: oklch(0.68 0.22 25.3);
  --art-error: oklch(0.73 0.15 25.3);
  --art-info: oklch(0.58 0.03 254.1);

  /* Element Plus 状态色（与 el-light.scss 对应） */
  --el-color-success: #13deb9;
  --el-color-warning: #ffae1f;
  --el-color-danger: #ff4d4f;
  --el-color-error: #fa896b;

  /* 4px 间距刻度（对应 2.2） */
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;
  --space-8: 32px;
  --space-10: 40px;

  /* 字号扩展刻度（指标卡大数字） */
  --art-text-metric: 1.625rem; /* 26px (基于 html 16px) */

  /* 圆角与控件 */
  --custom-radius: 0.75rem; /* 12px */
  --el-component-custom-height: 36px;
  --el-component-size: var(--el-component-custom-height);
  --el-border-radius-base: calc(var(--custom-radius) / 3 + 2px);
  --el-border-radius-small: calc(var(--custom-radius) / 3 + 4px);
  --el-messagebox-border-radius: calc(var(--custom-radius) / 3 + 4px);
  --el-popover-border-radius: calc(var(--custom-radius) / 3 + 4px);

  /* 布局（有标签页时由 useAutoLayoutHeight() 在运行时覆写 --art-full-height） */
  --menu-width: 230px;
  --menu-collapsed-width: 64px;
  --header-height: 60px;
  --art-full-height: calc(100vh - var(--header-height));
}

html.dark {
  --art-color: #000000;
  --default-bg-color: #070707;
  --default-box-color: #161618;
  --art-card-border: rgba(255, 255, 255, 0.08);
  --default-border: rgba(255, 255, 255, 0.1);
  --default-border-dashed: #363843;
  --art-hover-color: #252530;
  --art-active-color: #202226;
  --art-el-active-color: #2e2e38;

  --art-gray-100: #110f0f;
  --art-gray-200: #17171c;
  --art-gray-300: #393946;
  --art-gray-400: #505062;
  --art-gray-500: #73738c;
  --art-gray-600: #8f8fa3;
  --art-gray-700: #ababba;
  --art-gray-800: #c7c7d1;
  --art-gray-900: #e3e3e8;
}
```

### 3.1 `tailwind.css`（`@theme` 与工具类映射，直接复制）

> 本 skill 的 `resources/styles/` 目录内置了**最小可运行样式底座**（无需外部仓库即可独立编译运行；若本地有 `art-design-pro-main` 源码，优先复制框架原文件并拆出 `tokens.css`）。

```css
/* src/assets/styles/core/tailwind.css */
@import "tailwindcss";

@custom-variant dark (&:where(.dark, .dark *));

@theme {
  --color-theme: var(--theme-color);
  --color-primary: var(--art-primary);
  --color-secondary: var(--art-secondary);
  --color-success: var(--art-success);
  --color-warning: var(--art-warning);
  --color-danger: var(--art-danger);
  --color-error: var(--art-error);
  --color-info: var(--art-info);

  --color-box: var(--default-box-color);
  --color-page: var(--default-bg-color);
  --color-hover-color: var(--art-hover-color);
  --color-active-color: var(--art-active-color);
  --color-el-active-color: var(--art-el-active-color);
  --color-hover: var(--art-hover-color);
  --color-active: var(--art-active-color);
  --color-border: var(--default-border);
  --color-card-border: var(--art-card-border);

  --color-g-100: var(--art-gray-100);
  --color-g-200: var(--art-gray-200);
  --color-g-300: var(--art-gray-300);
  --color-g-400: var(--art-gray-400);
  --color-g-500: var(--art-gray-500);
  --color-g-600: var(--art-gray-600);
  --color-g-700: var(--art-gray-700);
  --color-g-800: var(--art-gray-800);
  --color-g-900: var(--art-gray-900);

  --text-metric: var(--art-text-metric);
  --text-metric--line-height: 1.3;

  /* 与 art-design-pro 原生公式一致：默认 12px 时 xs=6px, sm=8px */
  --radius-custom-xs: calc(var(--custom-radius) / 2);
  --radius-custom-sm: calc(var(--custom-radius) / 2 + 2px);
  --radius-art-card: calc(var(--custom-radius) + 4px);
}

@layer utilities {
  .flex-c {
    display: flex;
    align-items: center;
  }

  .flex-b {
    display: flex;
    justify-content: space-between;
  }

  .flex-cc {
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .flex-cb {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .c-p {
    cursor: pointer;
  }

  .tad-200 {
    transition: all 0.2s;
  }

  .tad-300 {
    transition: all 0.3s;
  }

  .border-full-d {
    border: 1px solid var(--default-border);
  }

  .border-t-d {
    border-top: 1px solid var(--default-border);
  }

  .border-b-d {
    border-bottom: 1px solid var(--default-border);
  }

  .border-l-d {
    border-left: 1px solid var(--default-border);
  }

  .border-r-d {
    border-right: 1px solid var(--default-border);
  }
}
```

### 3.2 运行时切主色（直接复制）

```ts
// src/utils/theme.ts
export function setThemeColor(color: string) {
  const el = document.documentElement
  el.style.setProperty('--el-color-primary', color)
  // light-1..9 与 var(--default-box-color) 混合，亮色下为 #ffffff，暗色 html.dark 下自动变为 #161618，避免暗色模式泛白
  for (let i = 1; i <= 9; i++) {
    el.style.setProperty(
      `--el-color-primary-light-${i}`,
      `color-mix(in srgb, ${color} ${100 - i * 10}%, var(--default-box-color))`
    )
  }
  // dark-2 始终混黑（加深 20%），保持按下/激活态比主色更深
  el.style.setProperty(
    '--el-color-primary-dark-2',
    `color-mix(in srgb, ${color} 80%, #000000)`
  )
}

export function setCustomRadius(rem: number | string) {
  const clean = String(rem).replace(/rem$/i, '').trim()
  document.documentElement.style.setProperty('--custom-radius', `${clean}rem`)
}
```

---

## 4. 布局（尺寸写死）

```
┌──────────────┬────────────────────────────────────────────┐
│              │ Header 60px                                │
│  Sidebar     ├────────────────────────────────────────────┤
│  230px       │ Content                                    │
│  (64px 收起) │  width: calc(100% - 40px); margin: auto    │
│              │  page padding: 20px                        │
└──────────────┴────────────────────────────────────────────┘
```

| 项 | 值 |
|---|---|
| 侧栏展开 | 230px |
| 侧栏收起 | 64px |
| 双列菜单左列 | 64px（显示文字 80px） |
| 顶栏高度 | 60px |
| 内容区左右留白 | 40px（移动端 30px） |
| 页面 padding | 20px |
| 菜单项 | 42px 高，图标 20px，文字 14px，圆角 6px，左右 8px，底部 4px |
| 顶栏图标按钮 | 34×34px，图标 20px，圆角 4px |
| 顶栏搜索框 | 160×36px，圆角 8px，边框 `--art-gray-400`，文字 12px |
| 面包屑 | 14px，高 28px，颜色 `--art-gray-600` |
| 标签页（default） | 打开高 121px / 收起 75px；顶部偏移 106/60px |
| 标签页（card/google） | 打开 139px / 收起 95px；顶部偏移 122/78px |

### 4.1 `AppLayout.vue`（直接复制）

```vue
<template>
  <div class="app-layout">
    <aside class="app-sidebar" :class="{ 'is-collapsed': collapsed }">
      <slot name="sidebar" />
    </aside>

    <main class="app-main">
      <header class="app-header">
        <slot name="header" />
      </header>
      <section class="app-content">
        <slot />
      </section>
    </main>
  </div>
</template>

<script setup lang="ts">
const collapsed = defineModel<boolean>('collapsed', { default: false })
</script>

<style scoped>
.app-layout {
  display: flex;
  width: 100%;
  min-height: 100vh;
  background: var(--default-bg-color);
}

.app-sidebar {
  flex-shrink: 0;
  width: var(--menu-width);
  height: 100vh;
  overflow: hidden;
  border-right: 1px solid var(--art-card-border);
  transition: width 0.25s;
}

.app-sidebar.is-collapsed {
  width: var(--menu-collapsed-width);
}

.app-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  height: 100vh;
  overflow: auto;
}

.app-header {
  position: sticky;
  top: 0;
  z-index: 50;
  flex-shrink: 0;
  height: var(--header-height);
  background: var(--default-bg-color);
}

.app-content {
  flex: 1;
  box-sizing: border-box;
  width: calc(100% - 40px);
  margin: 0 auto;
}

@media (width <= 800px) {
  .app-sidebar {
    position: fixed;
    top: 0;
    left: 0;
    z-index: 300;
    height: 100dvh;
  }

  .app-main {
    width: 100%;
    height: auto;
    overflow: visible;
  }
}

@media (width <= 640px) {
  .app-content {
    width: calc(100% - 30px);
  }
}
</style>
```

> 有标签页时，内容区高度不是简单的 `100vh - 60px`，还要减去标签页高度。直接复制
> `src/hooks/core/useLayoutHeight.ts`，用 `useAutoLayoutHeight()` 写 `--art-full-height`；
> 本文的 `calc(100vh - var(--header-height))` 只是没有标签页时的兜底。

---

## 5. 基础样式（直接复制）

```scss
/* src/assets/styles/core/app.scss */

.page-content {
  position: relative;
  box-sizing: border-box;
  padding: 20px;
  overflow: hidden;
  background: var(--default-box-color);
  border: 1px solid var(--art-card-border);
  border-radius: calc(var(--custom-radius) / 2 + 2px) !important;
}

.art-card,
.art-card-sm,
.art-card-xs {
  background: var(--default-box-color);
  border: 1px solid var(--art-card-border);
}

.art-card {
  border-radius: calc(var(--custom-radius) + 4px) !important;
}

.art-card-sm {
  border-radius: var(--custom-radius) !important;
}

.art-card-xs {
  border-radius: calc(var(--custom-radius) - 4px) !important;
}

/* 盒子模式：边框 / 阴影 */
[data-box-mode='border-mode'] {
  .art-card,
  .art-card-sm,
  .art-card-xs,
  .art-table-card,
  .page-content {
    border: 1px solid var(--art-card-border);
    box-shadow: none;
  }
}

[data-box-mode='shadow-mode'] {
  .art-card,
  .art-card-sm,
  .art-card-xs,
  .page-content {
    border: none;
    box-shadow:
      0 1px 3px 0 rgba(0, 0, 0, 0.03),
      0 1px 2px -1px rgba(0, 0, 0, 0.08);
  }

  .art-table-card {
    border: none;
    box-shadow: 0 0 4px 0 rgba(0, 0, 0, 0.04);
  }
}

.art-card-header {
  display: flex;
  justify-content: space-between;
  padding-right: 24px;
  padding-bottom: 4px;

  .title h4 {
    font-size: 18px;
    font-weight: 500;
    color: var(--art-gray-900);
  }

  .title p {
    margin-top: 4px;
    font-size: 14px;
    color: var(--art-gray-600);
  }

  .title span {
    margin-left: 8px;
    font-weight: 500;
  }
}

.art-table-card {
  display: flex;
  flex: 1;
  flex-direction: column;
  margin-top: 12px;
  border-radius: calc(var(--custom-radius) / 2 + 2px) !important;

  .el-card__body {
    height: 100%;
    overflow: hidden;
  }
}

.art-full-height {
  display: flex;
  flex-direction: column;
  height: var(--art-full-height);
}

.page-title {
  margin: 20px 0;
  font-size: 20px;
  font-weight: 500;
  color: var(--art-gray-900);
}

.page-title:first-child {
  margin-top: 0;
}

/* 语言切换下拉 */
.langDropDownStyle {
  .is-selected {
    background-color: var(--art-el-active-color) !important;
  }

  .lang-btn-item {
    .el-dropdown-menu__item {
      padding-left: 13px !important;
      padding-right: 6px !important;
      margin-bottom: 3px !important;
    }

    &:last-child {
      .el-dropdown-menu__item {
        margin-bottom: 0 !important;
      }
    }

    .menu-txt {
      min-width: 60px;
      display: block;
    }

    i {
      font-size: 10px;
      margin-left: 10px;
    }
  }
}

/* 徽章：菜单圆点与文字徽章（与 art-design-pro 一致） */
.art-badge {
  position: absolute;
  top: 0;
  right: 20px;
  bottom: 0;
  width: 6px;
  height: 6px;
  margin: auto;
  background: #ff3860;
  border-radius: 50%;
  animation: breathe 1.5s ease-in-out infinite;

  &.art-badge-horizontal {
    right: 0;
  }

  &.art-badge-mixed {
    right: 0;
  }

  &.art-badge-dual {
    right: 5px;
    top: 5px;
    bottom: auto;
  }
}

.art-text-badge {
  position: absolute;
  top: 0;
  right: 12px;
  bottom: 0;
  min-width: 20px;
  height: 18px;
  line-height: 17px;
  padding: 0 5px;
  margin: auto;
  font-size: 10px;
  color: #fff;
  text-align: center;
  background: #fd4e4e;
  border-radius: 4px;
}

@keyframes breathe {
  0% {
    opacity: 0.7;
    transform: scale(1);
  }

  50% {
    opacity: 1;
    transform: scale(1.1);
  }

  100% {
    opacity: 0.7;
    transform: scale(1);
  }
}

/* 元素全屏（ArtTable 全屏） */
.el-full-screen {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  width: 100vw !important;
  height: 100% !important;
  z-index: 2300;
  margin-top: 0;
  padding: 15px;
  box-sizing: border-box;
  background-color: var(--default-box-color);
  display: flex;
  flex-direction: column;
}

/* 修复老机型 loading 定位问题 */
.art-loading-fix {
  position: fixed !important;
  top: 0 !important;
  left: 0 !important;
  right: 0 !important;
  bottom: 0 !important;
  width: 100vw !important;
  height: 100vh !important;
  display: flex !important;
  align-items: center !important;
  justify-content: center !important;
}

.art-loading-fix .el-loading-spinner {
  position: static !important;
  top: auto !important;
  left: auto !important;
  transform: none !important;
}

/* 色弱模式 */
.color-weak {
  filter: invert(80%);
  -webkit-filter: invert(80%);
}

/* 顶部进度条 */
#nprogress .bar {
  z-index: 2400;
  background-color: color-mix(in srgb, var(--theme-color) 70%, white);
}

#nprogress .peg {
  box-shadow:
    0 0 10px var(--theme-color),
    0 0 5px var(--theme-color) !important;
}

#nprogress .spinner-icon {
  border-top-color: var(--theme-color) !important;
  border-left-color: var(--theme-color) !important;
}

/* 滚动条 */
::-webkit-scrollbar {
  width: 8px;
  height: 0;
}

::-webkit-scrollbar-track {
  background: var(--art-gray-200);
}

::-webkit-scrollbar-thumb {
  background: var(--art-gray-400);
  border-radius: 4px;
}

html.dark ::-webkit-scrollbar-track {
  background: var(--default-bg-color);
}

html.dark ::-webkit-scrollbar-thumb {
  background: var(--art-gray-300);
}

@media (max-width: 640px) {
  .art-full-height {
    height: auto;
  }
}
```

### 5.1 Element Plus 尺寸覆盖（直接复制）

> 这是最小集：覆盖控件高度、弹窗、分页（含 ≤1180 的 28px）、日期范围、标签等高频项。
> 若要与 art-design-pro 逐像素一致，直接复制框架的 `src/assets/styles/core/el-ui.scss`（约 519 行）。

```scss
/* src/assets/styles/core/el-ui.scss */
:root {
  --el-font-weight-primary: 400 !important;
  --el-component-custom-height: 36px !important;
  --el-component-size: var(--el-component-custom-height) !important;
  --el-border-radius-base: calc(var(--custom-radius) / 3 + 2px) !important;
  --el-border-radius-small: calc(var(--custom-radius) / 3 + 4px) !important;
  --el-messagebox-border-radius: calc(var(--custom-radius) / 3 + 4px) !important;
  --el-popover-border-radius: calc(var(--custom-radius) / 3 + 4px) !important;
}

.el-form-item__label {
  height: var(--el-component-custom-height) !important;
  line-height: var(--el-component-custom-height) !important;
}

.el-button--default {
  height: var(--el-component-custom-height) !important;
}

.el-dialog {
  border-radius: calc(var(--custom-radius) / 1.2 + 2px) !important;
  overflow: hidden;
}

.el-dialog__header .el-dialog__title {
  font-size: 16px;
}

.el-dialog__body {
  position: relative;
  padding: 25px 0 !important;
}

.el-button.el-button--text {
  padding: 0 !important;
  background-color: transparent !important;

  span {
    margin-left: 0 !important;
  }
}

.el-date-range-picker {
  --el-datepicker-inrange-bg-color: var(--art-gray-200) !important;
}

.el-pagination--default {
  --el-pagination-button-width: 32px !important;
  --el-pagination-button-height: var(--el-pagination-button-width) !important;

  .el-select--default .el-select__wrapper {
    min-height: var(--el-pagination-button-width) !important;
  }

  .el-pagination__jump .el-input {
    height: var(--el-pagination-button-width) !important;
  }

  @media (max-width: 1180px) {
    --el-pagination-button-width: 28px !important;
  }
}

.el-pager li {
  padding: 0 10px !important;
}

.el-pagination.is-background .btn-next,
.el-pagination.is-background .btn-prev,
.el-pagination.is-background .el-pager li {
  border-radius: 6px;
}

.el-tag {
  font-weight: 500;
  transition: all 0s !important;

  &.el-tag--default {
    height: 26px !important;
  }
}
```

---

## 6. 组件规范（写死）

### 6.1 页面容器

| 场景 | 写法 |
|---|---|
| 普通内容页 | `<div class="page-content">…</div>` |
| 列表页（整屏） | `<div class="art-full-height">` + 搜索栏 + `ElCard.art-table-card` |
| 仪表盘 | 无外层卡片；`ElRow :gutter="20"` + 各模块 `art-card` |
| 整屏页（定价/异常） | 路由 `meta.isFullPage: true`，不加 `.page-content` |

### 6.2 卡片

```vue
<!-- 标准卡片：padding 20，圆角 16 -->
<div class="art-card p-5">
  <div class="art-card-header">
    <div class="title">
      <h4>卡片标题</h4>
      <p>卡片副标题</p>
    </div>
    <div>操作区</div>
  </div>
  内容
</div>

<!-- 中卡：圆角 12 -->
<div class="art-card-sm p-5">…</div>

<!-- 小卡：圆角 8，搜索栏/右键菜单用 -->
<div class="art-card-xs p-4">…</div>
```

**禁止**自己写 `background: #fff; border-radius: 8px` 的卡片。

### 6.3 按钮

| 类型 | 规格 |
|---|---|
| 默认按钮 | 高 36px，圆角 6px，字号 14px；水平内边距用 Element Plus 默认，不单独改 |
| 主按钮 | `type="primary"`，背景 `--theme-color`，白字 |
| 成功/警告/危险 | `type="success/warning/danger"` |
| 文字按钮 | `text`，无边框 |
| 图标按钮 | 34×34px，图标 20px，圆角 4px，hover 背景 `--art-hover-color` |
| 表格行内按钮 | 32×32px，圆角 6px，右边距 10px，背景 `color-mix(theme 12%, transparent)` |

```vue
<ElButton>取消</ElButton>
<ElButton type="primary">保存</ElButton>
<ElButton type="danger" plain>删除</ElButton>

<!-- 表格行内：直接复制 ArtButtonTable 或用同样的 class -->
<div class="inline-flex items-center justify-center min-w-8 h-8 px-2.5 mr-2.5 text-sm cursor-pointer rounded-md bg-theme/12 text-theme">
  <ArtSvgIcon icon="ri:add-fill" />
</div>
```

### 6.4 表格

固定结构：

```vue
<div class="art-full-height">
  <SearchBar … />
  <ElCard class="art-table-card">
    <ArtTableHeader … />
    <ArtTable … />
  </ElCard>
</div>
```

规格：

| 项 | 值 |
|---|---|
| 表格与工具栏距离 | 10px |
| 表头高度 | 44px |
| 行高 | 由 `size` 控制（default/small/large），默认 `default`；不要单独写死 48px |
| 表头背景 | `--default-box-color`；开启表头背景时 `--el-fill-color-lighter` |
| 表头文字 | 14px，`--art-gray-600`，字重 500 |
| 单元格文字 | 14px，`--art-gray-900` |
| 边框 | 默认无竖线；`isBorder` 时 1px `--default-border` |
| 斑马纹 | 默认关；开启时 `--el-fill-color-lighter` |
| 空态 | `ElEmpty :image-size="120"`，垂直居中 |
| 分页 | 右对齐，上边距 13px，每页 20/50/100 |
| 分页按钮 | 32×32px，圆角 6px，选中背景 `--theme-color`，白字 |

列顺序固定：`selection` → `index/globalIndex` → 业务列 → `operation`（`fixed="right"`，2 个按钮宽 `120px`，3 个按钮宽 `160px`，超过 3 个操作用 `ArtButtonMore` 收拢并保持 `120–140px`）。

```ts
const columns = [
  { type: 'selection', width: 50 },
  { type: 'globalIndex', label: '序号', width: 60 },
  { prop: 'name', label: '名称', minWidth: 160 },
  { prop: 'status', label: '状态', useSlot: true },
  { prop: 'operation', label: '操作', width: 120, fixed: 'right', useSlot: true }
]
```

> 如果你不用框架，复制 `ArtTable` + `ArtTableHeader` + `useTable`，不要自己重写一套。

### 6.5 搜索栏

| 项 | 值 |
|---|---|
| 容器 | `.art-search-bar.art-card-xs` |
| padding | `15px 20px 0` |
| label 宽度 | 70px |
| 每项 span | 6（一行 4 项） |
| gutter | 12 |
| 按钮 | 重置（默认）+ 搜索（primary），右对齐，下边距 12px |
| 收起 | 只显示前 `floor(24 / span) - 1` 项，给按钮留一格 |
| 移动端 | padding 16px，按钮纵向居中 |

```vue
<ArtSearchBar
  v-model="searchForm"
  :items="searchItems"
  :span="6"
  :gutter="12"
  label-width="70px"
  @search="onSearch"
  @reset="onReset"
/>
```

schema 写死规则：

```ts
const searchItems = [
  { label: '用户名', key: 'userName', type: 'input', props: { placeholder: '请输入用户名', clearable: true } },
  { label: '状态', key: 'status', type: 'select', props: { placeholder: '请选择', options: statusOptions } },
  { label: '性别', key: 'gender', type: 'radiogroup', props: { options: genderOptions } },
  // 日期范围：type 只选控件，子类型放 props
  { label: '创建时间', key: 'daterange', type: 'datetime', props: { type: 'daterange', valueFormat: 'YYYY-MM-DD' } }
]
```

- `options` 必须在 `props` 内。
- 日期范围必须 `type: 'datetime'` + `props.type: 'daterange'`。
- 内置按钮不校验；需要校验时 `ref.validate()`。

### 6.6 表单

| 项 | 值 |
|---|---|
| 容器 | `section` padding `16px 16px 0`（或 `.page-content` padding `20px`） |
| label 宽度 | 70px（短标签/弹窗）/ 100px（长标签/独立表单页），禁止写 80/90px 等魔法数字 |
| 每项 span | 6（四列紧凑）或 12（两列标准表单/弹窗）或 24（单列长文本） |
| gutter | 12（紧凑/弹窗）或 20（两列独立表单页） |
| 控件高度 | 36px |
| 按钮 | 右对齐，重置 + 提交，间距 8px |
| 校验 | 必填项 `trigger: 'blur'`，提交前 `await formRef.validate()` |

```vue
<ArtForm
  ref="formRef"
  v-model="formData"
  :items="formItems"
  :rules="rules"
  :span="12"
  :gutter="12"
  label-width="70px"
  @submit="handleSubmit"
  @reset="handleReset"
/>
```

### 6.7 弹窗

| 场景 | 宽度 |
|---|---|
| 普通表单（2–4 字段） | `30%` |
| 权限/树/中等内容 | `520px` |
| 日历/中等表单 | `600px` |
| 菜单/复杂表单 | `860px` |

固定属性：

```vue
<ElDialog v-model="visible" title="标题" width="30%" align-center>
  <ArtForm
    ref="formRef"
    v-model="form"
    :items="formItems"
    :rules="rules"
    :span="12"
    :gutter="12"
    label-width="70px"
    :show-submit="false"
    :show-reset="false"
  />
  <template #footer>
    <div class="flex justify-end gap-2">
      <ElButton @click="visible = false">取消</ElButton>
      <ElButton type="primary" @click="submit">提交</ElButton>
    </div>
  </template>
</ElDialog>
```

- 标题 16px。
- body padding `25px 0`。
- 圆角 12px。
- 危险操作二次确认，确认按钮 `type="danger"`。
- 弹窗关闭时重置表单；编辑时 `watch(visible)` 回填。

### 6.8 标签 / 徽章 / 空态

```vue
<ElTag type="success">在线</ElTag>
<ElTag type="info">离线</ElTag>
<ElTag type="warning">异常</ElTag>
<ElTag type="danger">注销</ElTag>

<!-- 空态 -->
<ElEmpty :image-size="120" description="暂无数据" />

<!-- 徽章：父级需要 position: relative（菜单项本身已是 relative） -->
<div class="relative inline-flex h-8 items-center pr-6">
  <span>消息</span>
  <span class="art-text-badge">12</span>
</div>

<div class="relative inline-flex h-8 items-center pr-6">
  <span>通知</span>
  <span class="art-badge"></span>
</div>
```

状态色映射固定：在线 `success`、离线 `info`、异常 `warning`、注销/失败 `danger`。

### 6.9 指标卡 / 图表卡

```vue
<!-- 指标卡：140px 高，padding 20，图标 48×48 -->
<div class="art-card relative flex flex-col justify-center h-35 px-5 mb-5">
  <span class="text-g-700 text-sm">总访问次数</span>
  <span class="text-metric font-medium mt-2">9,120</span>
  <div class="flex-c mt-1">
    <span class="text-xs text-g-600">较上周</span>
    <span class="ml-1 text-xs font-semibold text-success">+20%</span>
  </div>
  <div class="absolute top-0 bottom-0 right-5 m-auto size-12.5 rounded-xl flex-cc bg-theme/10">
    <ArtSvgIcon icon="ri:pie-chart-line" class="text-xl text-theme" />
  </div>
</div>

<!-- 图表卡：328px 高，padding 20 -->
<div class="art-card h-82 p-5 mb-5 overflow-hidden">
  <div class="art-card-header">
    <div class="title"><h4>热门产品</h4></div>
  </div>
  <ArtLineChart height="18rem" :data="data" :x-axis-data="labels" />
</div>
```

图表统一用 `ArtLineChart / ArtBarChart / ArtRingChart / ArtRadarChart / ArtScatterChart /
ArtKLineChart / ArtDualBarCompareChart / ArtMapChart`，颜色来自 CSS 变量。

### 6.10 图标

- 字符串：`ri:*`（Remix Icon）。
- 组件：`<ArtSvgIcon icon="ri:user-line" class="text-xl text-theme" />`
- 尺寸用 `text-sm/base/lg/xl/2xl`，颜色用 `text-g-*` / `text-theme`。
- 图标按钮必须有 `aria-label`。
- 内网项目启用 Iconify 离线集合，避免 `api.iconify.design` 不可用。

---

## 7. 页面模板（直接复制）

### 7.1 标准列表页

```vue
<template>
  <div class="art-full-height">
    <UserSearch v-model="searchForm" @search="handleSearch" @reset="resetSearchParams" />

    <ElCard class="art-table-card">
      <ArtTableHeader
        v-model:columns="columnChecks"
        v-model:showSearchBar="showSearchBar"
        :loading="loading"
        @refresh="refreshData"
      >
        <template #left>
          <ElSpace wrap>
            <ElButton type="primary" @click="openAdd">新增</ElButton>
          </ElSpace>
        </template>
      </ArtTableHeader>

      <ArtTable
        :loading="loading"
        :data="data"
        :columns="columns"
        :pagination="pagination"
        @selection-change="onSelectionChange"
        @pagination:size-change="handleSizeChange"
        @pagination:current-change="handleCurrentChange"
      />
    </ElCard>

    <UserDialog v-model="dialogVisible" :type="dialogType" :data="currentRow" @success="onSaved" />
  </div>
</template>

<script setup lang="ts">
import { useTable } from '@/hooks/core/useTable'
import UserSearch from './modules/user-search.vue'
import UserDialog from './modules/user-dialog.vue'

const {
  columns, columnChecks, data, loading, pagination,
  getData, replaceSearchParams, resetSearchParams,
  handleSizeChange, handleCurrentChange,
  refreshData, refreshCreate, refreshUpdate, refreshRemove
} = useTable({
  core: {
    apiFn: fetchList,
    apiParams: { current: 1, size: 20 },
    columnsFactory: () => [
      { type: 'selection', width: 50 },
      { type: 'globalIndex', label: '序号', width: 60 },
      { prop: 'name', label: '名称', minWidth: 160 },
      { prop: 'status', label: '状态', useSlot: true },
      { prop: 'operation', label: '操作', width: 120, fixed: 'right', useSlot: true }
    ]
  }
})

const handleSearch = (params: Record<string, any>) => {
  replaceSearchParams(params)
  getData() // 回第 1 页，跳过缓存
}
</script>
```

刷新规则固定：

| 动作 | 调用 |
|---|---|
| 新增成功 | `refreshCreate()` |
| 编辑成功 | `refreshUpdate()` |
| 删除成功 | `refreshRemove()` |
| 手动刷新 | `refreshData()` |
| 只改当前条件缓存 | `refreshSoft()` |

### 7.2 表单页

> 超过 3 个字段优先使用 `ArtForm`；仅当只有 ≤3 个字段或存在极端非标联动布局时才手写 `ElForm`。

```vue
<template>
  <div class="page-content">
    <h1 class="page-title">新建用户</h1>
    <ArtForm
      ref="formRef"
      v-model="form"
      :items="formItems"
      :rules="rules"
      :span="12"
      :gutter="20"
      label-width="100px"
      :show-submit="false"
      :show-reset="false"
    />
    <div class="flex justify-end gap-2">
      <ElButton @click="reset">重置</ElButton>
      <ElButton type="primary" @click="submit">提交</ElButton>
    </div>
  </div>
</template>

<script setup lang="ts">
const formRef = ref()
const form = ref({ name: '', phone: '', role: '', remark: '' })

const formItems = computed(() => [
  { key: 'name', label: '用户名', type: 'input', props: { placeholder: '请输入用户名' } },
  { key: 'phone', label: '手机号', type: 'input', props: { placeholder: '请输入手机号' } },
  { key: 'role', label: '角色', type: 'select', props: { options: [{ label: '管理员', value: 'admin' }] } },
  { key: 'remark', label: '备注', type: 'input', span: 24, props: { type: 'textarea', rows: 4 } }
])

const reset = () => formRef.value?.reset()
const submit = async () => {
  await formRef.value?.validate()
}
</script>
```

### 7.3 详情页

```vue
<template>
  <div class="page-content">
    <h1 class="page-title">用户详情</h1>
    <ElDescriptions :column="2" border>
      <ElDescriptionsItem label="用户名">张三</ElDescriptionsItem>
      <ElDescriptionsItem label="手机号">13800000000</ElDescriptionsItem>
      <ElDescriptionsItem label="状态">
        <ElTag type="success">在线</ElTag>
      </ElDescriptionsItem>
      <ElDescriptionsItem label="创建时间">2026-01-01 10:00:00</ElDescriptionsItem>
    </ElDescriptions>
  </div>
</template>
```

### 7.4 仪表盘

```vue
<template>
  <div>
    <ElRow :gutter="20">
      <ElCol v-for="item in stats" :key="item.label" :xs="24" :sm="12" :md="6">
        <div class="art-card relative flex flex-col justify-center h-35 px-5 mb-5">
          <span class="text-g-700 text-sm">{{ item.label }}</span>
          <span class="text-metric font-medium mt-2">{{ item.value }}</span>
          <span class="text-xs mt-1" :class="item.up ? 'text-success' : 'text-danger'">
            {{ item.change }}
          </span>
        </div>
      </ElCol>
    </ElRow>

    <ElRow :gutter="20">
      <ElCol :xs="24" :lg="16">
        <div class="art-card h-82 p-5 mb-5">
          <div class="art-card-header"><div class="title"><h4>趋势</h4></div></div>
          <ArtLineChart height="18rem" :data="trend" :x-axis-data="labels" />
        </div>
      </ElCol>
      <ElCol :xs="24" :lg="8">
        <div class="art-card h-82 p-5 mb-5">
          <div class="art-card-header"><div class="title"><h4>占比</h4></div></div>
          <ArtRingChart height="18rem" :data="pie" />
        </div>
      </ElCol>
    </ElRow>
  </div>
</template>
```

### 7.5 登录页

- **满屏沉浸背景**：未登录时 `main.login` 为 `position: relative; isolation: isolate; min-height: 100dvh` 的满屏舞台；`<ServerArt :dark="dark" />` 以本地 `src/assets/isles/day.webp`（昼）与 `src/assets/isles/night.webp`（夜）原画渲染满屏场景，昼夜切换与动效由 `ServerArt.vue` + `src/isles.ts` 实现，插画色板集中在 `src/assets/isles/palette.ts`；`dark` 与 `html.dark` 同步。
- **背景起伏与视差**：`isles.ts` 在 Canvas2D 中叠加日间高空象牙色飞鸟、树下与画面下部飘落旋转的花瓣、增强且分层的底部流云，夜间加强星芒闪烁、屋前/侧边/晶石萤火、窗灯呼吸与开场流星；云雾带缓慢起伏并随鼠标轻微视差移动。文字区（含椭圆暗晕）与登录卡片固定，不参与视差；`prefers-reduced-motion: reduce` 时停止动画并隐藏流星（保留静态画面与开场可见鸟群），页面隐藏（`visibilitychange`）时暂停绘制。
- **透明顶栏**：未登录时 `.app-header` 加 `.login-topbar`，透明绝对定位叠在场景上（`z-index: 3`）；左上仅保留品牌图标 + FarHaven（远栖）字标，隐藏“开发工作站”分割线与文案；右上保留 36px 半透明圆形主题按钮（毛玻璃底、细高光描边、焦点环）。品牌 `RouterLink` 在两种状态下均使用 `.brand-link`（`line-height: 1`）与 `min-w-0`；已登录仅加 `text-g-900`（不加 `text-lg`），透明顶栏仅未登录生效；操作、认证与退出逻辑不变。
- **遮罩与文案层次**：`main.login::before` 取 `--login-scrim`：昼间为左侧椭圆径向藏蓝遮罩 + 弱横向渐变（x50% 后渐弱、x68% 归零）+ 顶部 0–136px 渐隐，文案区约 65% 等效暗度，底部左侧降至约 0.28–0.40，露出下方浮岛云海；夜间维持轻量横向遮罩，并将顶部 0–60px 加强至 0.60→0.52、60–128px 平滑归零，保护左上品牌与主题按钮。`<1024px` 主遮罩改用 `--login-scrim-narrow`，并同样叠加 0.60→0.52@60px→0@128px 的顶部保护层，只影响顶栏附近。另有 `.login-copy::before` 无边界椭圆暗色渐变：`.login-copy` 设 `isolation: isolate`，伪元素 `z-index: 0`、`pointer-events: none`，文案子项 `position: relative; z-index: 1`（无负层级）；昼间核心约 0.19–0.20、夜间约 0.50，向四周缓慢淡出，竖屏纵向略收紧以少压暗小屋方向，窄屏同样生效，保证昼夜与浅色图过渡到夜间时标语范围清晰（设计目标 ≥4.5:1）。
- **桌面布局**：`.login-stage` 最大宽 1240px，两侧内缩 `clamp(144px, 16vw, 240px)`（1410 宽约 8vw），两栏错落：左栏中心约 y=45%，右栏卡片顶边约 y=50.5%（1410×937 约 y=473）。左侧大标题固定两行「带着 Claude 逃离原生家庭，」「去远方安家。」，中文用 `Songti SC` / 思源宋体 / 宋体衬线、600 字重，字号取 `--login-slogan-size`（桌面 `clamp(34px, 3.4vw, 50px)`），行高 1.38，字距 0.02em；`Claude` 用 Georgia italic；第二行取淡金色。标题下间隔 24px 放两行副文案「每一座岛屿，都是一个独立的 Docker 容器。」「每个 Claude，都拥有自己的世界。」，字号取 `--login-lead-size`，不加其他装饰或英文小字。
- **登录卡片**：`.login-card.art-card` 在右栏，宽约 390px（列宽 `clamp(360px, 28vw, 390px)`），最小高 300px、内边距 32px，复用 16px 圆角；桌面顶边取 `clamp(88px, 50.5dvh, calc(100dvh - 300px - 32px))`，横屏平板底边余量 24px，短屏自动上提。昼间为高不透明暖白玻璃（`rgba(255, 250, 241, 0.93)`），夜间为墨蓝玻璃（`rgba(10, 18, 42, 0.82)`），带高光描边、投影与 `backdrop-filter`。卡片只保留「登录工作站」、管理员密钥、36px 全宽输入框、全宽登录按钮与居中 SSH 提示，不再重复副标题；输入框边界与焦点环清晰，按钮常态白字蓝底约 4.7:1，禁用态保持明显蓝色底与高对比文字。
- **窄屏与横屏**：`<1024px` 改为单列，顶栏下方依次排 slogan 与表单，标题可在 `Claude` 后换行，`≤639px` 且 `max-height: 640px` 时隐藏副文案。单列竖屏且高度 ≥650px 时，文案与卡片占同一网格单元，卡片顶边为 `calc(51dvh - 顶部留白)`（约 51dvh），在文案与小屋之间留出空间；375×667 / 375×812 首屏完整显示。手机极短屏（`≤639px` 且 `max-height: 500px`，如 375×460）顶部留白 76px、底部 16px，卡片内边距 20px 并收紧标题/标签/按钮/提示间距，登录按钮留在首屏。`640–1023px` 横屏与桌面同构：文案中心约 45dvh、卡片顶边约 50.5dvh 且最小高 300px、自动上提；`640–767px` 窄横屏左右 16px、栏间距 16px、右栏 280px、卡片左右内边距 16px，标题 22px、副文案 12px。`max-height: 480px` 切紧凑排布（卡片上下 20px）；`max-height: 400px` 时顶部 68px、卡片 `margin-top: 0`、底部 12px，667×375 / 740×360 / 844×390 均完整显示。`≥1024px` 且 `max-height: 560px` 的矮横屏压缩纵向间距；桌面卡片底边余量 32px，与 stage 底部留白一致，900×640 / 768×576 / 1024×600 无多余滚动。`main` 只设 `min-height`，错误撑高时页面自然纵向滚动。

---

## 8. 交互与状态（写死）

| 状态 | 规则 |
|---|---|
| Loading | 表格用 `v-loading`，遮罩背景 `--default-box-color`；按钮 `loading` 时禁止重复提交 |
| Empty | `ElEmpty :image-size="120"`，文案“暂无数据”；搜索无结果给“清空筛选” |
| Error | 页面级 `ElResult`；局部 `ElAlert`；表单错误挂字段下方 |
| Disabled | EP 默认透明度；保留 `aria-disabled` |
| Focus | 保留 `:focus-visible` 焦点环；禁止全局 `outline: none` |
| 二次确认 | 删除/注销用 `ElMessageBox.confirm`，确认按钮 `type: 'warning'` 或 `danger` |
| 成功提示 | `ElMessage.success`，1.5–2s |
| 失败提示 | 拦截器统一 `ElMessage.error`；业务不要重复弹 |
| 分页 | 删除当前页最后一条自动回上一页 |

---

## 9. 暗色模式与响应式

### 9.1 暗色

- `<html class="dark">` 触发。
- 只重定义变量（见 3.0），不写两套 DOM。
- 暗色变量由 `el-dark.scss` 通过 Sass 引入 `element-plus/theme-chalk/src/dark/css-vars.scss`；
  不要再单独引入预编译的 `dark/css-vars.css`，否则它的 `html.dark` 会覆盖 `el-light.scss` 的主色配置。
- 卡片背景跟随 `--default-box-color`；EP 卡片需覆盖：
  `html.dark .el-card { --el-card-bg-color: var(--default-box-color); }`
- 图片/插画在暗色下检查对比度；必要时换图，不用滤镜硬压。
- 主色切换后，ECharts 需要重新初始化才能换色（整页 reload 或重建组件）。

### 9.2 响应式

| 断点 | 必须做的 |
|---|---|
| 1400 | 顶栏系统名显示/隐藏 |
| 1180 | 分页按钮 28px；隐藏非核心顶栏项 |
| 800 | 侧栏改抽屉；内容区宽度 `calc(100% - 40px)` |
| 768 | 搜索栏 padding 16px；按钮纵向 |
| 640 | 内容宽度 `calc(100% - 30px)`；表格横向滚动；分页换行；`art-full-height` auto |
| 500 | 表单按钮靠右 |

移动端表格：允许横向滚动，不要强行卡片化；操作列 `fixed="right"` 保留。

---

## 10. 项目差异（只写这一章）

> 以下内容按项目填写；上面的 token、尺寸、组件规则不要改。

### 10.1 项目信息

| 项 | 值 |
|---|---|
| 项目名 | FarHaven（远栖）Web |
| 是否使用 art-design-pro | 否，采用独立样式底座 |
| 主色 | --theme-color |
| 暗色 | 开启 |
| 容器宽度 | max-w-6xl |
| 圆角 | 0.75rem |

### 10.2 新增的共享组件

| 组件 | 路径 | 用途 | 是否已迁移 |
|---|---|---|---|
| App | src/App.vue | 登录、主题与会话；顶栏总高 60px，品牌图标与 favicon 共用 `docs/assets/farhaven.png`。两种状态均使用 `.brand-link`（`min-w-0`、`line-height: 1`），已登录仅加 `text-g-900`（无 `text-lg`）；未登录 `.login-topbar` 透明叠场景（`z-index: 3`），仅留左上品牌与右上 36px 圆形主题按钮。`main.login` 含 `<ServerArt :dark="dark" />` 与 `.login-stage`：桌面最大宽 1240px、两侧约 8vw，左文案中心约 45dvh + 椭圆文案暗晕，右卡片顶边约 50.5dvh、底边余量 32px；昼间径向+弱横向遮罩放松底部左侧，夜间轻遮罩且顶部 0.60→0.52@60px→0@128px；`<1024px` 单列，竖屏 ≥650px 时卡片顶边约 51dvh，375×460 极短屏紧凑且按钮留在首屏；`640–1023px` 横屏纵坐标同桌面、底边余量 24px，`640–767px` 窄横屏左右 16px/间距 16px/右栏 280px/卡片左右 16px（标题 22px、副文案 12px），≤480px 紧凑、≤400px 顶部 68px/卡片 margin-top 0/底部 12px；字号全部读 `--login-*` 排版变量 | 新增 |
| ServerArt | src/ServerArt.vue | 登录页满屏昼夜浮岛背景：接收 `dark`，取本地 `src/assets/isles/day.webp` / `night.webp` 原画；由 `src/isles.ts` 驱动昼夜切换与 Canvas2D 局部动效，颜色取自 `src/assets/isles/palette.ts`；绝对定位铺满 `main.login`，不占文档流 | 新增 |
| Workspace | src/Workspace.vue | 实例卡片与管理弹窗；就绪实例主按钮进入工作台 | 新增 |
| Workbench | src/Workbench.vue | 全宽三区 IDE 工作台外壳（`#/workbench/<实例名>`）：左侧可折叠拖拽会话栏、中央 AI 对话主区、右侧/底部可停靠拖拽 Keep-Alive 辅助面板（文件/Git/预览/终端）；终端按需挂载节省 WS 槽位；`<1024px` 与 `visualViewport <= 540px` 退化为单区切换 + 会话抽屉 | 新增 |
| WorkbenchDock | src/workbench/WorkbenchDock.vue | 可停靠（右侧/底部）的 Keep-Alive 辅助面板宿主，托管 `FilesPane`、`GitPane`、`PreviewPane`、`TerminalPane` | 新增 |
| FilesPane | src/project/FilesPane.vue | 多级可折叠项目文件树（懒加载、过滤筛选、新建/重命名/删除弹窗）+ 嵌入多标签 `CodeEditor` | 升级 |
| FileTreeItem | src/project/FileTreeItem.vue | 递归文件树节点组件（动态缩进、脏状态圆点、行内快捷操作） | 新增 |
| CodeEditor | src/project/CodeEditor.vue | 基于 CodeMirror 6 的多标签代码编辑器（最多 12 标签、自动换行、查找替换、SHA-256 冲突弹窗与独立脏状态注册） | 升级 |
| CodeMirrorSurface | src/project/codemirror/CodeMirrorSurface.vue | CodeMirror 6 编辑器封装（Compartment 语言/只读/换行切换、搜索面板、Ctrl/Cmd+S） | 新增 |
| CodeMirrorTheme | src/project/codemirror/theme.ts | 纯 CSS 变量驱动的 CodeMirror 6 亮/暗主题，跟随 `html.dark` 自动切换 | 新增 |
| GitPane | src/project/GitPane.vue | 仓库状态、全部暂存/取消暂存、差异预览、提交说明框（Ctrl/Cmd+Enter）与阶段二 `git_commit` 兼容提示 | 升级 |
| PreviewPane | src/project/PreviewPane.vue | 项目文件与实例内开发服务的静态预览 | 新增 |
| TerminalPane | src/TerminalPane.vue | 基于 `@xterm/xterm` + `@xterm/addon-fit` 的终端：槽位 1..4（当前槽号按实例存 sessionStorage）、辅助键行、退避重连、接管/退出/断线状态、结束确认 | 新增 |
| ChatPane | src/ChatPane.vue | AI 对话工作区：消费共享 `useChatStream`，集成平滑弹簧跟随、长回复停在开头、空状态快捷引导、底部审批坞/队列条/输入框 | 升级 |
| ChatSessionSidebar | src/chat/ChatSessionSidebar.vue | 左侧会话管理栏（筛选、新建、重命名、清空、删除与状态/重连控制），窄屏以抽屉形式展示 | 新增 |
| ChatTurnView | src/chat/ChatTurnView.vue | 按轮次（Turn）组织的对话视图，整合用户气泡、思考块、活动折叠条与助手 Markdown 输出 | 新增 |
| ChatActivityFold | src/chat/ChatActivityFold.vue | 阶段化工具分组（探索/修改/命令）与自动折叠条；运行中限高 6 项，回复开始后自动折成单行摘要 | 新增 |
| ChatReasoningBlock | src/chat/ChatReasoningBlock.vue | 模型思考过程折叠块（流式自动展开，结束后收起为单行摘要，为阶段二预留） | 新增 |
| ChatPermissionDock | src/chat/ChatPermissionDock.vue | 输入框上方悬浮审批坞：多请求队列点切换、120s 实时倒计时、滚动上翻自动折行与 `Alt+Enter`/`Alt+Backspace` 快捷键 | 新增 |
| ChatQueueStrip | src/chat/ChatQueueStrip.vue | 回复期间的待发送消息队列条（支持上移、下移、放回编辑与移除） | 新增 |
| ChatComposer | src/chat/ChatComposer.vue | 增强输入器：`@文件` 补全、`/` 工作台命令、`↑/↓` 历史回溯、大段粘贴折叠片段、发送/排队/停止单按钮态与双击 Esc 中止 | 新增 |
| ToolEvent | src/ToolEvent.vue | 工具请求的完整参数、一次性批准或拒绝、折叠结果和执行状态；具备结构化预览时默认折叠原始 JSON，文件路径支持点击打开 | 升级 |
| MessageContent | src/content/MessageContent.vue | 块级缓存与流式尾段防抖的 Markdown 排版（配合 `commitStreamedText` 与 `splitMarkdownBlocks`） | 升级 |
| CodeBlock | src/content/CodeBlock.vue | 代码高亮、差异增删统计、复制与折叠，长行局部横向滚动 | 新增 |
| DataBlock | src/content/DataBlock.vue | 只读卡片、指标、进度、表格和柱状图；可查看源码，不支持的内容回退为代码 | 新增 |
| 终端协议 | src/terminal-protocol.ts | 终端帧校验、同源 WS 地址、输入帧分片（<64KiB、按字素切分）、尺寸与槽位夹取、退避计算 | 新增 |
| 终端配色 | src/terminal/palette.ts | xterm 亮/暗主题（画布不解析 CSS 变量，颜色与 2.1 token 对齐） | 新增 |

> 新增依赖：`@xterm/xterm@^6.0.0`、`@xterm/addon-fit@^0.11.0`、`markdown-it`、`highlight.js`、`@codemirror/state`、`@codemirror/view`、`@codemirror/commands`、`@codemirror/language`、`@codemirror/search`、`@lezer/highlight`、`@codemirror/lang-*`（不引入新的 UI 库）。

### 10.3 新增的 token

| Token | 值 | 用途 |
|---|---|---|
| 终端配色（非 CSS 变量） | 见 `src/terminal/palette.ts` | 亮色：背景 `--default-box-color` `#ffffff`、前景 `--art-gray-900` `#323251`、光标 `--theme-color` `#5d87ff`；暗色：背景 `#161618`、前景 `#e3e3e8`、光标 `#8dabff`；ANSI 16 色取可读的 GitHub Light/Dark 色板。xterm 画布无法解析 CSS 变量，故固定为模块内常量，随 `html.dark` 切换。 |
| 登录页遮罩、文案暗晕与透明顶栏 | 昼：`--login-scrim`（左侧椭圆径向 0.62→0.52@52%→0@100% + 横向 0.32→0.18@50%→0@68% + 顶部 0–136px 渐隐）、`--login-scrim-narrow`（纵向 0.64→0.66→0.60@42%→0@94%）、`--login-copy-aura`（径向 0.20 核心→0.19@72%→0@100%）、`--login-slogan-ink: #fff7e8`、`--login-slogan-gold: #ffe1a6`、`--login-lead-ink: rgba(255, 244, 226, 0.93)`、`--login-title-shadow` / `--login-lead-shadow` / `--login-topbar-shadow`、`--login-topbar-ink: #fff7e8`、`--login-toggle-bg: rgba(9, 24, 56, 0.34)` / hover `0.5` / border `rgba(255, 255, 255, 0.42)` / ink `#fffaf0` / focus `rgba(255, 225, 166, 0.92)`。暗：`--login-scrim`（0.46→0.28@40%→0@68%，顶部 0.60→0.52@60px→0@128px）、`--login-scrim-narrow`（0.38→0.24@46%→0@92% + 顶部 0.60→0.52@60px→0@128px 保护层）、`--login-copy-aura`（径向 0.52→0.50@72%→0@100%，文案范围约 0.5）、`--login-slogan-ink: #fbf5e7`、`--login-slogan-gold: #f4d38e`、`--login-lead-ink: rgba(244, 238, 225, 0.94)`、阴影加深、`--login-toggle-bg: rgba(12, 20, 46, 0.42)` / border `rgba(198, 212, 255, 0.34)` / ink `#f8f4e8`（完整值见 `tokens.css`） | 未登录场景的遮罩、暖白/淡金文案、椭圆文案暗晕、柔文字阴影、顶栏字色与圆形主题按钮；日间文案区约 65% 等效遮罩、底部左侧放松到约 0.28–0.40，夜间椭圆约 0.5；夜间顶部 60px 保护左上品牌与右上按钮，不影响下方区域；保证昼夜与过渡时标语范围 ≥4.5:1。 |
| 登录页响应式排版 | `--login-slogan-size`（桌面 `clamp(34px, 3.4vw, 50px)`；`<1024px` `clamp(28px, 5.2vw, 38px)`；`640–1023px` 横屏 `clamp(27px, 3.5vw, 32px)`；`640–767px` 窄横屏 22px；矮横屏桌面 34px；`≤639px` 且高 ≤500px 为 26px）；`--login-lead-size`（桌面 `clamp(15px, 1.2vw, 17px)`；窄屏 14/15px；`640–1023px` 横屏与矮横屏 13px；`640–767px` 窄横屏 12px）；`--login-title-size: 20px`；`--login-label-size: 14px`；`--login-note-size: 12px`（错误与 SSH 提示） | 字号只在 `tokens.css` 定义及断点覆写，`App.vue` 统一读取 `var(--login-*-size)`，避免字号散落；文案纵坐标计算复用 `--login-slogan-size` / `--login-lead-size`。 |
| 登录页玻璃卡片 | 亮色：`--login-card-bg: rgba(255, 250, 241, 0.93)`；`--login-card-border: rgba(255, 255, 255, 0.84)`；`--login-card-shadow: 0 28px 72px rgba(8, 26, 62, 0.32), 0 10px 28px rgba(8, 25, 58, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.94)`；`--login-card-ink: #1f2b4a`；`--login-card-muted: #4d5a78`；`--login-error-text: #b42318`。暗色：`--login-card-bg: rgba(10, 18, 42, 0.82)`；`--login-card-border: rgba(180, 198, 255, 0.22)`；`--login-card-shadow: 0 28px 72px rgba(0, 0, 0, 0.52), 0 10px 28px rgba(14, 24, 68, 0.42), inset 0 1px 0 rgba(255, 255, 255, 0.12)`；`--login-card-ink: #f5f2e8`；`--login-card-muted: #b9c3de`；`--login-error-text: #ffb4b4`。共用：`--login-card-backdrop: blur(20px) saturate(125%)`（`src/assets/styles/core/tokens.css`） | 右侧登录卡片：昼间高不透明暖白玻璃、夜间墨蓝玻璃，含高光描边、柔和投影与标题/提示/错误文字对比度。 |
| 登录页表单控件 | 亮色：`--login-field-bg: rgba(255, 255, 255, 0.78)`；`--login-field-border: rgba(31, 43, 74, 0.24)`；`--login-field-border-hover: rgba(63, 106, 232, 0.6)`；`--login-field-placeholder: #55627f`；`--login-focus-border: #3f6ae8`；`--login-focus-ring: rgba(63, 106, 232, 0.24)`。暗色：`--login-field-bg: rgba(5, 10, 26, 0.5)`；`--login-field-border: rgba(190, 208, 255, 0.28)`；`--login-field-border-hover: rgba(154, 179, 255, 0.7)`；`--login-field-placeholder: #a6b2cf`；`--login-focus-border: #a8beff`；`--login-focus-ring: rgba(141, 171, 255, 0.28)`（`src/assets/styles/core/tokens.css`） | 管理员密钥输入框底色、1px 边界、悬停/聚焦边界与 4px 外焦点环；昼夜分别适配暖白/墨蓝玻璃。 |
| 登录页主按钮 | 亮/暗共用：`--login-submit-bg: #3f6ae8`；`--login-submit-bg-hover: #355ed9`；`--login-submit-bg-active: #2b4fc0`；`--login-submit-text: #ffffff`。亮色：`--login-submit-shadow: 0 12px 24px rgba(63, 106, 232, 0.28)`；`--login-submit-disabled-bg: rgba(63, 106, 232, 0.26)`；`--login-submit-disabled-border: rgba(63, 106, 232, 0.48)`；`--login-submit-disabled-text: #1c2f6d`。暗色：`--login-submit-shadow: 0 12px 24px rgba(0, 0, 0, 0.36)`；`--login-submit-disabled-bg: rgba(124, 158, 255, 0.3)`；`--login-submit-disabled-border: rgba(156, 184, 255, 0.5)`；`--login-submit-disabled-text: #f0f4ff`（`src/assets/styles/core/tokens.css`） | 登录按钮常态、悬停、按下及加载禁用态；启用态白字对主蓝约 4.7:1，默认禁用态保持明显蓝色底与高对比深/浅文字，并关闭 `.is-loading` 遮罩避免文字发灰。 |
| 登录页背景资源（非 CSS token） | `src/assets/isles/day.webp`、`src/assets/isles/night.webp`（2560×1440 本地 WebP 原画） | 由 `ServerArt.vue` 按 `dark` 选用并实现昼夜切换与场景动效；不进入 `src/assets/styles/core/tokens.css`。 |
| 登录页插画色板与引擎（非 CSS token） | `src/assets/isles/palette.ts`（`FALLBACK_BG`、`GLOW_STOPS`、`CLOUD_TINTS`、星月/流星/飞鸟/花瓣色；备用底色见同目录 `palette.css`）；`src/isles.ts`（Canvas2D 昼夜场景与局部动效引擎，由 `ServerArt.vue` 调用） | 仅服务登录页背景：插画颜色集中在 `palette.ts` 并随昼夜取用，不写入全局 design token。 |

### 10.4 已知技术债

| 位置 | 问题 | 计划 | 截止 |
|---|---|---|---|
| 无 | — | — | — |

### 10.5 变更记录

| 日期 | 变更 | 影响范围 |
|---|---|---|
| 2026-11-20 | 初始化设计系统 | 全站 |
| 2026-12-19 | 新增工作台（终端/对话视图、槽位终端、辅助键行、退避重连与接管保护），就绪实例卡主按钮改为“进入工作台”，`#/workbench/<实例名>` 路由按需加载、当前槽位刷新恢复、`visualViewport.height` 软键盘适配与暗亮/375·768·1280 适配 | Workspace、Workbench、TerminalPane、ChatPane（对话子代理）、App、main.ts、package.json |
| 2026-12-19 | 对话区按需加载内容渲染组件；助手回复用文章排版，用户保留气泡，代码和数据块复用主题变量 | ChatPane、MessageContent、CodeBlock、DataBlock |
| 2026-12-19 | 在对话标题处管理会话，输入区选择问答或工具模式；审批卡与助手正文分开渲染 | ChatPane、ConversationMenu、ToolEvent |
| 2026-12-19 | 项目视图共用工作台导航，支持从目录进入 Git、从差异打开文件和从编辑器预览 | Workbench、FilesPane、CodeEditor、GitPane、PreviewPane |
| 2026-12-19 | 品牌升级为 FarHaven（远栖）：全站可见文案与页面标题替换，新增同源品牌图标，顶栏品牌图标与 favicon 共用 `docs/assets/farhaven.png`；终端槽位键、环境变量、历史目录与 `goldcage` 内部标识保持不变 | App、ServerArt、Workbench、ConversationMenu、index.html、tokens.css、server 启动文案与 service 描述 |
| 2026-12-19 | 登录页定为昼夜浮岛原画沉浸布局：背景取本地 `src/assets/isles/day.webp` / `night.webp`，昼夜切换与动效由 `ServerArt.vue` 实现；未登录时透明顶栏叠在满屏场景上（左品牌、右 36px 圆形主题按钮），左侧双行 slogan（Georgia italic + 宋体衬线）与两行副文案，右侧约 390px 暖白/墨蓝玻璃卡片；昼间左侧藏蓝遮罩约 65% 至 x68% 归零、夜间较轻；`<1024px` 单列、`768–1023px` 紧凑横屏与矮横屏不压字，登录后界面与认证逻辑不变；同步更新 7.5 与第 10 章登录页说明 | App、tokens.css、DESIGN.md 7.5/10 章 |
| 2026-12-19 | 登录页对比度与响应式收尾：`.login-copy` 增 `isolation: isolate` 与无边界椭圆暗晕（夜约 0.5、昼约 0.2）；日间主遮罩改径向 + 弱横向并放松底部左侧；顶栏 `z-index` 10→3；新增 `--login-slogan-size` 等响应式排版变量集中字号；横屏平板改用桌面纵坐标并保留 844×390 紧凑排布；单列竖屏 ≥650px 卡片顶边 51dvh，375×460 极短屏紧凑；已登录 `brand-link` 不附加 `min-w-0`；文档登记 `palette.ts` / `isles.ts` | App、tokens.css、DESIGN.md 7.5/10 章 |
| 2026-12-19 | 登录页最终微调：`brand-link` 两态统一 `min-w-0` 与 `line-height: 1`，已登录不再加 `text-lg`；卡片底边余量对齐 stage（桌面 32px、横屏平板 24px）；横屏平板断点 768→640，新增 640–767 窄横屏（左右/间距 16px、右栏 280px、标题 22px、副文案 12px、卡片左右 16px）与 ≤400px 超矮横屏（顶部 68px、卡片上边距 0、底部 12px），覆盖 667×375、740×360、844×390；夜间顶部遮罩 60px 内加强至 0.60→0.52 并在 128px 归零，狭屏叠加同款顶部保护层 | App、tokens.css、DESIGN.md 7.5/10 章 |
| 2026-12-19 | 品牌图标更换为夜色浮岛插画：重生成 `docs/assets/farhaven.png`（512×512 圆角透明底）与 `docs/assets/farhaven.ico`（256/128/64/48/32/16），提亮浮岛主体、加深夜空并强化窗灯/灯笼/水晶辉光以提升小尺寸对比度；重建 Web 面板后顶栏品牌图标、favicon、项目主页与 macOS 启动器图标同步更新 | docs/assets/farhaven.png、docs/assets/farhaven.ico、web/dist |
| 2026-12-20 | 工作台阶段一全面升级（复用 OpenChamber 流式引擎与交互架构，适配 Art Design Pro 设计体系）：升级全宽三区 IDE 布局（左会话栏 + 中央对话 + 右/底可停靠辅助面板）；引入 50ms 帧合并、自动退避重连、块级缓存 Markdown、弹簧平滑滚动与长回复停在开头、阶段化工具折叠、悬浮审批坞（含快捷键与倒计时）、排队消息与 `@文件`/`/` 命令输入框；文件面板升级为多级树 + CodeMirror 6 多标签编辑器，Git 面板新增全部暂存/取消暂存与提交框；`App.vue` 退出确认改用 `ElDialog` | Workbench、WorkbenchDock、ChatPane、chat/*、ToolEvent、MessageContent、markdown、FilesPane、FileTreeItem、CodeEditor、codemirror/*、GitPane、App |
| 2026-12-20 | 工作台阶段二前后端联调升级：`goldcage-protocol`/`server`/`agent` 新增 `thinking` 思考流、`auto_read` 只读工具免审（仅 `Read`/`Glob`/`Grep`）、富结构化工具历史持久化与 60 KiB 渐进降级、`done.usage` 用量遥测、多段回复 `\n\n` 拼接修复及加固 `git_commit`（无钩子/无 GPG 签名/过滤器拦截/回退作者）；前端接入「只读免审」开关、思考流、历史 Diff/输出回放、耗时与 Token 展示以及短哈希提交提示 | crates/protocol、crates/server、crates/agent、chat-protocol、useChatStream、ChatComposer、ChatTurnView、useGitPane |

---

## 11. 不用框架时复制什么

1. **最小可运行样式底座（无外部仓库时，直接从本 skill 复制）**：
   把本 skill 目录下的 `resources/styles/` 整体复制到项目的 `src/assets/styles/`（内含独立可编译的 `tokens.css`、`tailwind.css`、`app.scss`、`el-ui.scss`、`el-light.scss`、`el-dark.scss`、`dark.scss`、`reset.scss`、`mixin.scss`、`router-transition.scss`、`theme-change.scss`、`theme-animation.scss` 及 `index.scss`）。若本地有 `art-design-pro-main` 源码，也可直接复制原框架的 `src/assets/styles/` 并拆出 `tokens.css`。
2. **高阶组件（若本地有 `art-design-pro-main` 源码，按需复制，变量名/类名/组件名都不用改）**：

| 复制 | 源路径 | 目标 |
|---|---|---|
| 样式核心 | `<skill>/resources/styles/core/` 或 `src/assets/styles/core/` | `src/assets/styles/core/` |
| 样式入口 | `<skill>/resources/styles/index.scss` 或 `src/assets/styles/index.scss` | `src/assets/styles/index.scss` |
| 表格 | `src/components/core/tables/art-table/` | `src/components/core/tables/` |
| 表格头 | `src/components/core/tables/art-table-header/` | 同上 |
| 表单 | `src/components/core/forms/art-form/` | `src/components/core/forms/` |
| 搜索栏 | `src/components/core/forms/art-search-bar/` | 同上 |
| 行内按钮 | `src/components/core/forms/art-button-table/` | 同上 |
| 更多按钮 | `src/components/core/forms/art-button-more/` | 同上 |
| 图标 | `src/components/core/base/art-svg-icon/` | `src/components/core/base/` |
| 表格 hook | `src/hooks/core/useTable.ts`、`useTableColumns.ts`、`useTableHeight.ts` | `src/hooks/core/` |
| 布局高度 | `src/hooks/core/useLayoutHeight.ts` | `src/hooks/core/` |
| 表格工具 | `src/utils/table/` | `src/utils/table/` |
| 表单工具 | `src/utils/form/` | `src/utils/form/` |
| 表格 store | `src/store/modules/table.ts` | `src/store/modules/` |
| 枚举 | `src/enums/` | `src/enums/` |
| 类型 | `src/types/` | `src/types/` |
| UI 工具 | `src/utils/ui/` | `src/utils/ui/` |
| 国际化 | `src/locales/`（ArtForm/ArtSearchBar 依赖） | `src/locales/` |

复制后必须：

1. 在 `vite.config.ts` 配好 `@`、`@styles`、`@imgs` 别名。
2. 在 `main.ts` 按 1.4 的顺序引入样式。
3. 在 `src/assets/styles/core/tailwind.css` 保留 `@theme` 映射。
4. 跑 `pnpm dev`，确认没有缺失依赖；`ArtForm` 依赖 `vue-i18n`，`ArtTable` 依赖 `vue-draggable-plus`、`ohash`。
5. 把 `DESIGN.md` 复制到项目根目录，按第 10 章记录差异。

---

## 12. 验收清单

- [ ] 技术栈与第 1.1 节一致，没有第二个 UI 库。
- [ ] `tokens.css` 已引入，变量名与本文一致。
- [ ] 页面使用 `.page-content` 或 `.art-full-height`，没有自写页面容器。
- [ ] 卡片使用 `.art-card` / `.art-card-sm` / `.art-card-xs`。
- [ ] 表格使用 `ArtTable` + `ArtTableHeader`，列顺序符合 6.4。
- [ ] 搜索栏使用 `ArtSearchBar`，padding/label/span 符合 6.5。
- [ ] 表单 label 70/100，控件 36px，按钮右对齐。
- [ ] 弹窗宽度符合 6.7，body padding 25px 0。
- [ ] 颜色/间距/圆角均为变量或 4px 刻度。
- [ ] 暗色模式变量成对，页面正常。
- [ ] 375 / 768 / 1280 三档正常。
- [ ] `npm run design:check` 通过或分数不低于基线。
- [ ] 新增组件/token 已写入第 10 章。

---

## 13. 禁止事项

1. 禁止 React / Angular / 第二个 UI 库。
2. 禁止改 `--theme-color`、`--default-bg-color`、`--art-gray-*` 等变量名。
3. 禁止自创 `.card`、`.panel`、`.box` 替代 `.art-card*`。
4. 禁止页面里写 `#fff`、`rgb()`、`13px`、`z-index: 9999`。
5. 禁止用 `!important` 修样式；先查选择器层级。
6. 禁止复制一份 `ArtTable` 改名成 `MyTable`。
7. 禁止用 `:deep()` 大面积改组件库内部样式。
8. 禁止暗色模式写两套模板。
9. 禁止新增 5/7/9/13/15px 间距。
10. 禁止把业务字段写进基础组件。

---

## 14. FarHaven 工作台演进：React 19 + OpenChamber 设计系统（2026-12）

> 本章覆盖旧版第 0/13 节中关于 Vue / Element Plus 的栈约束，作为 FarHaven 工作台的当前唯一实现标准。

- **技术栈**：React 19 + Vite 7 + TypeScript + Tailwind CSS 4 + Zustand + Radix UI + `@remixicon/react` + `cmdk` + `sonner` + CodeMirror 6 + xterm.js。
- **主题与色彩系统**（`src/styles/openchamber.css` + `src/lib/theme/`）：
  - 内置 4 套家族 × 明暗 8 套主题：`openchamber`（默认暖纸白 `#fdfcfa` / 暖墨黑 `#120f0e` + 陶土橙 `#b35017` / `#da7c47`）、`vitesse`、`tokyonight`、`linear`。
  - 统一语义变量：`--surface-*`、`--primary-*`、`--interactive-*`、`--status-*`、`--chat-*`、`--markdown-*`、`--tools-*`、`--syntax-*`，以及 `--oc-elevation-{button,raised,floating}`、`--oc-edge-*`、`--oc-motion-*`、`--text-*`。
  - 无外部 CDN 字体请求，严格遵循 `default-src 'self'` CSP 策略。
- **流畅度引擎**（`src/chat/engine/`）：
  - `transcriptWindow.ts`（3 屏构建 / 6 屏回收）、`transcriptIdleBuild.ts`（4ms 空闲时间片）、`transcriptAnchor.ts`（滚动锚定）、`rowHeightMemory.ts`（4000 条 LRU 行高记忆）、`heightMotion.ts`（临界阻尼弹簧高度过渡）、`follow-glide.ts`（弹簧跟随）与 `stream-text-commit.ts`（块级流式提交）。
- **多 CLI 统一接入**（`src/chat-protocol.ts` + `src/components/chat/`）：
  - 原生对接 `claude`（Claude Code）、`codex`（Codex CLI）、`antigravity`（`agy`）、`opencode`（OpenCode），通过 `providers` 探测实时显示可用状态、版本与能力位。
