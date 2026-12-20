<script lang="ts">
import { computed, defineComponent, h, ref, watch, type VNode } from 'vue'
import CodeBlock from './CodeBlock.vue'
import { formatNumber, parseDataBlock, type BarChartNode, type Scalar, type UiNode } from './data-block'

const SOURCE_LANGUAGE = 'openui-lang'
const BAR_HEIGHT = 120

function formatScalar(value: Scalar): string {
  return typeof value === 'number' ? formatNumber(value) : value
}

function renderBarChart(node: BarChartNode): VNode {
  let max = 0
  for (const series of node.series) {
    for (const value of series.values) max = Math.max(max, value)
  }
  const children: VNode[] = []
  if (node.unit) {
    children.push(h('div', { class: 'db-chart-unit' }, `单位：${node.unit}`))
  }
  children.push(
    h('div', { class: 'db-chart-legend' }, node.series.map((series, index) =>
      h('span', { key: index, class: 'db-chart-legend-item' }, [
        h('span', { class: ['db-chart-dot', `series-${index}`], 'aria-hidden': 'true' }),
        h('span', { class: 'db-chart-legend-name' }, series.name),
      ]),
    )),
  )
  const groups = node.labels.map((label, labelIndex) =>
    h('div', { key: labelIndex, class: 'db-chart-group' }, [
      h('div', { class: 'db-chart-bars' }, node.series.map((series, seriesIndex) => {
        const value = series.values[labelIndex] ?? 0
        const height = max > 0 ? Math.round((value / max) * BAR_HEIGHT) : 0
        return h('div', {
          key: seriesIndex,
          class: 'db-chart-col',
          title: `${label} · ${series.name}: ${formatNumber(value)}${node.unit ?? ''}`,
        }, [
          h('span', { class: 'db-chart-value' }, `${formatNumber(value)}${node.unit ?? ''}`),
          h('div', {
            class: ['db-chart-bar', `series-${seriesIndex}`],
            style: { height: `${height}px` },
          }),
        ])
      })),
      h('div', { class: 'db-chart-label' }, label),
    ]),
  )
  children.push(h('div', { class: 'db-chart-scroll' }, [
    h('div', { class: 'db-chart-plot' }, groups),
  ]))
  const names = node.series.map((series) => series.name).join('、')
  return h('div', {
    class: 'db-chart',
    role: 'group',
    'aria-label': `柱状图：${names}`,
  }, children)
}

function renderNode(node: UiNode): VNode {
  switch (node.type) {
    case 'Stack':
      return h('div', { class: 'db-stack' }, node.children.map(renderNode))
    case 'Card':
      return h('section', { class: 'db-card' }, [
        h('h4', { class: 'db-card-title' }, node.title),
        h('div', { class: 'db-card-body' }, node.children.map(renderNode)),
      ])
    case 'Text':
      return h('p', { class: 'db-text' }, node.text)
    case 'Badge':
      return h('span', { class: ['db-badge', `is-${node.tone}`] }, node.text)
    case 'Stat':
      return h('div', { class: 'db-stat' }, [
        h('span', { class: 'db-stat-label' }, node.label),
        h('span', { class: 'db-stat-value' }, formatScalar(node.value)),
      ])
    case 'Progress': {
      const percent = Math.min(100, Math.max(0, (node.value / node.max) * 100))
      return h('div', { class: 'db-progress' }, [
        h('div', { class: 'db-progress-head' }, [
          h('span', { class: 'db-progress-label' }, node.label),
          h('span', { class: 'db-progress-value' }, `${formatNumber(node.value)} / ${formatNumber(node.max)}`),
        ]),
        h('div', {
          class: 'db-progress-track',
          role: 'progressbar',
          'aria-label': node.label,
          'aria-valuemin': 0,
          'aria-valuemax': node.max,
          'aria-valuenow': node.value,
        }, [
          h('div', { class: 'db-progress-fill', style: { width: `${percent}%` } }),
        ]),
      ])
    }
    case 'Table': {
      const head = h('thead', [
        h('tr', node.columns.map((column, index) => h('th', { key: index, scope: 'col' }, column))),
      ])
      const body = h('tbody', node.rows.length > 0
        ? node.rows.map((row, rowIndex) => h('tr', { key: rowIndex }, row.map((cell, cellIndex) =>
            h('td', {
              key: cellIndex,
              class: typeof cell === 'number' ? 'is-number' : undefined,
            }, formatScalar(cell)))))
        : [h('tr', [h('td', { class: 'db-empty', colspan: node.columns.length }, '暂无数据')])])
      return h('div', { class: 'db-table-wrap' }, [
        h('table', { class: 'db-table' }, [head, body]),
      ])
    }
    case 'BarChart':
      return renderBarChart(node)
  }
}

export default defineComponent({
  name: 'DataBlock',
  props: {
    source: { type: String, required: true },
    streaming: { type: Boolean, required: true },
  },
  setup(props) {
    const showSource = ref(false)
    const parsed = computed(() => (props.streaming ? null : parseDataBlock(props.source)))
    watch([() => props.source, () => props.streaming], () => {
      showSource.value = false
    })
    return () => {
      if (props.streaming) {
        return h('div', { class: 'data-block' }, [
          h('div', { class: 'db-streaming', role: 'status', 'aria-busy': 'true' }, [
            h('span', { class: 'db-streaming-dot', 'aria-hidden': 'true' }),
            h('span', null, '正在生成数据视图…'),
          ]),
        ])
      }
      const result = parsed.value
      if (!result || !result.ok) {
        return h('div', { class: 'data-block' }, [
          h(CodeBlock, {
            code: props.source,
            language: SOURCE_LANGUAGE,
            streaming: false,
          }),
        ])
      }
      const toggle = h('div', { class: 'db-toolbar' }, [
        h('button', {
          type: 'button',
          class: 'db-toggle',
          'aria-pressed': showSource.value ? 'true' : 'false',
          onClick: () => {
            showSource.value = !showSource.value
          },
        }, showSource.value ? '查看视图' : '查看源码'),
      ])
      const body = showSource.value
        ? h(CodeBlock, { code: props.source, language: SOURCE_LANGUAGE, streaming: false })
        : h('div', { class: 'db-view' }, [renderNode(result.node)])
      return h('div', { class: 'data-block' }, [toggle, body])
    }
  },
})
</script>

<style scoped>
.data-block {
  min-width: 0;
  max-width: 100%;
  color: var(--art-gray-900);
  font-size: 14px;
  line-height: 1.5;
}

.db-view,
.db-stack,
.db-card-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.db-toolbar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 8px;
}

.db-toggle {
  min-height: 32px;
  padding: 0 12px;
  font: inherit;
  font-size: 12px;
  color: var(--art-gray-700);
  cursor: pointer;
  background: var(--default-box-color);
  border: 1px solid var(--default-border);
  border-radius: calc(var(--custom-radius) / 3 + 2px);
  transition: color 0.2s, background-color 0.2s, border-color 0.2s;
}

.db-toggle:hover {
  color: var(--art-gray-900);
  background: var(--art-hover-color);
}

.db-toggle:focus-visible {
  outline: 2px solid var(--theme-color);
  outline-offset: 2px;
}

.db-streaming {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  font-size: 12px;
  color: var(--art-gray-600);
  background: var(--art-gray-100);
  border: 1px dashed var(--default-border-dashed);
  border-radius: var(--custom-radius);
}

.db-streaming-dot {
  width: 8px;
  height: 8px;
  background: var(--theme-color);
  border-radius: 50%;
}

.db-card {
  min-width: 0;
  padding: 16px;
  background: var(--default-box-color);
  border: 1px solid var(--art-card-border);
  border-radius: calc(var(--custom-radius) + 4px);
}

.db-card-title {
  margin: 0 0 12px;
  font-size: 18px;
  font-weight: 500;
  line-height: 1.3;
  color: var(--art-gray-900);
  overflow-wrap: anywhere;
}

.db-text {
  margin: 0;
  color: var(--art-gray-800);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.db-badge {
  display: inline-flex;
  align-items: center;
  width: fit-content;
  max-width: 100%;
  padding: 4px 8px;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  overflow-wrap: anywhere;
  border: 1px solid transparent;
  border-radius: calc(var(--custom-radius) / 2);
}

.db-badge.is-success {
  color: color-mix(in srgb, var(--art-success) 55%, var(--art-gray-900));
  background: color-mix(in srgb, var(--art-success) 14%, transparent);
  border-color: color-mix(in srgb, var(--art-success) 32%, transparent);
}

.db-badge.is-warning {
  color: color-mix(in srgb, var(--art-warning) 55%, var(--art-gray-900));
  background: color-mix(in srgb, var(--art-warning) 14%, transparent);
  border-color: color-mix(in srgb, var(--art-warning) 32%, transparent);
}

.db-badge.is-error {
  color: color-mix(in srgb, var(--art-error) 55%, var(--art-gray-900));
  background: color-mix(in srgb, var(--art-error) 14%, transparent);
  border-color: color-mix(in srgb, var(--art-error) 32%, transparent);
}

.db-badge.is-info {
  color: color-mix(in srgb, var(--art-info) 55%, var(--art-gray-900));
  background: color-mix(in srgb, var(--art-info) 14%, transparent);
  border-color: color-mix(in srgb, var(--art-info) 32%, transparent);
}

.db-badge.is-neutral {
  color: var(--art-gray-700);
  background: var(--art-gray-100);
  border-color: var(--default-border);
}

.db-stat {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 12px 16px;
  background: var(--art-gray-100);
  border: 1px solid var(--art-card-border);
  border-radius: var(--custom-radius);
}

.db-stat-label {
  font-size: 12px;
  color: var(--art-gray-600);
  overflow-wrap: anywhere;
}

.db-stat-value {
  font-size: 24px;
  font-weight: 500;
  line-height: 1.3;
  color: var(--art-gray-900);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.db-progress {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.db-progress-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px 12px;
}

.db-progress-label {
  flex: 1 1 160px;
  min-width: 0;
  color: var(--art-gray-800);
  overflow-wrap: anywhere;
}

.db-progress-value {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  font-size: 12px;
  color: var(--art-gray-600);
  font-variant-numeric: tabular-nums;
  text-align: right;
  overflow-wrap: anywhere;
}

.db-progress-track {
  width: 100%;
  height: 8px;
  overflow: hidden;
  background: var(--art-gray-200);
  border-radius: 4px;
}

.db-progress-fill {
  height: 100%;
  background: var(--theme-color);
  border-radius: inherit;
  transition: width 0.2s;
}

.db-table-wrap {
  max-width: 100%;
  overflow-x: auto;
  border: 1px solid var(--default-border);
  border-radius: var(--custom-radius);
}

.db-table {
  width: 100%;
  font-size: 14px;
  line-height: 1.4;
  color: var(--art-gray-900);
  border-collapse: collapse;
}

.db-table th {
  padding: 8px 12px;
  font-size: 12px;
  font-weight: 500;
  color: var(--art-gray-600);
  text-align: left;
  white-space: nowrap;
  background: var(--art-gray-100);
  border-bottom: 1px solid var(--default-border);
}

.db-table td {
  padding: 8px 12px;
  vertical-align: top;
  border-bottom: 1px solid var(--default-border);
  overflow-wrap: anywhere;
}

.db-table tbody tr:last-child td {
  border-bottom: 0;
}

.db-table td.is-number {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.db-table td.db-empty {
  padding: 16px 12px;
  color: var(--art-gray-600);
  text-align: center;
}

.db-chart {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  max-width: 100%;
  padding: 12px 16px;
  background: var(--default-box-color);
  border: 1px solid var(--art-card-border);
  border-radius: var(--custom-radius);
  overflow-wrap: anywhere;
}

.db-chart-unit {
  max-width: 100%;
  font-size: 12px;
  color: var(--art-gray-600);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.db-chart-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  min-width: 0;
  max-width: 100%;
}

.db-chart-legend-item {
  display: inline-flex;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
  font-size: 12px;
  color: var(--art-gray-700);
}

.db-chart-legend-name {
  min-width: 0;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.db-chart-dot {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  margin-top: 4px;
  border-radius: 4px;
}

.db-chart-scroll {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  overflow-x: auto;
}

.db-chart-plot {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  width: max-content;
  min-width: 100%;
  padding-top: 4px;
}

.db-chart-group {
  display: flex;
  flex: 1 0 auto;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  min-width: 64px;
}

.db-chart-bars {
  display: flex;
  align-items: flex-end;
  gap: 4px;
  height: 160px;
}

.db-chart-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  height: 100%;
  min-width: 32px;
  max-width: 96px;
}

.db-chart-value {
  max-width: 96px;
  font-size: 12px;
  line-height: 16px;
  color: var(--art-gray-600);
  font-variant-numeric: tabular-nums;
  text-align: center;
  overflow-wrap: anywhere;
}

.db-chart-bar {
  width: 20px;
  border-radius: 4px 4px 0 0;
}

.db-chart-label {
  max-width: 96px;
  min-height: 32px;
  font-size: 12px;
  line-height: 16px;
  color: var(--art-gray-700);
  text-align: center;
  overflow-wrap: anywhere;
}

.db-chart-dot.series-0,
.db-chart-bar.series-0 {
  background: var(--theme-color);
}

.db-chart-dot.series-1,
.db-chart-bar.series-1 {
  background: var(--art-success);
}

.db-chart-dot.series-2,
.db-chart-bar.series-2 {
  background: var(--art-warning);
}

.db-chart-dot.series-3,
.db-chart-bar.series-3 {
  background: var(--art-danger);
}

@media (max-width: 500px) {
  .db-card,
  .db-chart {
    padding: 12px;
  }

  .db-stat {
    padding: 12px;
  }

  .db-progress-value {
    flex-basis: 100%;
    text-align: left;
  }
}
</style>
