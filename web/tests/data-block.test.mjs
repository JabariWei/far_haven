import test from 'node:test'
import assert from 'node:assert/strict'
import { LIMITS, formatNumber, parseDataBlock } from '../src/content/data-block.ts'

function ok(source) {
  const result = parseDataBlock(source)
  assert.equal(result.ok, true, result.ok ? '' : result.error)
  return result.node
}

function rejects(source, pattern) {
  const result = parseDataBlock(source)
  assert.equal(result.ok, false, 'expected an invalid protocol error')
  assert.match(result.error, pattern)
  return result.error
}

function repeated(count, make) {
  return Array.from({ length: count }, (_, index) => make(index)).join(',')
}

test('parses the supported subset with forward references and inline children', () => {
  const root = ok(`
    root = Stack([header, Card("状态", [Badge("就绪", "success"), p]), stats, prog, table, chart, badge])
    header = Text("系统总览")
    p = Text("一切正常")
    stats = Stat("QPS", 128.5)
    prog = Progress("磁盘", 42)
    table = Table(["服务", "延迟"], [["api", 12.5], ["db", -3]])
    chart = BarChart(["一", "二"], [Series("读", [10, 20]), Series("写", [5, 7.5])], "ms")
    badge = Badge("默认")
  `)
  assert.equal(root.type, 'Stack')
  assert.deepEqual(root.children.map((node) => node.type), [
    'Text', 'Card', 'Stat', 'Progress', 'Table', 'BarChart', 'Badge',
  ])
  assert.equal(root.children[0].text, '系统总览')
  const card = root.children[1]
  assert.equal(card.title, '状态')
  assert.deepEqual(card.children[0], { type: 'Badge', text: '就绪', tone: 'success' })
  assert.deepEqual(card.children[1], { type: 'Text', text: '一切正常' })
  assert.deepEqual(root.children[2], { type: 'Stat', label: 'QPS', value: 128.5 })
  assert.deepEqual(root.children[3], { type: 'Progress', label: '磁盘', value: 42, max: 100 })
  assert.deepEqual(root.children[4], {
    type: 'Table',
    columns: ['服务', '延迟'],
    rows: [['api', 12.5], ['db', -3]],
  })
  assert.deepEqual(root.children[5], {
    type: 'BarChart',
    labels: ['一', '二'],
    series: [
      { name: '读', values: [10, 20] },
      { name: '写', values: [5, 7.5] },
    ],
    unit: 'ms',
  })
  assert.deepEqual(root.children[6], { type: 'Badge', text: '默认', tone: 'neutral' })
})

test('supports optional Badge tones and Stat/Progress values', () => {
  for (const tone of ['success', 'warning', 'error', 'info', 'neutral']) {
    const root = ok(`root = Stack([Badge("状态", "${tone}")])`)
    assert.equal(root.children[0].tone, tone)
  }
  const root = ok('root = Stack([Stat("版本", "v1.2"), Stat("增量", -2), Progress("完成", 3, 8)])')
  assert.deepEqual(root.children[0], { type: 'Stat', label: '版本', value: 'v1.2' })
  assert.deepEqual(root.children[1], { type: 'Stat', label: '增量', value: -2 })
  assert.deepEqual(root.children[2], { type: 'Progress', label: '完成', value: 3, max: 8 })
  assert.deepEqual(ok('root = Stack([])'), { type: 'Stack', children: [] })
  assert.deepEqual(ok('root = Stack([Card("空", [])])').children[0].children, [])
  assert.deepEqual(ok('root = Stack([Table(["列"], [])])').children[0].rows, [])
})

test('rejects malformed syntax and unsupported protocol without evaluation', () => {
  rejects('', /缺少根定义/)
  rejects('   \n\t', /缺少根定义/)
  rejects('a = Text("x")', /首行必须是 root/)
  rejects('root = Card("x", [])', /root 必须使用 Stack/)
  rejects('root = Stack([a])\nroot = Text("x")', /root 只能定义一次|重复定义/)
  rejects('root = Stack([])\na = Text("x")\na = Text("y")', /重复定义/)
  rejects('root = Stack([a])\na = Text("x")\nStack = Text("x")', /定义名与组件名冲突/)
  rejects('root = Stack([a])\na = p', /必须是组件调用/)
  rejects('root = Stack([Text("x")]) trailing', /多余内容/)
  rejects('root = Stack([Text("x"]', /缺少逗号|右方括号|字符串未闭合/)
  rejects('root = Stack([Text("x"),])', /不支持的字符|缺少/)
  rejects('root = Stack([Text("x")', /缺少逗号或右方括号/)
  rejects('root = Stack([Text(unterminated)])', /未定义引用|必须是字符串/)
  rejects('root = Stack([Text("unterminated)])', /字符串未闭合/)
  rejects('root = Stack([Text("a\x01b")])', /控制字符/)
  rejects("root = Stack([Text('single')])", /不支持的字符/)
  rejects('root = Stack([Text(eval("1"))])', /必须是字符串/)
  rejects('root = Stack([Button("x")])', /不支持的组件/)
  rejects('root = Stack([Stat("x", {"a": 1})])', /不支持对象参数/)
  rejects('root = Stack([Stat("x", true)])', /不支持的参数值/)
  rejects('root = Stack([Stat("x", null)])', /不支持的参数值/)
  rejects('root = Stack([Progress("x", value=1)])', /定义末尾存在多余内容|缺少/)
  rejects('root = Stack([Badge("x", "danger")])', /不支持的 Badge 状态/)
  rejects('root = Stack([Badge("x", 1)])', /必须是字符串/)
  rejects('root = Stack([Text("x")])\nbad line', /不是合法定义/)
  rejects('root = Stack([Series("x", [1])])', /Series 只能嵌套在 BarChart/)
  rejects('root = Stack([Text("x")])\nSeries = Text("x")', /定义名与组件名冲突/)
  rejects('root = Stack([Text("x")])\nText = Text("x")', /定义名与组件名冲突/)
})

test('rejects numeric edge cases and Progress / Badge bounds', () => {
  rejects('root = Stack([Stat("x", 1e13)])', /数字超出范围/)
  rejects('root = Stack([Stat("x", -1e13)])', /数字超出范围/)
  rejects('root = Stack([Stat("x", 1e309)])', /数字超出范围|数字格式无效/)
  rejects('root = Stack([Stat("x", NaN)])', /不支持的参数值|未定义引用/)
  rejects('root = Stack([Stat("x", Infinity)])', /不支持的参数值|未定义引用/)
  rejects('root = Stack([Stat("x", 01)])', /数字格式无效/)
  rejects('root = Stack([Stat("x", .5)])', /不支持的字符|数字格式无效/)
  rejects('root = Stack([Stat("x", +1)])', /不支持的字符|数字格式无效/)
  rejects('root = Stack([Progress("x", -1)])', /数值越界/)
  rejects('root = Stack([Progress("x", 101)])', /数值越界/)
  rejects('root = Stack([Progress("x", 1, 0)])', /最大值必须大于 0/)
  rejects('root = Stack([Progress("x", 5, 4)])', /数值越界/)
  rejects('root = Stack([Progress("x", 1, -5)])', /数值越界|最大值/)
})

test('resolves forward references, rejects missing/cyclic refs and unreachable definitions', () => {
  const root = ok('root = Stack([p, Card("c", [p])])\np = Text("ok")')
  assert.equal(root.children[0].text, 'ok')
  assert.equal(root.children[1].children[0].text, 'ok')
  rejects('root = Stack([missing])', /未定义引用/)
  rejects('root = Stack([root])', /root 不能被引用/)
  rejects('root = Stack([a])\na = Stack([a])', /循环引用/)
  rejects('root = Stack([a])\na = Stack([b])\nb = Stack([a])', /循环引用/)
  rejects('root = Stack([Text("x")])\nunused = Text("y")', /不可达定义: unused/)
  rejects('root = Stack([Text("x")])\nunused = Stack([unused])', /不可达定义: unused/)
  const depth = LIMITS.referenceDepth
  const lines = ['root = Stack([n1])']
  for (let i = 1; i <= depth; i += 1) {
    lines.push(`n${i} = Stack([${i === depth ? 'Text("ok")' : `n${i + 1}`}])`)
  }
  ok(lines.join('\n'))
  lines.push(`n${depth + 1} = Text("too deep")`)
  lines[lines.length - 2] = `n${depth} = Stack([${`n${depth + 1}`}])`
  rejects(lines.join('\n'), /引用深度超过上限/)
})

test('rejects exponential reference expansion and limits repeated nodes', () => {
  const lines = ['root = Stack([d0])']
  for (let i = 0; i <= 8; i += 1) {
    const children = i === 8 ? 'Text("leaf"), Text("leaf")' : `d${i + 1}, d${i + 1}`
    lines.push(`d${i} = Stack([${children}])`)
  }
  rejects(lines.join('\n'), /展开数量超过上限|指数引用/)
  const root = ok('root = Stack([a, a, a])\na = Text("repeat")')
  assert.equal(root.children.length, 3)
  assert.ok(root.children.every((node) => node.text === 'repeat'))
})

test('enforces source, string, definition, array, children and nesting limits', () => {
  rejects(`root = Stack([Text("${'a'.repeat(LIMITS.sourceLength)}")])`, /源码超过长度上限/)
  rejects(`root = Stack([Text("${'a'.repeat(LIMITS.stringLength + 1)}")])`, /字符串超过长度上限/)
  const manyDefinitions = ['root = Stack([])']
  for (let i = 0; i < LIMITS.definitions; i += 1) manyDefinitions.push(`x${i} = Text("x")`)
  rejects(manyDefinitions.join('\n'), /定义数量超过上限/)
  const tooManyArray = `root = Stack([${repeated(LIMITS.arrayItems + 1, () => 'Text("x")')}])`
  rejects(tooManyArray, /数组超过上限/)
  const tooManyChildren = `root = Stack([${repeated(LIMITS.children + 1, () => 'Text("x")')}])`
  rejects(tooManyChildren, /子节点数量超过上限/)
  const deep = `root = Stack([${'['.repeat(LIMITS.parseDepth + 1)}${']'.repeat(LIMITS.parseDepth + 1)}])`
  rejects(deep, /嵌套层级超过上限/)
  const longName = `n${'x'.repeat(LIMITS.nameLength)}`
  rejects(`root = Stack([${longName}])\n${longName} = Text("x")`, /标识符超过长度上限/)
})

test('preserves raw numbers without rounding for display', () => {
  assert.equal(formatNumber(0.00001), '0.00001')
  assert.equal(formatNumber(0.000001), '0.000001')
  assert.equal(formatNumber(1.23456789), '1.23456789')
  assert.equal(formatNumber(42), '42')
  assert.equal(formatNumber(-3.5), '-3.5')
})

test('budgets expanded table cells, chart DOM weights and repeated references', () => {
  const columns = repeated(12, (index) => `"c${index}"`)
  const row = `[${repeated(12, () => '"x"')}]`
  const rows = repeated(40, () => row)
  const bigTable = `Table([${columns}], [${rows}])`
  const single = ok(`root = Stack([t])\nt = ${bigTable}`)
  const table = single.children[0]
  assert.equal(table.type, 'Table')
  assert.equal(table.columns.length, 12)
  assert.equal(table.rows.length, 40)
  assert.equal(12 + 40 * 12, 492)

  const refs = repeated(30, () => 't')
  const repro = [
    'root = Stack([g,g,g,g,g])',
    `g = Stack([${refs}])`,
    `t = ${bigTable}`,
  ].join('\n')
  rejects(repro, /展开元素数量超过上限/)
  rejects(`root = Stack([t, t])\nt = ${bigTable}`, /展开元素数量超过上限/)

  const labels = repeated(16, (index) => `"l${index}"`)
  const series = repeated(4, (index) => `Series("s${index}", [${repeated(16, () => '1')}])`)
  const bigChart = `BarChart([${labels}], [${series}])`
  const twoCharts = ok(`root = Stack([c, c])\nc = ${bigChart}`)
  assert.equal(twoCharts.children.length, 2)
  rejects(`root = Stack([c, c, c])\nc = ${bigChart}`, /展开元素数量超过上限/)
})

test('enforces Table and BarChart limits and shapes', () => {
  const columns = repeated(LIMITS.tableColumns + 1, (index) => `"c${index}"`)
  rejects(`root = Stack([Table([${columns}], [])])`, /Table 列名数量/)
  const rows = repeated(LIMITS.tableRows + 1, () => '["x"]')
  rejects(`root = Stack([Table(["c"], [${rows}])])`, /Table 行数超过上限/)
  rejects('root = Stack([Table(["a", "b"], [["x"]])])', /列数与列名不一致/)
  rejects('root = Stack([Table(["a"], [[{}]])])', /不支持对象参数/)
  rejects('root = Stack([Table(["c"], [[true]])])', /不支持的参数值/)
  rejects('root = Stack([Table([1], [])])', /必须是字符串/)

  const labels = repeated(LIMITS.chartLabels + 1, (index) => `"l${index}"`)
  rejects(`root = Stack([BarChart([${labels}], [])])`, /BarChart 标签数量/)
  const series = repeated(LIMITS.chartSeries + 1, (index) => `Series("s${index}", [1])`)
  rejects(`root = Stack([BarChart(["a"], [${series}])])`, /BarChart 系列数量/)
  rejects('root = Stack([BarChart(["a", "b"], [Series("s", [1])])])', /数值数量与标签不一致/)
  rejects('root = Stack([BarChart(["a"], [Series("s", [-1])])])', /不能为负/)
  rejects('root = Stack([BarChart(["a"], [Series("s", ["1"])])])', /必须是有限数字/)
  rejects('root = Stack([BarChart(["a"], [Series("s", [1])], 3)])', /必须是字符串/)
  rejects('root = Stack([BarChart(["a"], ["not-series"])])', /Series/)
  rejects('root = Stack([BarChart(["a"], [])])', /BarChart 系列数量/)
  rejects('root = Stack([BarChart([], [Series("s", [])])])', /BarChart 标签数量/)
})

test('keeps payload text as plain data and does not accept controls or links', () => {
  const payload = '</script><img src=x onerror=alert(1)>'
  const root = ok(`root = Stack([Text("${payload}"), Table(["<b>"], [["<a href=x>"]]), Stat("x", "<i>y</i>")])`)
  assert.equal(root.children[0].text, payload)
  assert.equal(root.children[1].columns[0], '<b>')
  assert.equal(root.children[1].rows[0][0], '<a href=x>')
  assert.equal(root.children[2].value, '<i>y</i>')
  rejects('root = Stack([Button("点击", [Text("x")])])', /不支持的组件/)
  rejects('root = Stack([Link("https://example.com")])', /不支持的组件/)
  rejects('root = Stack([Script("alert(1)")])', /不支持的组件/)
  rejects('root = Stack([Text("x")])\n<script>alert(1)</script>', /不是合法定义/)
})

test('rejects non-string input safely', () => {
  const result = parseDataBlock(null)
  assert.equal(result.ok, false)
  assert.match(result.error, /源码必须是字符串/)
})

test('parses extended Stage 3D layout and info components', () => {
  const root = ok(`
    root = Stack([row, tabs, details, callout, kv, steps, statRich, tbl])
    row = Row([Stat("QPS", 120), Stat("P99", "42ms")])
    tabs = Tabs([Tab("概览", [Text("OK")]), Tab("详情", [Badge("完成", "success")])])
    details = Details("展开日志", [Text("一切正常")])
    callout = Callout("请注意变更窗口", "warning", "发布提醒")
    kv = KeyValue([{label: "版本", value: "v2.4"}, {label: "节点数", value: 8}])
    steps = Steps([{title: "构建", status: "done", duration: "12s"}, {title: "部署", description: "灰度中", status: "active"}], "row")
    statRich = Stat("吞吐量", "1.8k/s", "+12.4%", "success", [10, 12, 11, 15, 18])
    tbl = Table(["服务", "趋势"], [["gateway", [4, 6, 5, 8]]])
  `)
  assert.equal(root.children[0].type, 'Row')
  assert.equal(root.children[0].children.length, 2)
  assert.deepEqual(root.children[1], {
    type: 'Tabs',
    tabs: [
      { type: 'Tab', label: '概览', children: [{ type: 'Text', text: 'OK' }] },
      { type: 'Tab', label: '详情', children: [{ type: 'Badge', text: '完成', tone: 'success' }] },
    ],
  })
  assert.deepEqual(root.children[2], {
    type: 'Details',
    title: '展开日志',
    children: [{ type: 'Text', text: '一切正常' }],
  })
  assert.deepEqual(root.children[3], {
    type: 'Callout',
    text: '请注意变更窗口',
    tone: 'warning',
    title: '发布提醒',
  })
  assert.deepEqual(root.children[4], {
    type: 'KeyValue',
    items: [
      { label: '版本', value: 'v2.4' },
      { label: '节点数', value: 8 },
    ],
  })
  assert.deepEqual(root.children[5], {
    type: 'Steps',
    direction: 'row',
    items: [
      { title: '构建', status: 'done', duration: '12s' },
      { title: '部署', description: '灰度中', status: 'active' },
    ],
  })
  assert.deepEqual(root.children[6], {
    type: 'Stat',
    label: '吞吐量',
    value: '1.8k/s',
    delta: '+12.4%',
    tone: 'success',
    history: [10, 12, 11, 15, 18],
  })
  assert.deepEqual(root.children[7], {
    type: 'Table',
    columns: ['服务', '趋势'],
    rows: [['gateway', [4, 6, 5, 8]]],
  })

  rejects('root = Stack([Tab("孤立", [])])', /Tab 只能嵌套在 Tabs/)
  rejects('root = Stack([Tabs([Text("bad")])])', /必须是 Tab/)
  rejects('root = Stack([Steps([{title: "x", status: "unknown"}])])', /不支持的 Steps 状态/)
  rejects('root = Stack([Steps([{title: "x"}], "diagonal")])', /不支持的 Steps 方向/)
  rejects('root = Stack([KeyValue([{label: "a", value: 1, extra: 2}])])', /不支持字段/)
})

test('parses extended Stage 3D chart components', () => {
  const root = ok(`
    root = Stack([donut, line, heat, wf, gantt])
    donut = BarChart(["成功", "跳过", "失败"], [Series("占比", [82, 12, 6])], "%", true)
    line = LineChart(["10:00", "10:05", "10:10"], [Series("延迟", [21, null, 18])], "ms")
    heat = Heatmap(["Mon", "Tue"], [Series("API", [1, 3]), Series("DB", [2, -1])], "分")
    wf = Waterfall("期初", 100, [{label: "新增", delta: 35}, {label: "流失", delta: -12}], "期末", "单")
    gantt = Gantt([{label: "方案设计", start: 0, end: 2}, {label: "开发联调", start: 1.5, end: 5}], "天")
  `)
  assert.deepEqual(root.children[0], {
    type: 'BarChart',
    labels: ['成功', '跳过', '失败'],
    series: [{ name: '占比', values: [82, 12, 6] }],
    unit: '%',
    whole: true,
  })
  assert.deepEqual(root.children[1], {
    type: 'LineChart',
    labels: ['10:00', '10:05', '10:10'],
    series: [{ name: '延迟', values: [21, null, 18] }],
    unit: 'ms',
  })
  assert.deepEqual(root.children[2], {
    type: 'Heatmap',
    labels: ['Mon', 'Tue'],
    series: [
      { name: 'API', values: [1, 3] },
      { name: 'DB', values: [2, -1] },
    ],
    unit: '分',
  })
  assert.deepEqual(root.children[3], {
    type: 'Waterfall',
    startLabel: '期初',
    start: 100,
    changes: [
      { label: '新增', delta: 35 },
      { label: '流失', delta: -12 },
    ],
    endLabel: '期末',
    unit: '单',
  })
  assert.deepEqual(root.children[4], {
    type: 'Gantt',
    tasks: [
      { label: '方案设计', start: 0, end: 2 },
      { label: '开发联调', start: 1.5, end: 5 },
    ],
    unit: '天',
  })

  rejects('root = Stack([BarChart(["a"], [Series("s", [null])])])', /不支持的参数值/)
  rejects('root = Stack([Gantt([{label: "bad", start: 5, end: 2}])])', /end 不能小于 start/)
  rejects('root = Stack([Waterfall("a", 0, [], "b")])', /数量需在/)
})

