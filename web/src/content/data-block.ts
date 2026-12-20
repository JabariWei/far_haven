export type Tone = 'success' | 'warning' | 'error' | 'info' | 'neutral'
export type Scalar = string | number

export interface StackNode {
  type: 'Stack'
  children: UiNode[]
}
export interface CardNode {
  type: 'Card'
  title: string
  children: UiNode[]
}
export interface TextNode {
  type: 'Text'
  text: string
}
export interface BadgeNode {
  type: 'Badge'
  text: string
  tone: Tone
}
export interface StatNode {
  type: 'Stat'
  label: string
  value: Scalar
}
export interface ProgressNode {
  type: 'Progress'
  label: string
  value: number
  max: number
}
export interface TableNode {
  type: 'Table'
  columns: string[]
  rows: Scalar[][]
}
export interface SeriesData {
  name: string
  values: number[]
}
export interface BarChartNode {
  type: 'BarChart'
  labels: string[]
  series: SeriesData[]
  unit?: string
}
export type UiNode =
  | StackNode
  | CardNode
  | TextNode
  | BadgeNode
  | StatNode
  | ProgressNode
  | TableNode
  | BarChartNode

export const LIMITS = {
  sourceLength: 20000,
  definitions: 48,
  nameLength: 48,
  parseDepth: 24,
  referenceDepth: 16,
  expandedNodes: 160,
  expandedElements: 768,
  arrayItems: 64,
  stringLength: 1000,
  children: 32,
  tableColumns: 12,
  tableRows: 40,
  chartLabels: 16,
  chartSeries: 4,
  numberAbs: 1e12,
} as const

export type ParseResult = { ok: true; node: StackNode } | { ok: false; error: string }

type RawExpr =
  | { k: 'str'; v: string }
  | { k: 'num'; v: number }
  | { k: 'ref'; name: string }
  | { k: 'arr'; items: RawExpr[] }
  | { k: 'call'; name: string; args: RawExpr[] }
type RawCall = Extract<RawExpr, { k: 'call' }>

const TONES: ReadonlySet<string> = new Set(['success', 'warning', 'error', 'info', 'neutral'])
const COMPONENTS: ReadonlySet<string> = new Set([
  'Stack', 'Card', 'Text', 'Badge', 'Stat', 'Progress', 'Table', 'BarChart',
])
const RESERVED_NAMES: ReadonlySet<string> = new Set([...COMPONENTS, 'Series'])
const RESERVED_VALUES: ReadonlySet<string> = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity'])
// 额外 DOM 元素预算：表格每个单元格（含表头）计 1，柱状图每柱约 4 个节点、每组 4 个组开销、图例每系列 2 个。
const TABLE_CELL_WEIGHT = 1
const CHART_BAR_WEIGHT = 4
const CHART_GROUP_WEIGHT = 4
const CHART_LEGEND_WEIGHT = 2
const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*/
const NUMBER_RE = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/

class ProtocolError extends Error {}

function fail(message: string): never {
  throw new ProtocolError(message)
}

class ExprParser {
  private s: string
  private i = 0
  private depth = 0

  constructor(s: string) {
    this.s = s
  }

  private ws(): void {
    while (this.i < this.s.length) {
      const c = this.s[this.i]
      if (c !== ' ' && c !== '\t') break
      this.i += 1
    }
  }

  private peek(): string | undefined {
    return this.s[this.i]
  }

  private enter(): void {
    this.depth += 1
    if (this.depth > LIMITS.parseDepth) fail(`嵌套层级超过上限 (${LIMITS.parseDepth})`)
  }

  private leave(): void {
    this.depth -= 1
  }

  parseExpr(): RawExpr {
    this.ws()
    const c = this.peek()
    if (c === undefined) fail('表达式不完整')
    if (c === '"') return this.parseString()
    if (c === '-' || (c >= '0' && c <= '9')) return this.parseNumber()
    if (c === '[') return this.parseArray()
    if (c === '{') fail('不支持对象参数')
    if (/[A-Za-z_]/.test(c)) return this.parseIdentifier()
    return fail(`不支持的字符: ${c}`)
  }

  finish(): void {
    this.ws()
    if (this.i !== this.s.length) fail('定义末尾存在多余内容')
  }

  private parseString(): RawExpr {
    const start = this.i
    this.i += 1
    let escaped = false
    while (this.i < this.s.length) {
      const c = this.s[this.i]
      this.i += 1
      if (escaped) {
        escaped = false
        continue
      }
      if (c === '\\') {
        escaped = true
        continue
      }
      if (c === '"') {
        let value: unknown
        try {
          value = JSON.parse(this.s.slice(start, this.i))
        } catch {
          fail('字符串格式无效')
        }
        if (typeof value !== 'string') fail('字符串格式无效')
        if (value.length > LIMITS.stringLength) fail(`字符串超过长度上限 (${LIMITS.stringLength})`)
        return { k: 'str', v: value }
      }
      if (c !== undefined && c < ' ') fail('字符串包含控制字符')
    }
    return fail('字符串未闭合')
  }

  private parseNumber(): RawExpr {
    const m = NUMBER_RE.exec(this.s.slice(this.i))
    if (!m) fail('数字格式无效')
    this.i += m[0].length
    const next = this.peek()
    if (next !== undefined && /[A-Za-z0-9_.]/.test(next)) fail('数字格式无效')
    const value = Number(m[0])
    if (!Number.isFinite(value) || Math.abs(value) > LIMITS.numberAbs) fail('数字超出范围')
    return { k: 'num', v: value }
  }

  private parseArray(): RawExpr {
    this.i += 1
    this.enter()
    const items: RawExpr[] = []
    this.ws()
    if (this.peek() === ']') {
      this.i += 1
      this.leave()
      return { k: 'arr', items }
    }
    while (true) {
      items.push(this.parseExpr())
      if (items.length > LIMITS.arrayItems) fail(`数组超过上限 (${LIMITS.arrayItems})`)
      this.ws()
      const c = this.peek()
      if (c === ',') {
        this.i += 1
        continue
      }
      if (c === ']') {
        this.i += 1
        break
      }
      fail('缺少逗号或右方括号')
    }
    this.leave()
    return { k: 'arr', items }
  }

  private parseIdentifier(): RawExpr {
    const m = IDENTIFIER_RE.exec(this.s.slice(this.i))
    if (!m) fail('标识符格式无效')
    const name = m[0]
    this.i += name.length
    if (name.length > LIMITS.nameLength) fail(`标识符超过长度上限 (${LIMITS.nameLength})`)
    this.ws()
    if (this.peek() === '(') return this.parseCall(name)
    if (RESERVED_VALUES.has(name)) fail(`不支持的参数值: ${name}`)
    return { k: 'ref', name }
  }

  private parseCall(name: string): RawCall {
    this.i += 1
    this.enter()
    const args: RawExpr[] = []
    this.ws()
    if (this.peek() === ')') {
      this.i += 1
      this.leave()
      return { k: 'call', name, args }
    }
    while (true) {
      args.push(this.parseExpr())
      if (args.length > LIMITS.arrayItems) fail(`参数数量超过上限 (${LIMITS.arrayItems})`)
      this.ws()
      const c = this.peek()
      if (c === ',') {
        this.i += 1
        continue
      }
      if (c === ')') {
        this.i += 1
        break
      }
      fail('缺少逗号或右括号')
    }
    this.leave()
    return { k: 'call', name, args }
  }
}

interface NodeBudget {
  nodes: number
  elements: number
}

function parseOrThrow(source: string): StackNode {
  if (typeof source !== 'string') fail('源码必须是字符串')
  if (source.length > LIMITS.sourceLength) fail(`源码超过长度上限 (${LIMITS.sourceLength})`)
  const lines = source
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (lines.length === 0) fail('缺少根定义')
  if (lines.length > LIMITS.definitions) fail(`定义数量超过上限 (${LIMITS.definitions})`)

  const defs = new Map<string, RawCall>()
  let rootCall: RawCall | null = null

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!match) fail(`第 ${index + 1} 行不是合法定义`)
    const name = match[1] ?? ''
    const rhs = match[2] ?? ''
    if (name.length > LIMITS.nameLength) fail(`标识符超过长度上限 (${LIMITS.nameLength})`)
    if (rhs.length === 0) fail(`第 ${index + 1} 行缺少组件表达式`)
    const parser = new ExprParser(rhs)
    const expr = parser.parseExpr()
    parser.finish()
    if (expr.k !== 'call') fail(`第 ${index + 1} 行必须是组件调用`)
    if (index === 0) {
      if (name !== 'root') fail('首行必须是 root = Stack(...)')
      if (expr.name !== 'Stack') fail('root 必须使用 Stack')
      rootCall = expr
      continue
    }
    if (name === 'root') fail('root 只能定义一次')
    if (RESERVED_NAMES.has(name)) fail(`定义名与组件名冲突: ${name}`)
    if (defs.has(name)) fail(`重复定义: ${name}`)
    defs.set(name, expr)
  }
  if (rootCall === null) fail('缺少根定义')
  const reachable = new Set<string>()

  function resolveRef(name: string, stack: string[], depth: number, budget: NodeBudget): UiNode {
    if (name === 'root') fail('root 不能被引用')
    const def = defs.get(name)
    if (!def) fail(`未定义引用: ${name}`)
    if (stack.includes(name)) fail(`循环引用: ${[...stack, name].join(' -> ')}`)
    if (depth + 1 > LIMITS.referenceDepth) fail(`引用深度超过上限 (${LIMITS.referenceDepth})`)
    reachable.add(name)
    return resolveCall(def, [...stack, name], depth + 1, budget)
  }

  function spendElements(budget: NodeBudget, amount: number): void {
    if (budget.elements + amount > LIMITS.expandedElements) {
      fail(`展开元素数量超过上限 (${LIMITS.expandedElements})，可能存在重复/指数引用`)
    }
    budget.elements += amount
  }

  function resolveChildren(
    raw: RawExpr, label: string, stack: string[], depth: number, budget: NodeBudget,
  ): UiNode[] {
    if (raw.k !== 'arr') fail(`${label}必须是数组`)
    if (raw.items.length > LIMITS.children) fail(`子节点数量超过上限 (${LIMITS.children})`)
    return raw.items.map((item) => {
      if (item.k === 'ref') return resolveRef(item.name, stack, depth, budget)
      if (item.k === 'call') return resolveCall(item, stack, depth, budget)
      return fail('子节点只能是组件或命名引用')
    })
  }

  function resolveCall(call: RawCall, stack: string[], depth: number, budget: NodeBudget): UiNode {
    if (call.name === 'Series') fail('Series 只能嵌套在 BarChart 中')
    if (!COMPONENTS.has(call.name)) fail(`不支持的组件: ${call.name}`)
    if (budget.nodes >= LIMITS.expandedNodes) {
      fail(`节点展开数量超过上限 (${LIMITS.expandedNodes})，可能存在指数引用`)
    }
    budget.nodes += 1
    const args = call.args
    const count = (min: number, max: number): void => {
      if (args.length < min || args.length > max) fail(`${call.name} 参数数量不正确`)
    }
    const str = (raw: RawExpr | undefined, label: string): string => {
      if (raw?.k !== 'str') fail(`${label}必须是字符串`)
      return raw.v
    }
    const num = (raw: RawExpr | undefined, label: string): number => {
      if (raw?.k !== 'num') fail(`${label}必须是有限数字`)
      return raw.v
    }
    const scalar = (raw: RawExpr | undefined, label: string): Scalar => {
      if (raw?.k !== 'str' && raw?.k !== 'num') fail(`${label}必须是字符串或有限数字`)
      return raw.v
    }
    const array = (raw: RawExpr | undefined, label: string): RawExpr[] => {
      if (raw?.k !== 'arr') fail(`${label}必须是数组`)
      return raw.items
    }
    const stringList = (raw: RawExpr | undefined, label: string, min: number, max: number): string[] => {
      const items = array(raw, label)
      if (items.length < min || items.length > max) fail(`${label}数量需在 ${min}..${max}`)
      return items.map((item, i) => str(item, `${label}第 ${i + 1} 项`))
    }

    switch (call.name) {
      case 'Stack': {
        count(1, 1)
        return { type: 'Stack', children: resolveChildren(args[0]!, 'Stack 子节点', stack, depth, budget) }
      }
      case 'Card': {
        count(2, 2)
        return {
          type: 'Card',
          title: str(args[0], 'Card 标题'),
          children: resolveChildren(args[1]!, 'Card 子节点', stack, depth, budget),
        }
      }
      case 'Text': {
        count(1, 1)
        return { type: 'Text', text: str(args[0], 'Text 文本') }
      }
      case 'Badge': {
        count(1, 2)
        const tone = args.length === 2 ? str(args[1], 'Badge 状态') : 'neutral'
        if (!TONES.has(tone)) fail(`不支持的 Badge 状态: ${tone}`)
        return { type: 'Badge', text: str(args[0], 'Badge 文本'), tone: tone as Tone }
      }
      case 'Stat': {
        count(2, 2)
        return { type: 'Stat', label: str(args[0], 'Stat 标签'), value: scalar(args[1], 'Stat 值') }
      }
      case 'Progress': {
        count(2, 3)
        const label = str(args[0], 'Progress 标签')
        const value = num(args[1], 'Progress 当前值')
        const max = args.length === 3 ? num(args[2], 'Progress 最大值') : 100
        if (max <= 0) fail('Progress 最大值必须大于 0')
        if (value < 0 || value > max) fail('Progress 数值越界')
        return { type: 'Progress', label, value, max }
      }
      case 'Table': {
        count(2, 2)
        const columns = stringList(args[0], 'Table 列名', 1, LIMITS.tableColumns)
        const rawRows = array(args[1], 'Table 行')
        if (rawRows.length > LIMITS.tableRows) fail(`Table 行数超过上限 (${LIMITS.tableRows})`)
        const rows = rawRows.map((rowRaw, rowIndex) => {
          const cells = array(rowRaw, `Table 第 ${rowIndex + 1} 行`)
          if (cells.length !== columns.length) fail(`Table 第 ${rowIndex + 1} 行列数与列名不一致`)
          return cells.map((cell, cellIndex) => scalar(cell, `Table 第 ${rowIndex + 1} 行第 ${cellIndex + 1} 列`))
        })
        spendElements(budget, TABLE_CELL_WEIGHT * (columns.length + rows.length * columns.length))
        return { type: 'Table', columns, rows }
      }
      case 'BarChart': {
        count(2, 3)
        const labels = stringList(args[0], 'BarChart 标签', 1, LIMITS.chartLabels)
        const rawSeries = array(args[1], 'BarChart 系列')
        if (rawSeries.length < 1 || rawSeries.length > LIMITS.chartSeries) {
          fail(`BarChart 系列数量需在 1..${LIMITS.chartSeries}`)
        }
        const series = rawSeries.map((item, seriesIndex) => {
          if (item.k !== 'call' || item.name !== 'Series') fail('BarChart 的系列必须是 Series(...)')
          if (item.args.length !== 2) fail('Series 参数数量不正确')
          const name = str(item.args[0], `Series 第 ${seriesIndex + 1} 项名称`)
          const rawValues = array(item.args[1], `Series 第 ${seriesIndex + 1} 项数值`)
          if (rawValues.length !== labels.length) fail(`BarChart 第 ${seriesIndex + 1} 个系列数值数量与标签不一致`)
          const values = rawValues.map((rawValue, valueIndex) => {
            const value = num(rawValue, `BarChart 第 ${seriesIndex + 1} 个系列第 ${valueIndex + 1} 个数值`)
            if (value < 0) fail('BarChart 数值不能为负')
            return value
          })
          return { name, values }
        })
        const unit = args.length === 3 ? str(args[2], 'BarChart 单位') : undefined
        const elementCost =
          labels.length * series.length * CHART_BAR_WEIGHT +
          labels.length * CHART_GROUP_WEIGHT +
          series.length * CHART_LEGEND_WEIGHT +
          (unit ? 1 : 0)
        spendElements(budget, elementCost)
        return unit === undefined
          ? { type: 'BarChart', labels, series }
          : { type: 'BarChart', labels, series, unit }
      }
      default:
        return fail(`不支持的组件: ${call.name}`)
    }
  }

  // 只从 root 单遍展开并标记可达定义；重复引用每次照常计入预算，不可达定义直接拒绝。
  const root = resolveCall(rootCall, ['root'], 0, { nodes: 0, elements: 0 })
  if (root.type !== 'Stack') fail('root 必须使用 Stack')
  for (const name of defs.keys()) {
    if (!reachable.has(name)) fail(`不可达定义: ${name}`)
  }
  return root
}

export function formatNumber(value: number): string {
  return String(value)
}

export function parseDataBlock(source: string): ParseResult {
  try {
    return { ok: true, node: parseOrThrow(source) }
  } catch (error) {
    return { ok: false, error: error instanceof ProtocolError ? error.message : '协议解析失败' }
  }
}
