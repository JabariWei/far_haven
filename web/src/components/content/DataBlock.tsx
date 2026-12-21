import React, { useEffect, useMemo, useState } from 'react'
import {
  RiAlertLine,
  RiArrowDownSLine,
  RiCheckLine,
  RiCloseCircleLine,
  RiErrorWarningLine,
  RiInformationLine,
  RiLoader4Line,
  RiSubtractLine,
  RiTimeLine
} from '@remixicon/react'
import {
  formatNumber,
  parseDataBlock,
  type BarChartNode,
  type CalloutNode,
  type DetailsNode,
  type GanttNode,
  type HeatmapNode,
  type KeyValueNode,
  type LineChartNode,
  type RowNode,
  type Scalar,
  type StatNode,
  type StepStatus,
  type StepsNode,
  type TableCell,
  type TabsNode,
  type Tone,
  type UiNode,
  type WaterfallNode
} from '@/content/data-block'
import { CodeBlock } from './CodeBlock'

export interface DataBlockProps {
  source: string
  streaming: boolean
}

const SOURCE_LANGUAGE = 'openui-lang'
const BAR_HEIGHT = 120

const SERIES_COLORS = [
  'var(--primary-base)',
  'var(--status-success)',
  'var(--status-warning)',
  'var(--status-error)'
]

function formatScalar(value: Scalar): string {
  return typeof value === 'number' ? formatNumber(value) : value
}

function toneVar(tone: Tone): string | null {
  switch (tone) {
    case 'success':
      return 'var(--status-success)'
    case 'warning':
      return 'var(--status-warning)'
    case 'error':
      return 'var(--status-error)'
    case 'info':
      return 'var(--status-info, var(--primary-base))'
    default:
      return null
  }
}

function badgeColors(tone: Tone): React.CSSProperties {
  const token = toneVar(tone)
  if (!token) {
    return {
      color: 'var(--surface-foreground)',
      backgroundColor: 'var(--surface-muted)',
      borderColor: 'var(--interactive-border)'
    }
  }
  return {
    color: token,
    backgroundColor: `color-mix(in srgb, ${token} 12%, transparent)`,
    borderColor: `color-mix(in srgb, ${token} 32%, transparent)`
  }
}

function Sparkline({
  values,
  color = 'var(--primary-base)',
  width = 88,
  height = 24
}: {
  values: number[]
  color?: string
  width?: number
  height?: number
}) {
  if (values.length < 2) return null
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const pad = 2
  const pts = values.map((v, i) => {
    const x = pad + (i / (values.length - 1)) * (width - pad * 2)
    const y = height - pad - ((v - min) / span) * (height - pad * 2)
    return `${x.toFixed(1)},${y.toFixed(1)}`
  })
  const first = pts[0]
  const last = pts[pts.length - 1]
  const areaPath = `M ${first} L ${pts.join(' L ')} L ${(width - pad).toFixed(1)},${(height - pad).toFixed(1)} L ${pad.toFixed(1)},${(height - pad).toFixed(1)} Z`
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="block shrink-0 overflow-visible"
      aria-hidden="true"
    >
      <path d={areaPath} fill={color} fillOpacity={0.14} />
      <polyline
        points={pts.join(' ')}
        fill="none"
        stroke={color}
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx={last.split(',')[0]}
        cy={last.split(',')[1]}
        r={2}
        fill={color}
      />
    </svg>
  )
}

function DonutChartView({ node }: { node: BarChartNode }) {
  const values = node.series[0]?.values ?? []
  const total = values.reduce((acc, v) => acc + v, 0)
  const size = 148
  const stroke = 22
  const radius = (size - stroke) / 2
  const cx = size / 2
  const cy = size / 2
  const circumference = 2 * Math.PI * radius
  let offset = 0

  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-6 rounded-xl border p-4"
      style={{
        borderColor: 'var(--interactive-border)',
        backgroundColor: 'var(--surface-elevated)'
      }}
      role="group"
      aria-label={`环形图：${node.series[0]?.name ?? ''}`}
    >
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
          <circle
            cx={cx}
            cy={cy}
            r={radius}
            fill="none"
            stroke="var(--surface-muted)"
            strokeWidth={stroke}
          />
          {total > 0 &&
            values.map((value, idx) => {
              const frac = value / total
              const dash = frac * circumference
              const currentOffset = offset
              offset += dash
              const color = SERIES_COLORS[idx % SERIES_COLORS.length]
              return (
                <circle
                  key={idx}
                  cx={cx}
                  cy={cy}
                  r={radius}
                  fill="none"
                  stroke={color}
                  strokeWidth={stroke}
                  strokeDasharray={`${dash.toFixed(2)} ${(circumference - dash).toFixed(2)}`}
                  strokeDashoffset={(-currentOffset).toFixed(2)}
                >
                  <title>
                    {node.labels[idx]}: {formatNumber(value)}
                    {node.unit ?? ''} ({(frac * 100).toFixed(1)}%)
                  </title>
                </circle>
              )
            })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span
            className="font-semibold tabular-nums"
            style={{ fontSize: '18px', color: 'var(--surface-foreground)' }}
          >
            {formatNumber(Number(total.toFixed(2)))}
            {node.unit ?? ''}
          </span>
          <span style={{ fontSize: 'var(--text-micro, 11px)', color: 'var(--surface-muted-foreground)' }}>
            {node.series[0]?.name ?? '总计'}
          </span>
        </div>
      </div>

      <div className="flex min-w-40 flex-1 flex-col gap-2">
        {node.labels.map((label, idx) => {
          const val = values[idx] ?? 0
          const pct = total > 0 ? ((val / total) * 100).toFixed(1) : '0.0'
          return (
            <div key={idx} className="flex items-center justify-between gap-4">
              <span
                className="inline-flex items-center gap-2 truncate"
                style={{ fontSize: 'var(--text-meta, 12.5px)', color: 'var(--surface-foreground)' }}
              >
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-sm"
                  style={{ backgroundColor: SERIES_COLORS[idx % SERIES_COLORS.length] }}
                  aria-hidden="true"
                />
                <span className="truncate">{label}</span>
              </span>
              <span
                className="shrink-0 tabular-nums"
                style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-muted-foreground)' }}
              >
                {formatNumber(val)}
                {node.unit ?? ''} · {pct}%
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function BarChartView({ node }: { node: BarChartNode }) {
  if (node.whole && node.series.length === 1) {
    return <DonutChartView node={node} />
  }
  let max = 0
  for (const series of node.series) {
    for (const value of series.values) max = Math.max(max, value)
  }
  const names = node.series.map((s) => s.name).join(', ')
  return (
    <div
      className="flex min-w-0 flex-col gap-3 rounded-xl border p-3.5"
      style={{
        borderColor: 'var(--interactive-border)',
        backgroundColor: 'var(--surface-elevated)'
      }}
      role="group"
      aria-label={`柱状图：${names}`}
    >
      {node.unit && (
        <div style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-muted-foreground)' }}>
          单位：{node.unit}
        </div>
      )}
      <div className="flex flex-wrap gap-3">
        {node.series.map((series, index) => (
          <span
            key={index}
            className="inline-flex items-center gap-1.5"
            style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-foreground)' }}
          >
            <span
              className="h-2 w-2 shrink-0 rounded-sm"
              style={{ backgroundColor: SERIES_COLORS[index % SERIES_COLORS.length] }}
              aria-hidden="true"
            />
            <span>{series.name}</span>
          </span>
        ))}
      </div>
      <div className="w-full min-w-0 overflow-x-auto">
        <div className="flex min-w-full w-max items-start gap-4 pt-1">
          {node.labels.map((label, labelIndex) => (
            <div key={labelIndex} className="flex min-w-16 flex-1 flex-col items-center gap-2">
              <div className="flex h-40 items-end gap-1">
                {node.series.map((series, seriesIndex) => {
                  const value = series.values[labelIndex] ?? 0
                  const height = max > 0 ? Math.round((value / max) * BAR_HEIGHT) : 0
                  return (
                    <div
                      key={seriesIndex}
                      className="flex h-full min-w-8 flex-col items-center justify-end gap-1"
                      title={`${label} · ${series.name}: ${formatNumber(value)}${node.unit ?? ''}`}
                    >
                      <span
                        className="tabular-nums"
                        style={{
                          fontSize: 'var(--text-micro, 11px)',
                          color: 'var(--surface-muted-foreground)'
                        }}
                      >
                        {formatNumber(value)}
                        {node.unit ?? ''}
                      </span>
                      <div
                        className="w-5 rounded-t"
                        style={{
                          height: `${height}px`,
                          backgroundColor: SERIES_COLORS[seriesIndex % SERIES_COLORS.length]
                        }}
                      />
                    </div>
                  )
                })}
              </div>
              <div
                className="max-w-24 text-center"
                style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-muted-foreground)' }}
              >
                {label}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function LineChartView({ node }: { node: LineChartNode }) {
  const numericVals: number[] = []
  for (const s of node.series) {
    for (const v of s.values) {
      if (v !== null) numericVals.push(v)
    }
  }
  const minVal = numericVals.length ? Math.min(0, ...numericVals) : 0
  const maxVal = numericVals.length ? Math.max(...numericVals) : 1
  const span = maxVal - minVal || 1

  const svgW = 520
  const svgH = 180
  const padL = 44
  const padR = 18
  const padT = 16
  const padB = 30
  const plotW = svgW - padL - padR
  const plotH = svgH - padT - padB

  const xOf = (idx: number) =>
    node.labels.length <= 1
      ? padL + plotW / 2
      : padL + (idx / (node.labels.length - 1)) * plotW
  const yOf = (val: number) => padT + plotH - ((val - minVal) / span) * plotH

  const gridTicks = [0, 0.5, 1]
  const single = node.series.length === 1

  return (
    <div
      className="flex min-w-0 flex-col gap-2.5 rounded-xl border p-3.5"
      style={{
        borderColor: 'var(--interactive-border)',
        backgroundColor: 'var(--surface-elevated)'
      }}
      role="group"
      aria-label={`折线图：${node.series.map((s) => s.name).join(', ')}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-3">
          {node.series.map((s, idx) => (
            <span
              key={idx}
              className="inline-flex items-center gap-1.5"
              style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-foreground)' }}
            >
              <span
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: SERIES_COLORS[idx % SERIES_COLORS.length] }}
                aria-hidden="true"
              />
              <span>{s.name}</span>
            </span>
          ))}
        </div>
        {node.unit && (
          <span style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-muted-foreground)' }}>
            单位：{node.unit}
          </span>
        )}
      </div>

      <div className="w-full overflow-x-auto">
        <svg viewBox={`0 0 ${svgW} ${svgH}`} className="h-auto w-full min-w-[320px]">
          {gridTicks.map((t) => {
            const val = minVal + span * t
            const y = yOf(val)
            return (
              <g key={t}>
                <line
                  x1={padL}
                  y1={y}
                  x2={svgW - padR}
                  y2={y}
                  stroke="var(--interactive-border)"
                  strokeDasharray={t === 0 ? undefined : '3 3'}
                />
                <text
                  x={padL - 8}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="10.5"
                  fill="var(--surface-muted-foreground)"
                >
                  {formatNumber(Number(val.toFixed(2)))}
                </text>
              </g>
            )
          })}

          {node.labels.map((label, idx) => (
            <text
              key={idx}
              x={xOf(idx)}
              y={svgH - 8}
              textAnchor="middle"
              fontSize="10.5"
              fill="var(--surface-muted-foreground)"
            >
              {label}
            </text>
          ))}

          {node.series.map((s, sIdx) => {
            const color = SERIES_COLORS[sIdx % SERIES_COLORS.length]
            const segments: Array<Array<{ x: number; y: number; v: number; label: string }>> = []
            let current: Array<{ x: number; y: number; v: number; label: string }> = []
            s.values.forEach((v, idx) => {
              if (v === null) {
                if (current.length) segments.push(current)
                current = []
              } else {
                current.push({ x: xOf(idx), y: yOf(v), v, label: node.labels[idx] ?? '' })
              }
            })
            if (current.length) segments.push(current)

            return (
              <g key={sIdx}>
                {single &&
                  segments.map((seg, segIdx) => {
                    if (seg.length < 2) return null
                    const baseY = yOf(minVal)
                    const d = [
                      `M ${seg[0].x.toFixed(1)},${baseY.toFixed(1)}`,
                      ...seg.map((p) => `L ${p.x.toFixed(1)},${p.y.toFixed(1)}`),
                      `L ${seg[seg.length - 1].x.toFixed(1)},${baseY.toFixed(1)}`,
                      'Z'
                    ].join(' ')
                    return <path key={segIdx} d={d} fill={color} fillOpacity={0.14} />
                  })}
                {segments.map((seg, segIdx) =>
                  seg.length >= 2 ? (
                    <polyline
                      key={segIdx}
                      points={seg.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
                      fill="none"
                      stroke={color}
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ) : null
                )}
                {segments.flat().map((p, pIdx) => (
                  <circle key={pIdx} cx={p.x} cy={p.y} r={3.2} fill={color}>
                    <title>
                      {p.label} · {s.name}: {formatNumber(p.v)}
                      {node.unit ?? ''}
                    </title>
                  </circle>
                ))}
              </g>
            )
          })}
        </svg>
      </div>
    </div>
  )
}

function HeatmapView({ node }: { node: HeatmapNode }) {
  let min = Infinity
  let max = -Infinity
  for (const row of node.series) {
    for (const v of row.values) {
      min = Math.min(min, v)
      max = Math.max(max, v)
    }
  }
  const hasNeg = min < 0
  const maxAbs = Math.max(Math.abs(min), Math.abs(max), 1)
  const span = max - min || 1

  const cellBg = (v: number) => {
    if (hasNeg) {
      const ratio = Math.round((Math.abs(v) / maxAbs) * 70)
      if (v > 0) return `color-mix(in srgb, var(--status-success) ${ratio}%, var(--surface-muted))`
      if (v < 0) return `color-mix(in srgb, var(--status-error) ${ratio}%, var(--surface-muted))`
      return 'var(--surface-muted)'
    }
    const ratio = Math.round(10 + ((v - min) / span) * 65)
    return `color-mix(in srgb, var(--primary-base) ${ratio}%, var(--surface-muted))`
  }

  return (
    <div
      className="max-w-full overflow-x-auto rounded-xl border p-3.5"
      style={{
        borderColor: 'var(--interactive-border)',
        backgroundColor: 'var(--surface-elevated)'
      }}
      role="group"
      aria-label="热力图"
    >
      {node.unit && (
        <div className="mb-2" style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-muted-foreground)' }}>
          单位：{node.unit}
        </div>
      )}
      <table className="w-full border-separate border-spacing-1">
        <thead>
          <tr>
            <th className="w-24" />
            {node.labels.map((label, idx) => (
              <th
                key={idx}
                className="px-2 py-1 text-center font-medium"
                style={{ fontSize: 'var(--text-micro, 11px)', color: 'var(--surface-muted-foreground)' }}
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {node.series.map((row, rIdx) => (
            <tr key={rIdx}>
              <th
                className="pr-2 text-right font-medium whitespace-nowrap"
                style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-foreground)' }}
              >
                {row.name}
              </th>
              {row.values.map((v, cIdx) => {
                const strong = hasNeg ? Math.abs(v) / maxAbs > 0.55 : (v - min) / span > 0.6
                return (
                  <td
                    key={cIdx}
                    className="min-w-12 rounded-md px-2 py-2 text-center font-medium tabular-nums"
                    style={{
                      backgroundColor: cellBg(v),
                      color: strong ? '#ffffff' : 'var(--surface-foreground)',
                      fontSize: 'var(--text-micro, 11px)'
                    }}
                    title={`${row.name} · ${node.labels[cIdx]}: ${formatNumber(v)}${node.unit ?? ''}`}
                  >
                    {formatNumber(v)}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function WaterfallView({ node }: { node: WaterfallNode }) {
  interface WBar {
    label: string
    from: number
    to: number
    display: string
    kind: 'total' | 'pos' | 'neg'
  }
  const bars: WBar[] = []
  let running = node.start
  bars.push({
    label: node.startLabel,
    from: 0,
    to: node.start,
    display: formatNumber(node.start),
    kind: 'total'
  })
  for (const ch of node.changes) {
    const next = running + ch.delta
    bars.push({
      label: ch.label,
      from: Math.min(running, next),
      to: Math.max(running, next),
      display: `${ch.delta >= 0 ? '+' : ''}${formatNumber(ch.delta)}`,
      kind: ch.delta >= 0 ? 'pos' : 'neg'
    })
    running = next
  }
  bars.push({
    label: node.endLabel,
    from: 0,
    to: running,
    display: formatNumber(running),
    kind: 'total'
  })

  const min = Math.min(0, ...bars.map((b) => Math.min(b.from, b.to)))
  const max = Math.max(1, ...bars.map((b) => Math.max(b.from, b.to)))
  const span = max - min || 1
  const chartH = 140

  return (
    <div
      className="flex min-w-0 flex-col gap-2 rounded-xl border p-3.5"
      style={{
        borderColor: 'var(--interactive-border)',
        backgroundColor: 'var(--surface-elevated)'
      }}
      role="group"
      aria-label="瀑布图"
    >
      {node.unit && (
        <div style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-muted-foreground)' }}>
          单位：{node.unit}
        </div>
      )}
      <div className="w-full overflow-x-auto">
        <div className="flex min-w-full w-max items-end gap-3 pt-4">
          {bars.map((bar, idx) => {
            const bottomPx = Math.round(((Math.min(bar.from, bar.to) - min) / span) * chartH)
            const heightPx = Math.max(4, Math.round((Math.abs(bar.to - bar.from) / span) * chartH))
            const color =
              bar.kind === 'pos'
                ? 'var(--status-success)'
                : bar.kind === 'neg'
                  ? 'var(--status-error)'
                  : 'var(--primary-base)'
            return (
              <div key={idx} className="flex min-w-16 flex-1 flex-col items-center gap-1.5">
                <div className="relative w-full" style={{ height: `${chartH}px` }}>
                  <div
                    className="absolute left-1/2 flex -translate-x-1/2 flex-col items-center"
                    style={{ bottom: `${bottomPx}px` }}
                    title={`${bar.label}: ${bar.display}${node.unit ?? ''}`}
                  >
                    <span
                      className="mb-1 whitespace-nowrap font-medium tabular-nums"
                      style={{ fontSize: 'var(--text-micro, 11px)', color }}
                    >
                      {bar.display}
                      {node.unit ?? ''}
                    </span>
                    <div
                      className="w-8 rounded-sm"
                      style={{ height: `${heightPx}px`, backgroundColor: color }}
                    />
                  </div>
                </div>
                <span
                  className="max-w-24 text-center"
                  style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-muted-foreground)' }}
                >
                  {bar.label}
                </span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function GanttView({ node }: { node: GanttNode }) {
  const min = Math.min(...node.tasks.map((t) => t.start))
  const max = Math.max(...node.tasks.map((t) => t.end))
  const span = max - min || 1
  const mid = Number(((min + max) / 2).toFixed(1))

  return (
    <div
      className="flex min-w-0 flex-col gap-2.5 rounded-xl border p-3.5"
      style={{
        borderColor: 'var(--interactive-border)',
        backgroundColor: 'var(--surface-elevated)'
      }}
      role="group"
      aria-label="甘特图"
    >
      <div className="flex items-center justify-between gap-2">
        <span style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-muted-foreground)' }}>
          时间跨度：{formatNumber(min)} – {formatNumber(max)}
          {node.unit ?? ''}
        </span>
      </div>
      <div className="flex flex-col gap-2">
        {node.tasks.map((task, idx) => {
          const leftPct = ((task.start - min) / span) * 100
          const widthPct = Math.max(2, ((task.end - task.start) / span) * 100)
          const duration = Number((task.end - task.start).toFixed(2))
          const color = SERIES_COLORS[idx % SERIES_COLORS.length]
          return (
            <div key={idx} className="grid grid-cols-[minmax(80px,140px)_1fr] items-center gap-3">
              <span
                className="truncate text-right"
                style={{ fontSize: 'var(--text-meta, 12.5px)', color: 'var(--surface-foreground)' }}
                title={task.label}
              >
                {task.label}
              </span>
              <div
                className="relative h-6 rounded-md"
                style={{ backgroundColor: 'var(--surface-muted)' }}
                title={`${task.label}: ${formatNumber(task.start)} → ${formatNumber(task.end)}${node.unit ?? ''} (${formatNumber(duration)}${node.unit ?? ''})`}
              >
                <div
                  className="absolute top-0.5 bottom-0.5 flex items-center overflow-hidden rounded px-1.5 font-medium tabular-nums text-white"
                  style={{
                    left: `${leftPct.toFixed(2)}%`,
                    width: `${widthPct.toFixed(2)}%`,
                    backgroundColor: color,
                    fontSize: 'var(--text-micro, 10.5px)'
                  }}
                >
                  <span className="truncate">
                    {formatNumber(duration)}
                    {node.unit ?? ''}
                  </span>
                </div>
              </div>
            </div>
          )
        })}
        <div
          className="grid grid-cols-[minmax(80px,140px)_1fr] items-center gap-3 pt-0.5"
          style={{ fontSize: 'var(--text-micro, 11px)', color: 'var(--surface-muted-foreground)' }}
        >
          <span />
          <div className="flex justify-between tabular-nums">
            <span>
              {formatNumber(min)}
              {node.unit ?? ''}
            </span>
            <span>
              {formatNumber(mid)}
              {node.unit ?? ''}
            </span>
            <span>
              {formatNumber(max)}
              {node.unit ?? ''}
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}

function stepMeta(status?: StepStatus): { color: string; icon: React.ReactNode } {
  switch (status) {
    case 'done':
      return {
        color: 'var(--status-success)',
        icon: <RiCheckLine className="h-3.5 w-3.5" />
      }
    case 'active':
      return {
        color: 'var(--primary-base)',
        icon: <RiLoader4Line className="h-3.5 w-3.5 animate-spin" />
      }
    case 'error':
      return {
        color: 'var(--status-error)',
        icon: <RiCloseCircleLine className="h-3.5 w-3.5" />
      }
    case 'skipped':
      return {
        color: 'var(--surface-muted-foreground)',
        icon: <RiSubtractLine className="h-3.5 w-3.5" />
      }
    default:
      return {
        color: 'var(--surface-muted-foreground)',
        icon: <RiTimeLine className="h-3.5 w-3.5" />
      }
  }
}

function StepsView({ node }: { node: StepsNode }) {
  const isRow = node.direction === 'row'
  return (
    <ol
      className={
        isRow
          ? 'm-0 flex list-none flex-wrap gap-3 p-0'
          : 'm-0 flex list-none flex-col gap-0 p-0'
      }
    >
      {node.items.map((item, idx) => {
        const meta = stepMeta(item.status)
        const isLast = idx === node.items.length - 1
        return (
          <li
            key={idx}
            className={
              isRow
                ? 'flex min-w-36 flex-1 flex-col gap-1 rounded-lg border px-3 py-2.5'
                : 'relative flex gap-3 pb-3 last:pb-0'
            }
            style={
              isRow
                ? {
                    borderColor: 'var(--interactive-border)',
                    backgroundColor: 'var(--surface-muted)'
                  }
                : undefined
            }
          >
            {!isRow && !isLast && (
              <span
                className="absolute top-6 bottom-0 left-3 w-px"
                style={{ backgroundColor: 'var(--interactive-border)' }}
                aria-hidden="true"
              />
            )}
            <div className="flex items-center gap-2">
              <span
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border"
                style={{
                  color: meta.color,
                  borderColor: `color-mix(in srgb, ${meta.color} 35%, transparent)`,
                  backgroundColor: `color-mix(in srgb, ${meta.color} 12%, var(--surface-elevated))`
                }}
                aria-hidden="true"
              >
                {meta.icon}
              </span>
              {isRow && (
                <span
                  className="truncate font-medium"
                  style={{ fontSize: 'var(--text-meta, 12.5px)', color: 'var(--surface-foreground)' }}
                >
                  {item.title}
                </span>
              )}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              {!isRow && (
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className="font-medium"
                    style={{ fontSize: 'var(--text-markdown, 13.5px)', color: 'var(--surface-foreground)' }}
                  >
                    {item.title}
                  </span>
                  {item.duration && (
                    <span
                      className="rounded px-1.5 py-0.5 font-mono tabular-nums"
                      style={{
                        fontSize: 'var(--text-micro, 10.5px)',
                        backgroundColor: 'var(--surface-muted)',
                        color: 'var(--surface-muted-foreground)'
                      }}
                    >
                      {item.duration}
                    </span>
                  )}
                </div>
              )}
              {isRow && item.duration && (
                <span
                  className="font-mono tabular-nums"
                  style={{ fontSize: 'var(--text-micro, 11px)', color: 'var(--surface-muted-foreground)' }}
                >
                  {item.duration}
                </span>
              )}
              {item.description && (
                <p
                  className="m-0"
                  style={{ fontSize: 'var(--text-meta, 12.5px)', color: 'var(--surface-muted-foreground)' }}
                >
                  {item.description}
                </p>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

function CalloutView({ node }: { node: CalloutNode }) {
  const token = toneVar(node.tone) ?? 'var(--surface-muted-foreground)'
  const Icon =
    node.tone === 'warning'
      ? RiAlertLine
      : node.tone === 'error'
        ? RiErrorWarningLine
        : node.tone === 'success'
          ? RiCheckLine
          : RiInformationLine
  return (
    <div
      className="flex gap-2.5 rounded-lg border border-l-[3px] px-3.5 py-2.5"
      style={{
        borderColor: `color-mix(in srgb, ${token} 26%, transparent)`,
        borderLeftColor: token,
        backgroundColor: `color-mix(in srgb, ${token} 8%, transparent)`
      }}
      role="note"
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" style={{ color: token }} aria-hidden="true" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {node.title && (
          <div className="font-medium" style={{ fontSize: 'var(--text-meta, 13px)', color: token }}>
            {node.title}
          </div>
        )}
        <p
          className="m-0 whitespace-pre-wrap"
          style={{ fontSize: 'var(--text-markdown, 13.5px)', color: 'var(--surface-foreground)' }}
        >
          {node.text}
        </p>
      </div>
    </div>
  )
}

function KeyValueView({ node }: { node: KeyValueNode }) {
  return (
    <dl
      className="m-0 grid grid-cols-1 gap-x-6 gap-y-2 rounded-lg border px-3.5 py-3 sm:grid-cols-2"
      style={{
        borderColor: 'var(--interactive-border)',
        backgroundColor: 'var(--surface-muted)'
      }}
    >
      {node.items.map((item, idx) => (
        <div key={idx} className="flex min-w-0 items-baseline justify-between gap-3 border-b pb-1.5 last:border-b-0 sm:border-b-0 sm:pb-0" style={{ borderColor: 'var(--interactive-border)' }}>
          <dt
            className="shrink-0"
            style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-muted-foreground)' }}
          >
            {item.label}
          </dt>
          <dd
            className="m-0 truncate text-right font-medium tabular-nums"
            style={{ fontSize: 'var(--text-meta, 12.5px)', color: 'var(--surface-foreground)' }}
          >
            {formatScalar(item.value)}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function StatView({ node }: { node: StatNode }) {
  const deltaColor = node.tone
    ? toneVar(node.tone) ?? 'var(--surface-muted-foreground)'
    : 'var(--surface-muted-foreground)'
  return (
    <div
      className="flex min-w-0 flex-col gap-1.5 rounded-lg border px-3.5 py-2.5"
      style={{
        borderColor: 'var(--interactive-border)',
        backgroundColor: 'var(--surface-muted)'
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span
          className="truncate"
          style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-muted-foreground)' }}
        >
          {node.label}
        </span>
        {node.delta && (
          <span
            className="shrink-0 rounded px-1.5 py-0.5 font-medium tabular-nums"
            style={{
              fontSize: 'var(--text-micro, 11px)',
              color: deltaColor,
              backgroundColor: `color-mix(in srgb, ${deltaColor} 12%, transparent)`
            }}
          >
            {node.delta}
          </span>
        )}
      </div>
      <div className="flex items-end justify-between gap-2">
        <span
          className="font-semibold leading-tight tabular-nums"
          style={{ fontSize: '22px', color: 'var(--surface-foreground)' }}
        >
          {formatScalar(node.value)}
        </span>
        {node.history && node.history.length >= 2 && (
          <Sparkline
            values={node.history}
            color={node.tone ? toneVar(node.tone) ?? 'var(--primary-base)' : 'var(--primary-base)'}
          />
        )}
      </div>
    </div>
  )
}

function RowView({ node }: { node: RowNode }) {
  const allStats = node.children.length > 0 && node.children.every((c) => c.type === 'Stat')
  if (allStats) {
    return (
      <div
        className="grid min-w-0 gap-2.5"
        style={{
          gridTemplateColumns: 'repeat(auto-fit, minmax(156px, 1fr))'
        }}
      >
        {node.children.map((child, idx) => (
          <UiNodeView key={idx} node={child} />
        ))}
      </div>
    )
  }
  return (
    <div className="flex min-w-0 flex-wrap items-stretch gap-3">
      {node.children.map((child, idx) => (
        <div key={idx} className="min-w-36 flex-1">
          <UiNodeView node={child} />
        </div>
      ))}
    </div>
  )
}

function TabsView({ node }: { node: TabsNode }) {
  const [active, setActive] = useState(0)
  const safeIndex = Math.min(active, Math.max(0, node.tabs.length - 1))
  const current = node.tabs[safeIndex]
  return (
    <div
      className="min-w-0 overflow-hidden rounded-xl border"
      style={{
        borderColor: 'var(--interactive-border)',
        backgroundColor: 'var(--surface-elevated)'
      }}
    >
      <div
        className="flex gap-1 overflow-x-auto border-b px-2 pt-1.5"
        style={{
          borderColor: 'var(--interactive-border)',
          backgroundColor: 'var(--surface-muted)'
        }}
        role="tablist"
      >
        {node.tabs.map((tab, idx) => {
          const isActive = idx === safeIndex
          return (
            <button
              key={idx}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActive(idx)}
              className="relative shrink-0 cursor-pointer rounded-t-md px-3 py-1.5 font-medium transition-colors"
              style={{
                fontSize: 'var(--text-meta, 12.5px)',
                color: isActive ? 'var(--primary-base)' : 'var(--surface-muted-foreground)',
                borderBottom: isActive ? '2px solid var(--primary-base)' : '2px solid transparent'
              }}
            >
              {tab.label}
            </button>
          )
        })}
      </div>
      {current && (
        <div className="flex min-w-0 flex-col gap-3 p-3.5" role="tabpanel">
          {current.children.map((child, idx) => (
            <UiNodeView key={idx} node={child} />
          ))}
        </div>
      )}
    </div>
  )
}

function DetailsView({ node }: { node: DetailsNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div
      className="min-w-0 overflow-hidden rounded-xl border"
      style={{
        borderColor: 'var(--interactive-border)',
        backgroundColor: 'var(--surface-elevated)'
      }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-left font-medium transition-colors hover:bg-[var(--interactive-hover)]"
        style={{ fontSize: 'var(--text-meta, 13px)', color: 'var(--surface-foreground)' }}
      >
        <span>{node.title}</span>
        <RiArrowDownSLine
          className="h-4 w-4 shrink-0 transition-transform duration-150"
          style={{
            color: 'var(--surface-muted-foreground)',
            transform: open ? 'rotate(180deg)' : 'rotate(0deg)'
          }}
        />
      </button>
      {open && (
        <div
          className="flex min-w-0 flex-col gap-3 border-t p-3.5"
          style={{ borderColor: 'var(--interactive-border)' }}
        >
          {node.children.map((child, idx) => (
            <UiNodeView key={idx} node={child} />
          ))}
        </div>
      )}
    </div>
  )
}

function renderTableCell(cell: TableCell) {
  if (Array.isArray(cell)) {
    return <Sparkline values={cell} width={76} height={20} />
  }
  return formatScalar(cell)
}

function UiNodeView({ node }: { node: UiNode }) {
  switch (node.type) {
    case 'Stack':
      return (
        <div className="flex min-w-0 flex-col gap-3">
          {node.children.map((child, idx) => (
            <UiNodeView key={idx} node={child} />
          ))}
        </div>
      )
    case 'Row':
      return <RowView node={node} />
    case 'Card': {
      // Promote leading inline Badge child(ren) into the Card header for crisp layout.
      const headerBadges: UiNode[] = []
      let bodyStart = 0
      while (bodyStart < node.children.length && node.children[bodyStart].type === 'Badge') {
        headerBadges.push(node.children[bodyStart])
        bodyStart += 1
      }
      const bodyChildren = node.children.slice(bodyStart)
      return (
        <section
          className="min-w-0 rounded-xl border p-4"
          style={{
            borderColor: 'var(--interactive-border)',
            backgroundColor: 'var(--surface-elevated)'
          }}
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h4
              className="m-0 font-medium"
              style={{ fontSize: '15px', color: 'var(--surface-foreground)' }}
            >
              {node.title}
            </h4>
            {headerBadges.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {headerBadges.map((b, idx) => (
                  <UiNodeView key={idx} node={b} />
                ))}
              </div>
            )}
          </div>
          {bodyChildren.length > 0 && (
            <div className="flex min-w-0 flex-col gap-3">
              {bodyChildren.map((child, idx) => (
                <UiNodeView key={idx} node={child} />
              ))}
            </div>
          )}
        </section>
      )
    }
    case 'Tabs':
      return <TabsView node={node} />
    case 'Details':
      return <DetailsView node={node} />
    case 'Text':
      return (
        <p
          className="m-0 whitespace-pre-wrap"
          style={{
            fontSize: 'var(--text-markdown, 14px)',
            color: 'var(--surface-foreground)'
          }}
        >
          {node.text}
        </p>
      )
    case 'Badge':
      return (
        <span
          className="inline-flex w-fit max-w-full items-center rounded-md border px-2 py-0.5 font-medium"
          style={{ fontSize: 'var(--text-micro, 11px)', ...badgeColors(node.tone) }}
        >
          {node.text}
        </span>
      )
    case 'Callout':
      return <CalloutView node={node} />
    case 'KeyValue':
      return <KeyValueView node={node} />
    case 'Stat':
      return <StatView node={node} />
    case 'Progress': {
      const percent = Math.min(100, Math.max(0, (node.value / node.max) * 100))
      return (
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <span style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-foreground)' }}>
              {node.label}
            </span>
            <span
              className="tabular-nums"
              style={{ fontSize: 'var(--text-meta, 12px)', color: 'var(--surface-muted-foreground)' }}
            >
              {formatNumber(node.value)} / {formatNumber(node.max)}
            </span>
          </div>
          <div
            className="h-2 w-full overflow-hidden rounded-full"
            style={{ backgroundColor: 'var(--surface-muted)' }}
            role="progressbar"
            aria-label={node.label}
            aria-valuemin={0}
            aria-valuemax={node.max}
            aria-valuenow={node.value}
          >
            <div
              className="h-full rounded-full transition-all duration-200"
              style={{ width: `${percent}%`, backgroundColor: 'var(--primary-base)' }}
            />
          </div>
        </div>
      )
    }
    case 'Table':
      return (
        <div
          className="max-w-full overflow-x-auto rounded-lg border"
          style={{ borderColor: 'var(--interactive-border)' }}
        >
          <table className="w-full border-collapse" style={{ fontSize: 'var(--text-markdown, 13.5px)' }}>
            <thead>
              <tr>
                {node.columns.map((column, index) => (
                  <th
                    key={index}
                    scope="col"
                    className="whitespace-nowrap border-b px-3 py-2 text-left font-medium"
                    style={{
                      borderColor: 'var(--interactive-border)',
                      backgroundColor: 'var(--surface-muted)',
                      color: 'var(--surface-muted-foreground)',
                      fontSize: 'var(--text-meta, 12px)'
                    }}
                  >
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {node.rows.length > 0 ? (
                node.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {row.map((cell, cellIndex) => (
                      <td
                        key={cellIndex}
                        className="border-b px-3 py-2 align-middle last:border-b-0"
                        style={{
                          borderColor: 'var(--interactive-border)',
                          color: 'var(--surface-foreground)',
                          textAlign: typeof cell === 'number' ? 'right' : 'left',
                          fontVariantNumeric: typeof cell === 'number' ? 'tabular-nums' : undefined
                        }}
                      >
                        {renderTableCell(cell)}
                      </td>
                    ))}
                  </tr>
                ))
              ) : (
                <tr>
                  <td
                    colSpan={node.columns.length}
                    className="px-3 py-4 text-center"
                    style={{ color: 'var(--surface-muted-foreground)' }}
                  >
                    暂无数据
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )
    case 'Steps':
      return <StepsView node={node} />
    case 'BarChart':
      return <BarChartView node={node} />
    case 'LineChart':
      return <LineChartView node={node} />
    case 'Heatmap':
      return <HeatmapView node={node} />
    case 'Waterfall':
      return <WaterfallView node={node} />
    case 'Gantt':
      return <GanttView node={node} />
  }
}

export const DataBlock: React.FC<DataBlockProps> = React.memo(function DataBlock({
  source,
  streaming
}) {
  const [showSource, setShowSource] = useState(false)

  useEffect(() => {
    setShowSource(false)
  }, [source, streaming])

  const parsed = useMemo(
    () => (streaming ? null : parseDataBlock(source)),
    [source, streaming]
  )

  if (streaming) {
    return (
      <div
        className="my-2 flex items-center gap-2 rounded-xl border border-dashed px-4 py-3"
        style={{
          borderColor: 'var(--interactive-border)',
          backgroundColor: 'var(--surface-muted)',
          fontSize: 'var(--text-meta, 12px)',
          color: 'var(--surface-muted-foreground)'
        }}
        role="status"
        aria-busy="true"
      >
        <span
          className="h-2 w-2 animate-pulse rounded-full"
          style={{ backgroundColor: 'var(--primary-base)' }}
        />
        <span>正在渲染数据卡片…</span>
      </div>
    )
  }

  if (!parsed || !parsed.ok) {
    return <CodeBlock code={source} language={SOURCE_LANGUAGE} streaming={false} />
  }

  return (
    <div className="my-2 min-w-0 max-w-full">
      <div className="mb-1.5 flex justify-end">
        <button
          type="button"
          onClick={() => setShowSource((v) => !v)}
          className="cursor-pointer rounded-md border px-2.5 py-1 transition-colors hover:bg-[var(--interactive-hover)]"
          style={{
            borderColor: 'var(--interactive-border)',
            backgroundColor: 'var(--surface-elevated)',
            color: 'var(--surface-muted-foreground)',
            fontSize: 'var(--text-micro, 11px)'
          }}
          aria-pressed={showSource}
        >
          {showSource ? '查看视图' : '查看源码'}
        </button>
      </div>
      {showSource ? (
        <CodeBlock code={source} language={SOURCE_LANGUAGE} streaming={false} />
      ) : (
        <UiNodeView node={parsed.node} />
      )}
    </div>
  )
})

export default DataBlock
