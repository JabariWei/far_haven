#!/usr/bin/env node
/**
 * audit-design.mjs — 零依赖的前端设计系统漂移审计
 *
 * 用法：
 *   node scripts/audit-design.mjs [rootOrFiles...]
 *   node scripts/audit-design.mjs . --json
 *   node scripts/audit-design.mjs . --json --out .design-audit.baseline.json
 *   node scripts/audit-design.mjs . --check          # 超阈值退出码 1
 *   node scripts/audit-design.mjs src/views/a.vue --check
 *   node scripts/audit-design.mjs . --config .designrc.json
 *
 * 退出码：0 正常；1 --check 未通过；2 参数/文件错误。
 */

import fs from 'node:fs'
import path from 'node:path'

const IGNORE_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.output',
  '.svelte-kit',
  'coverage',
  '.turbo',
  '.cache',
  '.parcel-cache',
  'vendor',
  '.venv',
  'venv',
  '__pycache__'
])

const IGNORE_FILE_RE =
  /(\.min\.(js|css)$|\.map$|\.d\.ts$|lock\.(json|yaml|yml)$|package-lock\.json$|pnpm-lock\.yaml$|audit-design\.mjs$)/i

const SCAN_EXT = new Set([
  '.vue',
  '.tsx',
  '.jsx',
  '.ts',
  '.js',
  '.mjs',
  '.cjs',
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.html',
  '.htm',
  '.svelte',
  '.astro',
  '.php',
  '.blade.php'
])

/**
 * 设计系统基础设施文件（允许出现原始值与底层覆盖，不计入业务违规）：
 * - tokens/theme/variables 等命名文件
 * - styles/core|custom 与 components/core
 * - framework 的 config 与 hooks/core（主题预设、图表配色等）
 */
const INFRA_RE =
  /(^|\/)(tokens?|design-tokens?|theme|variables?|palette|colors?|bridge|base)\.(css|scss|sass|less|ts|js)$|(^|\/)(styles?|assets\/styles)\/(core|custom|global|base|theme|tokens?)\/|(^|\/)config\/|(^|\/)hooks\/core\/|(^|\/)components\/core\/|(^|\/)(tailwind|postcss|vite|uno)\.config\.|\.designrc\.json$|(^|\/)components\.d\.ts$/i

const CORE_COMPONENT_RE = /(^|\/)components\/core\//i

const DUPLICATE_ROLES =
  /(button|btn|card|panel|modal|dialog|drawer|table|grid|form|input|select|picker|tag|badge|empty|skeleton|search|toolbar|header|footer|pagination|layout|page|container|wrapper|avatar|icon)/i

/** 页面私有模块目录（如 src/views/system/user/modules/user-dialog.vue）：其中的 *search/*dialog/*drawer/*form 不算跨目录重复基础组件 */
const PAGE_PRIVATE_MODULE_RE = /(^|\/)views\/.+\/modules\//i
const PAGE_PRIVATE_ALLOWED_ROLES = /^(?:.+[-_])?(search|dialog|drawer|form|detail|edit|filter)$/i

/** 非生产业务目录（示例页、演示页、文档、单测）：不计入业务违规与重复组件 */
const NON_PRODUCT_DIR_RE =
  /(^|\/)(examples?|demos?|docs?|stories|__tests__|tests?|specs?|playground|fixtures?|mocks?)\//i

const ARBITRARY_RE =
  /\b(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|gap-x|gap-y|space-x|space-y|w|h|size|min-w|max-w|min-h|max-h|text|rounded|leading|tracking|z|top|right|bottom|left|inset|inset-x|inset-y|bg|border|ring)-\[([^\]]+)\]/g

/** Tailwind 默认调色板类（绕开了 text-g-* / bg-theme / text-success 等设计系统语义 token） */
const TW_PALETTE_RE =
  /\b(?:[a-z-]+:)*(?:bg|text|border|ring|fill|stroke|from|via|to|divide|outline|accent|caret|decoration)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)(?:\/\d+)?\b/g

/** CSS 声明中的非 4px 刻度间距检查（业务文件禁止手写 5/7/9/11/13/15/17/19/21/23/25px 等散乱间距） */
const CSS_SPACING_DECL_RE =
  /(?:^|[;{]\s*)(?:padding|margin|gap|row-gap|column-gap)(?:-(?:top|right|bottom|left|inline|block))?\s*:\s*([^;}\n"<]+)/gm

const ALLOWED_PX_SPACING = new Set([
  0, 1, 2, 4, 6, 8, 10, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 72, 80, 96, 120, 128
])

/** 将注释内容替换为空格（保留换行符），既消除注释造成的假阳性，又保证行号 100% 准确。 */
function stripCommentsKeepLines(src) {
  return src.replace(
    /<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|(?<!:)\/\/[^\n]*/g,
    (m) => m.replace(/[^\n]/g, ' ')
  )
}

/** 判断一个 Tailwind 任意值是否真的绕开了刻度。var()/calc()/env()/theme() 视为合理。 */
function isDriftingArbitrary(value) {
  const v = value.trim()
  if (/^(var|calc|env|theme)\(/.test(v)) return false
  // 百分比/视口单位/fr 是布局意图，不是刻度漂移
  if (/^-?\d*\.?\d+(%|vw|vh|dvw|dvh|svw|svh|fr|ch|ex)$/.test(v)) return false
  return /^(#|rgb|hsl|oklch|oklab)/.test(v) || /^-?\d*\.?\d+(px|rem|em)?$/.test(v)
}

/** 精确统计任意值（含 Tailwind 任意值与 CSS 非 4px 刻度间距），并返回前几个样例。 */
function collectArbitrary(content, maxSamples = 3) {
  const samples = []
  let count = 0
  const re = new RegExp(ARBITRARY_RE.source, 'g')
  let m
  while ((m = re.exec(content)) !== null) {
    if (!isDriftingArbitrary(m[1])) continue
    count++
    if (samples.length < maxSamples) {
      samples.push({ line: lineOf(content, m.index), text: m[0].slice(0, 80) })
    }
    if (m.index === re.lastIndex) re.lastIndex++
  }

  // 检查 CSS 块中的非标间距（如 padding: 13px 15px）
  const cssRe = new RegExp(CSS_SPACING_DECL_RE.source, 'gm')
  while ((m = cssRe.exec(content)) !== null) {
    const declVal = m[1]
    if (declVal.includes('var(') || declVal.includes('calc(')) continue
    const pxMatches = [...declVal.matchAll(/(?<![\w-])(\d+(?:\.\d+)?)px\b/g)]
    const badPx = pxMatches.filter((pm) => {
      const num = Number(pm[1])
      return !ALLOWED_PX_SPACING.has(num) && num % 4 !== 0
    })
    if (badPx.length > 0) {
      count += badPx.length
      if (samples.length < maxSamples) {
        samples.push({
          line: lineOf(content, m.index),
          text: m[0].replace(/^[;{]\s*/, '').trim().slice(0, 80)
        })
      }
    }
  }

  return { count, samples }
}

/**
 * 匹配 3/4/6/8 位 Hex 颜色，排除 url(#id)、href="#anchor"、to="#hash" 以及 5/7 位 commit hash。
 */
const HEX_RE =
  /(?<![\w-]|url\(\s*|href\s*=\s*["']|to\s*=\s*["'])#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g

/**
 * 匹配 rgb/rgba/hsl/hsla/oklch/oklab/lch/lab/hwb 颜色函数。
 */
const COLOR_FN_RE = /\b(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb)\(\s*([^)]*)\)/g

function collectHardcodedColors(content, maxSamples = 3) {
  const samples = []
  let count = 0

  const hex = collect(HEX_RE, content, maxSamples)
  count += hex.count
  samples.push(...hex.samples)

  const fnRe = new RegExp(COLOR_FN_RE.source, 'g')
  let m
  while ((m = fnRe.exec(content)) !== null) {
    // 若颜色函数内部使用了 CSS 变量（如 rgba(var(--art-primary), 0.2)），视为合规 token 用法
    if (m[1].includes('var(--')) continue
    count++
    if (samples.length < maxSamples) {
      samples.push({ line: lineOf(content, m.index), text: m[0].slice(0, 80) })
    }
  }

  const tw = collect(TW_PALETTE_RE, content, maxSamples)
  count += tw.count
  for (const s of tw.samples) {
    if (samples.length < maxSamples) samples.push(s)
  }

  return { count, samples: samples.slice(0, maxSamples) }
}

const IMPORTANT_RE = /!important/g
const VAR_RE = /var\(\s*--[a-zA-Z0-9-_]+/g
const RADIUS_RE = /border-radius\s*:\s*([^;}\n]+)/g
const FONT_SIZE_RE = /font-size\s*:\s*([^;}\n]+)/g
const Z_INDEX_RE = /z-index\s*:\s*(-?\d+)/g
const Z_ARBITRARY_RE = /\bz-\[(\d+)\]/g
const DARK_UTIL_RE = /\bdark:[a-z0-9-]+/g
const PREFERS_DARK_RE = /prefers-color-scheme\s*:\s*dark/g
/** 只匹配静态 style="..."，不误伤 Vue 的 :style="..." 或 v-bind:style="..." */
const STATIC_INLINE_STYLE_RE = /(?<![:\w-])style\s*=\s*["'][^"']+["']/g
const JSX_INLINE_STYLE_RE = /\bstyle\s*=\s*\{\{/g

/** Art Design Pro 组件契约违规检查（在业务页面/非 core 组件中检查；使用 (?=[\s/>]) 避免误伤 <el-table-column>） */
const RAW_EL_TABLE_RE = /<(?:ElTable|el-table)(?=[\s/>])/g
const EP_ICONS_IMPORT_RE = /from\s+['"]@element-plus\/icons-vue['"]/g
const CUSTOM_CARD_CLASS_RE = /^\s*\.(?:card|panel|box)\s*\{/gm

function collectComponentViolations(content, rel, maxSamples = 3) {
  if (CORE_COMPONENT_RE.test(rel)) return { count: 0, samples: [] }
  const samples = []
  let count = 0

  for (const [re, reason] of [
    [RAW_EL_TABLE_RE, '禁止裸用 ElTable，请用 ArtTable'],
    [EP_ICONS_IMPORT_RE, '新代码禁止引入 @element-plus/icons-vue，请用 ArtSvgIcon'],
    [CUSTOM_CARD_CLASS_RE, '禁止自创 .card/.panel/.box，请用 .art-card*']
  ]) {
    const res = collect(re, content, maxSamples)
    if (res.count > 0) {
      count += res.count
      for (const s of res.samples) {
        if (samples.length < maxSamples) {
          samples.push({ line: s.line, text: `${s.text} (${reason})` })
        }
      }
    }
  }
  return { count, samples }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {
    root: '.',
    targets: [],
    json: false,
    out: null,
    check: false,
    config: null,
    baseline: null,
    verbose: false
  }
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--json') opts.json = true
    else if (a === '--check') opts.check = true
    else if (a === '--verbose') opts.verbose = true
    else if (a === '--out') opts.out = argv[++i]
    else if (a === '--config') opts.config = argv[++i]
    else if (a === '--baseline') opts.baseline = argv[++i]
    else if (a === '--help' || a === '-h') {
      console.log(HELP)
      process.exit(0)
    } else if (a.startsWith('-')) {
      console.error(`未知参数: ${a}\n`)
      console.error(HELP)
      process.exit(2)
    } else rest.push(a)
  }

  if (rest.length === 0) {
    opts.root = '.'
    opts.targets = ['.']
  } else if (rest.length === 1) {
    const p = path.resolve(rest[0])
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      opts.root = '.'
      opts.targets = [rest[0]]
    } else {
      opts.root = rest[0]
      opts.targets = [rest[0]]
    }
  } else if (rest[0] === '.') {
    // 兼容 lint-staged: "node scripts/audit-design.mjs . --check file1.vue file2.vue"
    opts.root = '.'
    opts.targets = rest.slice(1)
  } else {
    opts.root = '.'
    opts.targets = rest
  }

  return opts
}

const HELP = `audit-design.mjs — 前端设计系统漂移审计

用法:
  node scripts/audit-design.mjs [rootOrFiles...] [options]

选项:
  --json              输出 JSON
  --out <file>        写入文件（配合 --json 得到 .json，否则 .md）
  --check             读取阈值，超标退出码 1
  --baseline <file>   与基线 JSON 对比，只允许变好（隐含 --check）
  --config <file>     阈值配置，默认 .designrc.json
  --verbose           输出全部文件清单与详细样例
  -h, --help          帮助

推荐用法:
  # 新项目：绝对阈值
  node scripts/audit-design.mjs . --check

  # 已有项目：先存基线，之后只检查不劣化
  node scripts/audit-design.mjs . --json --out .design-audit.baseline.json
  node scripts/audit-design.mjs . --check --baseline .design-audit.baseline.json

  # 单文件/多文件（lint-staged）：0 容忍
  node scripts/audit-design.mjs src/views/a.vue --check

阈值示例 (.designrc.json):
  {
    "maxHardcodedColors": 20,
    "maxArbitraryValues": 20,
    "maxInlineStyles": 10,
    "maxImportant": 30,
    "maxDuplicateGroups": 0,
    "maxComponentViolations": 0,
    "ignore": ["scripts/**", "src/legacy/**"]
  }
`

// ---------------------------------------------------------------------------
// 扫描
// ---------------------------------------------------------------------------

function addFileIfScannable(full, root, out, ignored, seen) {
  if (seen.has(full)) return
  const name = path.basename(full)
  if (IGNORE_FILE_RE.test(name)) return
  const rel = path.relative(root, full).split(path.sep).join('/')
  if (ignored.some((p) => matchGlob(rel, p))) return
  const ext = path.extname(name).toLowerCase()
  if (!SCAN_EXT.has(ext) && !name.endsWith('.blade.php')) return
  seen.add(full)
  out.push({ full, rel, ext })
}

function walk(dir, root, out, ignored, seen) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') && entry.name !== '.') {
      if (entry.isDirectory()) continue
    }
    const full = path.join(dir, entry.name)
    const rel = path.relative(root, full).split(path.sep).join('/')

    if (entry.isDirectory()) {
      if (IGNORE_DIRS.has(entry.name)) continue
      // 项目根目录下的构建/工具脚本默认不参与设计审计，避免脚本里的示例字符串造成假阳性。
      if (!rel.includes('/') && ['scripts', 'tools', 'bin', 'cli'].includes(entry.name)) continue
      if (ignored.some((p) => matchGlob(rel + '/', p) || matchGlob(rel, p))) continue
      walk(full, root, out, ignored, seen)
      continue
    }
    if (!entry.isFile()) continue
    addFileIfScannable(full, root, out, ignored, seen)
  }
}

/** 极简 glob：支持 ** /、**、*、?，兼容根目录与子目录匹配。 */
function matchGlob(file, pattern) {
  if (!pattern) return false
  const p = pattern.replace(/\\/g, '/')
  if (!p.includes('*') && !p.includes('?')) {
    const cleanP = p.replace(/\/$/, '')
    return file === cleanP || file === p || file.startsWith(cleanP + '/')
  }
  const reStr =
    '^' +
    p
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\//g, '§§SLASH§§')
      .replace(/\*\*/g, '§§ANY§§')
      .replace(/\*/g, '[^/]*')
      .replace(/§§SLASH§§/g, '(?:.+/)?')
      .replace(/§§ANY§§/g, '.*')
      .replace(/\?/g, '.') +
    '$'
  return new RegExp(reStr).test(file)
}

function lineOf(content, index) {
  let line = 1
  for (let i = 0; i < index && i < content.length; i++) if (content[i] === '\n') line++
  return line
}

function collect(regex, content, maxSamples = 3) {
  const samples = []
  let count = 0
  const re = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : regex.flags + 'g')
  let m
  while ((m = re.exec(content)) !== null) {
    count++
    if (samples.length < maxSamples) {
      const line = lineOf(content, m.index)
      samples.push({ line, text: m[0].trim().slice(0, 80) })
    }
    if (m.index === re.lastIndex) re.lastIndex++
  }
  return { count, samples }
}

function isInfra(rel) {
  return INFRA_RE.test(rel)
}

/** 只把 SFC/JSX 或 components 目录下的文件当作候选组件，避免误伤 utils/store。 */
function isUiFile(rel) {
  return /\.(vue|tsx|jsx|svelte|astro)$/i.test(rel) || /(^|\/)components\//.test(rel)
}

function bump(map, key, amount = 1) {
  map.set(key, (map.get(key) || 0) + amount)
}

function topEntries(map, n = 10) {
  return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n)
}

function normalizeComponentKey(rel) {
  const parts = rel.split('/')
  const file = parts.pop()
  const base = file.replace(/\.(vue|tsx|jsx|ts|js|svelte|astro)$/i, '')
  let key = base
    .replace(/^(Art|App|Base|Common|Shared|Ui|My|The)(?=[A-Z])/, '')
    .replace(/^(art|app|base|common|shared|ui|my|the)-/, '')
  key = key.toLowerCase()
  if (key === 'index') {
    key = (parts[parts.length - 1] || '')
      .toLowerCase()
      .replace(/^(art|app|base|common|shared|ui|my|the)-/, '')
  }
  return key.replace(/-(v\d+|new|old|copy|final|demo|example|temp|legacy)$/, '')
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

function audit(root, opts) {
  const absRoot = path.resolve(root)
  if (!fs.existsSync(absRoot)) {
    console.error(`路径不存在: ${absRoot}`)
    process.exit(2)
  }

  const configPath = opts.config
    ? path.resolve(opts.config)
    : path.join(absRoot, '.designrc.json')
  let config = {}
  if (fs.existsSync(configPath)) {
    try {
      config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    } catch (e) {
      console.error(`无法解析配置 ${configPath}: ${e.message}`)
      process.exit(2)
    }
  }
  const ignored = Array.isArray(config.ignore) ? config.ignore : []

  const files = []
  const seen = new Set()
  const targets = opts.targets && opts.targets.length ? opts.targets : [root]

  for (const target of targets) {
    const absTarget = path.resolve(target)
    if (!fs.existsSync(absTarget)) {
      console.error(`路径不存在: ${absTarget}`)
      process.exit(2)
    }
    const stat = fs.statSync(absTarget)
    if (stat.isFile()) {
      addFileIfScannable(absTarget, absRoot, files, ignored, seen)
    } else if (stat.isDirectory()) {
      walk(absTarget, absRoot, files, ignored, seen)
    }
  }

  // 单/多文件模式（lint-staged）：默认 0 容忍，避免默认阈值放过新文件里的违规
  opts.fileMode =
    targets.length > 0 &&
    targets.every((t) => {
      const p = path.resolve(t)
      return fs.existsSync(p) && fs.statSync(p).isFile()
    })

  const stats = {
    hardcodedColors: { total: 0, byFile: new Map(), samples: [] },
    arbitraryValues: { total: 0, byFile: new Map(), samples: [] },
    inlineStyles: { total: 0, byFile: new Map(), samples: [] },
    important: { total: 0, byFile: new Map(), samples: [] },
    componentViolations: { total: 0, byFile: new Map(), samples: [] },
    varRefs: { total: 0, byFile: new Map() },
    varRefsApp: { total: 0 },
    radius: new Map(),
    fontSize: new Map(),
    zIndex: new Map(),
    darkUtils: { total: 0, byFile: new Map() },
    prefersDark: { total: 0, byFile: new Map() },
    duplicateCandidates: new Map(),
    infraFiles: [],
    scannedFileList: []
  }

  let scannedBytes = 0
  let scanned = 0

  for (const f of files) {
    let rawContent
    try {
      const stat = fs.statSync(f.full)
      if (stat.size > 512 * 1024) continue
      rawContent = fs.readFileSync(f.full, 'utf8')
      scannedBytes += stat.size
    } catch {
      continue
    }
    scanned++
    stats.scannedFileList.push(f.rel)

    // 剥离注释但保留行号
    const content = stripCommentsKeepLines(rawContent)

    const infra = isInfra(f.rel)
    const nonProduct = NON_PRODUCT_DIR_RE.test(f.rel)
    const exemptViolation = infra || nonProduct
    if (infra) stats.infraFiles.push(f.rel)

    // 1) 裸颜色（含 hex、颜色函数及原生 Tailwind 调色板类；豁免 infra 与 examples/demos/tests 等非业务目录）
    if (!exemptViolation) {
      const colors = collectHardcodedColors(content)
      if (colors.count > 0) {
        stats.hardcodedColors.total += colors.count
        bump(stats.hardcodedColors.byFile, f.rel, colors.count)
        for (const s of colors.samples) {
          if (stats.hardcodedColors.samples.length < 30) {
            stats.hardcodedColors.samples.push({ file: f.rel, ...s })
          }
        }
      }
    }

    // 2) 任意值与非 4px 刻度间距
    if (!exemptViolation) {
      const arb = collectArbitrary(content)
      if (arb.count > 0) {
        stats.arbitraryValues.total += arb.count
        bump(stats.arbitraryValues.byFile, f.rel, arb.count)
        for (const s of arb.samples) {
          if (stats.arbitraryValues.samples.length < 30) {
            stats.arbitraryValues.samples.push({ file: f.rel, ...s })
          }
        }
      }
    }

    // 3) 内联样式（仅限静态 style="..." 和 JSX style={{，不误伤 Vue :style）
    if (!exemptViolation) {
      const inline = collect(STATIC_INLINE_STYLE_RE, content)
      const jsxInline = collect(JSX_INLINE_STYLE_RE, content)
      const n = inline.count + jsxInline.count
      if (n > 0) {
        stats.inlineStyles.total += n
        bump(stats.inlineStyles.byFile, f.rel, n)
        for (const s of [...inline.samples, ...jsxInline.samples].slice(0, 3)) {
          if (stats.inlineStyles.samples.length < 30) {
            stats.inlineStyles.samples.push({ file: f.rel, ...s })
          }
        }
      }
    }

    // 4) !important
    if (!exemptViolation) {
      const imp = collect(IMPORTANT_RE, content)
      if (imp.count > 0) {
        stats.important.total += imp.count
        bump(stats.important.byFile, f.rel, imp.count)
      }
    }

    // 5) Art Design Pro 组件契约违规（裸 ElTable、@element-plus/icons-vue、自创 .card/.panel/.box）
    if (!exemptViolation) {
      const compV = collectComponentViolations(content, f.rel)
      if (compV.count > 0) {
        stats.componentViolations.total += compV.count
        bump(stats.componentViolations.byFile, f.rel, compV.count)
        for (const s of compV.samples) {
          if (stats.componentViolations.samples.length < 30) {
            stats.componentViolations.samples.push({ file: f.rel, ...s })
          }
        }
      }
    }

    // 6) token 使用
    const vars = collect(VAR_RE, content)
    if (vars.count > 0) {
      stats.varRefs.total += vars.count
      bump(stats.varRefs.byFile, f.rel, vars.count)
      // 覆盖率只看业务文件，避免 token/bridge 自身把比例抬到 100%
      if (!exemptViolation) stats.varRefsApp.total += vars.count
    }

    // 7) 刻度碎片（含 infra，用于看清现状）
    for (const m of content.matchAll(RADIUS_RE)) {
      const v = m[1].trim()
      if (!v.includes('var(') && !v.includes('calc(')) bump(stats.radius, v)
    }
    for (const m of content.matchAll(FONT_SIZE_RE)) {
      const v = m[1].trim()
      if (!v.includes('var(') && !v.includes('calc(')) bump(stats.fontSize, v)
    }
    for (const m of content.matchAll(Z_INDEX_RE)) bump(stats.zIndex, m[1])
    for (const m of content.matchAll(Z_ARBITRARY_RE)) bump(stats.zIndex, m[1])

    // 8) 暗色
    const dark = collect(DARK_UTIL_RE, content)
    const prefers = collect(PREFERS_DARK_RE, content)
    if (dark.count) {
      stats.darkUtils.total += dark.count
      bump(stats.darkUtils.byFile, f.rel, dark.count)
    }
    if (prefers.count) {
      stats.prefersDark.total += prefers.count
      bump(stats.prefersDark.byFile, f.rel, prefers.count)
    }

    // 9) 重复组件候选（只看 UI 文件/组件目录，排除页面私有 views/**/modules/ 下的 *search/*dialog/*form）
    if (!exemptViolation && isUiFile(f.rel)) {
      const key = normalizeComponentKey(f.rel)
      if (key && DUPLICATE_ROLES.test(key)) {
        if (PAGE_PRIVATE_MODULE_RE.test(f.rel) && PAGE_PRIVATE_ALLOWED_ROLES.test(key)) {
          continue
        }
        const arr = stats.duplicateCandidates.get(key) || []
        arr.push(f.rel)
        stats.duplicateCandidates.set(key, arr)
      }
    }
  }

  const duplicateGroups = [...stats.duplicateCandidates.entries()]
    .filter(([, list]) => new Set(list.map((p) => path.dirname(p))).size > 1 && list.length > 1)
    .map(([key, files]) => ({ key, files: [...new Set(files)].sort() }))
    .sort((a, b) => b.files.length - a.files.length)

  const distinctRadius = stats.radius.size
  const distinctFontSize = stats.fontSize.size
  const distinctZ = stats.zIndex.size

  let score = 100
  score -= Math.min(30, stats.hardcodedColors.total * 1.5)
  score -= Math.min(20, stats.arbitraryValues.total * 1.5)
  score -= Math.min(15, stats.inlineStyles.total * 1.5)
  score -= Math.min(10, stats.important.total * 0.8)
  score -= Math.min(20, duplicateGroups.length * 5)
  score -= Math.min(15, stats.componentViolations.total * 3)
  if (distinctRadius > 8) score -= 5
  if (distinctFontSize > 8) score -= 5
  if (distinctZ > 8) score -= 5
  score = Math.max(0, Math.round(score))

  const tokenRatio =
    stats.varRefsApp.total === 0 && stats.hardcodedColors.total === 0
      ? 1
      : stats.varRefsApp.total / (stats.varRefsApp.total + stats.hardcodedColors.total)

  const topLimit = opts.verbose ? 50 : 15

  const report = {
    schemaVersion: 1,
    root: absRoot,
    scannedFiles: scanned,
    scannedBytes,
    infraFiles: stats.infraFiles.length,
    driftScore: score,
    tokenUsageRatio: Number(tokenRatio.toFixed(3)),
    hardcodedColors: {
      total: stats.hardcodedColors.total,
      files: stats.hardcodedColors.byFile.size,
      top: topEntries(stats.hardcodedColors.byFile, topLimit).map(([file, count]) => ({
        file,
        count
      })),
      samples: stats.hardcodedColors.samples
    },
    arbitraryValues: {
      total: stats.arbitraryValues.total,
      files: stats.arbitraryValues.byFile.size,
      top: topEntries(stats.arbitraryValues.byFile, topLimit).map(([file, count]) => ({
        file,
        count
      })),
      samples: stats.arbitraryValues.samples
    },
    inlineStyles: {
      total: stats.inlineStyles.total,
      files: stats.inlineStyles.byFile.size,
      top: topEntries(stats.inlineStyles.byFile, topLimit).map(([file, count]) => ({
        file,
        count
      })),
      samples: stats.inlineStyles.samples
    },
    important: {
      total: stats.important.total,
      files: stats.important.byFile.size,
      top: topEntries(stats.important.byFile, topLimit).map(([file, count]) => ({ file, count }))
    },
    componentViolations: {
      total: stats.componentViolations.total,
      files: stats.componentViolations.byFile.size,
      top: topEntries(stats.componentViolations.byFile, topLimit).map(([file, count]) => ({
        file,
        count
      })),
      samples: stats.componentViolations.samples
    },
    duplicateGroups,
    scaleFragmentation: {
      radius: topEntries(stats.radius, 15).map(([value, count]) => ({ value, count })),
      fontSize: topEntries(stats.fontSize, 15).map(([value, count]) => ({ value, count })),
      zIndex: topEntries(stats.zIndex, 15).map(([value, count]) => ({ value, count }))
    },
    darkMode: {
      darkUtilities: stats.darkUtils.total,
      prefersColorSchemeDark: stats.prefersDark.total
    },
    varRefs: stats.varRefs.total,
    varRefsApp: stats.varRefsApp.total,
    ...(opts.verbose ? { files: stats.scannedFileList } : {})
  }

  return { report, config }
}

// ---------------------------------------------------------------------------
// 输出
// ---------------------------------------------------------------------------

function renderMarkdown(r, verbose = false) {
  const lines = []
  const push = (...xs) => lines.push(...xs)
  const sampleLimit = verbose ? 30 : 8

  push(`# 设计系统审计报告`, '')
  push(`- 扫描目录：\`${r.root}\``)
  push(`- 扫描文件：${r.scannedFiles}（token 与 core 基础设施 ${r.infraFiles} 个，已排除违规计数）`)
  push(`- **漂移分数：${r.driftScore} / 100**（越高越一致；只用于同项目前后对比）`)
  push(`- 注意：单项扣分有上限，清零阶段以各节的原始计数为准，不要只看总分。`)
  push(
    `- Token 覆盖率（业务文件）：${(r.tokenUsageRatio * 100).toFixed(0)}%（var() 引用 / (var() + 裸颜色)）`
  )
  push('')

  push(`## 1. 重复组件候选与契约违规（P0）`, '')
  if (r.duplicateGroups.length === 0) {
    push('未发现跨目录的同角色多份实现。', '')
  } else {
    push('同一视觉角色存在多份实现，优先合并：', '')
    push('| 角色 | 文件 |', '|---|---|')
    for (const g of r.duplicateGroups) {
      push(`| \`${g.key}\` | ${g.files.map((f) => `\`${f}\``).join('<br>')} |`)
    }
    push('')
  }
  if (r.componentViolations.total > 0) {
    push(
      `发现 **${r.componentViolations.total}** 处组件契约违规（裸 \`ElTable\` / \`@element-plus/icons-vue\` / 自创 \`.card\`）：`,
      ''
    )
    for (const s of r.componentViolations.samples.slice(0, sampleLimit)) {
      push(`- \`${s.file}:${s.line}\` — \`${s.text}\``)
    }
    push('')
  }

  push(`## 2. 裸颜色与原生调色板（P1）`, '')
  push(`共 **${r.hardcodedColors.total}** 处，分布在 ${r.hardcodedColors.files} 个文件。`, '')
  if (r.hardcodedColors.top.length) {
    push('| 文件 | 次数 |', '|---|---:|')
    for (const x of r.hardcodedColors.top) push(`| \`${x.file}\` | ${x.count} |`)
    push('')
  }
  if (r.hardcodedColors.samples.length) {
    push('样例：', '')
    for (const s of r.hardcodedColors.samples.slice(0, sampleLimit)) {
      push(`- \`${s.file}:${s.line}\` — \`${s.text}\``)
    }
    push('')
  }

  push(`## 3. 任意值与非 4px 刻度间距（P1）`, '')
  push(`共 **${r.arbitraryValues.total}** 处，分布在 ${r.arbitraryValues.files} 个文件。`, '')
  if (r.arbitraryValues.top.length) {
    push('| 文件 | 次数 |', '|---|---:|')
    for (const x of r.arbitraryValues.top) push(`| \`${x.file}\` | ${x.count} |`)
    push('')
  }
  for (const s of r.arbitraryValues.samples.slice(0, sampleLimit)) {
    push(`- \`${s.file}:${s.line}\` — \`${s.text}\``)
  }
  push('')

  push(`## 4. 内联样式与 !important（P2）`, '')
  push(`- 静态内联 style：**${r.inlineStyles.total}** 处（${r.inlineStyles.files} 个文件）`)
  push(`- \`!important\`：**${r.important.total}** 处（${r.important.files} 个文件）`)
  push('')

  push(`## 5. 刻度碎片`, '')
  const fmt = (arr) => (arr.length ? arr.map((x) => `\`${x.value}\`×${x.count}`).join('、') : '无')
  push(`- 圆角取值：${fmt(r.scaleFragmentation.radius)}`)
  push(`- 字号取值：${fmt(r.scaleFragmentation.fontSize)}`)
  push(`- z-index 取值：${fmt(r.scaleFragmentation.zIndex)}`)
  push('')
  push(
    `暗色写法：\`dark:\` 工具类 ${r.darkMode.darkUtilities} 处，\`prefers-color-scheme: dark\` ${r.darkMode.prefersColorSchemeDark} 处。`
  )
  push('')

  push(`## 6. 建议的下一步`, '')
  const actions = []
  if (r.duplicateGroups.length)
    actions.push(
      `合并 ${r.duplicateGroups.length} 组重复组件：选 canonical → 定契约 → 迁移 → 删除 → 登记 DESIGN.md。`
    )
  if (r.componentViolations.total)
    actions.push(
      `修复 ${r.componentViolations.total} 处组件契约违规：用 ArtTable 替代裸 ElTable，用 ArtSvgIcon 替代 @element-plus/icons-vue，用 .art-card* 替代自创 .card。`
    )
  if (r.hardcodedColors.total)
    actions.push(
      `先替换 top 文件里的裸颜色与 Tailwind 默认色板：建立“旧值 → 语义 token（var(--*) / text-g-* / bg-theme）”映射，按文件迁移。`
    )
  if (r.arbitraryValues.total)
    actions.push('把任意值与非标间距收敛到 4px 刻度：13/15px → 12/16px，text-[26px] → text-metric。')
  if (r.important.total)
    actions.push(`清理 !important：先查选择器层级与组件库覆盖，再考虑桥接层。`)
  if (r.scaleFragmentation.radius.length > 6) actions.push(`圆角取值收敛到 --custom-radius 派生体系。`)
  if (r.scaleFragmentation.zIndex.length > 6) actions.push(`建立 z-index 层级表，禁止 9999。`)
  if (!actions.length) actions.push('基线良好。保持 CI 检查，新增代码只允许变好。')
  actions.forEach((a, i) => push(`${i + 1}. ${a}`))
  push('')
  push(
    '> 说明：基础设施文件（tokens/theme/variables/styles/core/components/core 等）与非业务目录（examples/demos/docs/tests）不计入违规；',
    '> 页面私有 views/**/modules/ 下的 *search/*dialog/*form 不计入重复基础组件。'
  )
  push('')

  if (verbose && Array.isArray(r.files)) {
    push(`## 7. 扫描文件清单（共 ${r.files.length} 个）`, '')
    for (const f of r.files) push(`- \`${f}\``)
    push('')
  }

  return lines.join('\n')
}

function checkThresholds(report, config, baseline = null, fileMode = false) {
  const violations = []

  // 基线模式：只允许变好，不再套用绝对阈值
  if (baseline) {
    const pairs = [
      ['裸颜色', 'hardcodedColors', report.hardcodedColors.total, baseline.hardcodedColors?.total],
      ['任意值', 'arbitraryValues', report.arbitraryValues.total, baseline.arbitraryValues?.total],
      ['内联样式', 'inlineStyles', report.inlineStyles.total, baseline.inlineStyles?.total],
      ['!important', 'important', report.important.total, baseline.important?.total],
      ['重复组件组', 'duplicateGroups', report.duplicateGroups.length, baseline.duplicateGroups?.length],
      [
        '组件契约违规',
        'componentViolations',
        report.componentViolations.total,
        baseline.componentViolations?.total
      ]
    ]
    for (const [label, key, current, base] of pairs) {
      if (typeof base === 'number' && current > base) {
        violations.push(`${label} ${current} > 基线 ${base}（${key} 变差）`)
      }
    }
    return violations
  }

  const t = fileMode
    ? {
        maxHardcodedColors: 0,
        maxArbitraryValues: 0,
        maxInlineStyles: 0,
        maxImportant: 0,
        maxDuplicateGroups: 0,
        maxComponentViolations: 0
      }
    : {
        maxHardcodedColors: config.maxHardcodedColors ?? 20,
        maxArbitraryValues: config.maxArbitraryValues ?? 20,
        maxInlineStyles: config.maxInlineStyles ?? 10,
        maxImportant: config.maxImportant ?? 30,
        maxDuplicateGroups: config.maxDuplicateGroups ?? 0,
        maxComponentViolations: config.maxComponentViolations ?? 0
      }
  if (report.hardcodedColors.total > t.maxHardcodedColors)
    violations.push(`裸颜色 ${report.hardcodedColors.total} > 阈值 ${t.maxHardcodedColors}`)
  if (report.arbitraryValues.total > t.maxArbitraryValues)
    violations.push(`任意值 ${report.arbitraryValues.total} > 阈值 ${t.maxArbitraryValues}`)
  if (report.inlineStyles.total > t.maxInlineStyles)
    violations.push(`内联样式 ${report.inlineStyles.total} > 阈值 ${t.maxInlineStyles}`)
  if (report.important.total > t.maxImportant)
    violations.push(`!important ${report.important.total} > 阈值 ${t.maxImportant}`)
  if (report.duplicateGroups.length > t.maxDuplicateGroups)
    violations.push(`重复组件组 ${report.duplicateGroups.length} > 阈值 ${t.maxDuplicateGroups}`)
  if (report.componentViolations.total > t.maxComponentViolations)
    violations.push(
      `组件契约违规 ${report.componentViolations.total} > 阈值 ${t.maxComponentViolations}`
    )
  return violations
}

// ---------------------------------------------------------------------------

const opts = parseArgs(process.argv.slice(2))
const { report, config } = audit(opts.root, opts)

// --baseline 隐含 --check：只检查“不比我上次差”
let baseline = null
if (opts.baseline) {
  opts.check = true
  const baselinePath = path.resolve(opts.baseline)
  if (!fs.existsSync(baselinePath)) {
    console.error(`基线文件不存在: ${baselinePath}`)
    process.exit(2)
  }
  try {
    baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
  } catch (e) {
    console.error(`无法解析基线 ${baselinePath}: ${e.message}`)
    process.exit(2)
  }
  const logBaseline = opts.json ? console.error : console.log
  logBaseline(`基线对比: ${baselinePath}`)
}

let output
if (opts.json) {
  output = JSON.stringify(report, null, 2)
} else {
  output = renderMarkdown(report, opts.verbose)
}

if (opts.out) {
  const outPath = path.resolve(opts.out)
  fs.mkdirSync(path.dirname(outPath), { recursive: true })
  fs.writeFileSync(outPath, output + '\n', 'utf8')
  const logOut = opts.json ? console.error : console.log
  logOut(`报告已写入 ${outPath}`)
}

if (!opts.out || opts.check) {
  console.log(output)
}

if (opts.check) {
  if (opts.fileMode) {
    const logMode = opts.json ? console.error : console.log
    logMode('单文件/多文件模式：0 容忍（lint-staged）')
  }
  const violations = checkThresholds(report, config, baseline, opts.fileMode)
  if (violations.length) {
    console.error('\n设计系统检查未通过：')
    for (const v of violations) console.error(`  ✗ ${v}`)
    process.exit(1)
  }
  const logPass = opts.json ? console.error : console.log
  logPass(baseline ? '\n设计系统检查通过（未劣于基线）。' : '\n设计系统检查通过。')
}
