import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Limit, Snapshot } from '../types'

const snapshot = atom({ plugin: 'limit-band', key: 'snapshot' } as const, null)

const NAMES: Record<string, string> = {
  five_hour: '5 Std.',
  seven_day: 'Woche',
  spend_limit: 'Ausgaben',
}

function tokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`
  return String(n)
}

function colorFor(percent: number): 'error' | 'warning' | 'success' {
  if (percent >= 90) return 'error'
  if (percent >= 70) return 'warning'
  return 'success'
}

const BAR = 14

function filled(percent: number): number {
  return Math.max(0, Math.min(BAR, Math.round((percent / 100) * BAR)))
}

function resetTime(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const now = new Date()
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const sameDay = d.toDateString() === now.toDateString()
  return sameDay ? ` bis ${hm}` : ` bis ${d.getDate()}.${d.getMonth() + 1}. ${hm}`
}

function toSnapshot(ctx: { tokens?: number; window: number; percent?: number }, limits: Limit[]): Snapshot {
  return {
    contextTokens: ctx.tokens,
    contextWindow: ctx.window,
    contextPercent: ctx.percent,
    limits: limits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt })),
  }
}

type Meter = { key: string; label: string; percent: number; value: string; hint: string }

const GRADIENTS: Record<'success' | 'warning' | 'error', [string, string]> = {
  success: ['#2ea043', '#56d364'],
  warning: ['#d29922', '#f2cc60'],
  error: ['#da3633', '#ff7b72'],
}

function esc(t: string): string {
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

const SVG_W = 760
const SVG_H = 44

function meterSvg(meters: Meter[]): string {
  const gap = 36
  const col = (SVG_W - gap * (meters.length - 1)) / meters.length
  const defs = (Object.keys(GRADIENTS) as (keyof typeof GRADIENTS)[])
    .map(k => `<linearGradient id="g-${k}" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="${GRADIENTS[k][0]}"/><stop offset="1" stop-color="${GRADIENTS[k][1]}"/></linearGradient>`)
    .join('')
  const body = meters
    .map((m, i) => {
      const x = i * (col + gap)
      const p = Math.max(0, Math.min(100, m.percent))
      const w = p <= 0 ? 0 : Math.max(8, (col * p) / 100)
      const c = colorFor(m.percent)
      const valueClass = m.percent >= 70 ? `v ${c}` : 'v'
      return (
        `<g transform="translate(${x.toFixed(1)},0)">` +
        `<text x="0" y="15" class="l">${esc(m.label)}` +
        (m.hint ? `<tspan class="h" dx="8">${esc(m.hint)}</tspan>` : '') +
        `</text>` +
        `<text x="${col.toFixed(1)}" y="15" text-anchor="end" class="${valueClass}">${esc(m.value)}</text>` +
        `<rect x="0" y="25" width="${col.toFixed(1)}" height="8" rx="4" class="t"/>` +
        (w > 0 ? `<rect x="0" y="25" width="${w.toFixed(1)}" height="8" rx="4" fill="url(#g-${c})"/>` : '') +
        `</g>`
      )
    })
    .join('')
  const style =
    `text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;font-size:12.5px}` +
    `.l{fill:#57606a;font-weight:500}.h{fill:#8c959f;font-weight:400}.v{fill:#1f2328;font-weight:650}` +
    `.t{fill:#8c959f;fill-opacity:.22}.warning{fill:#9a6700}.error{fill:#cf222e}` +
    `@media (prefers-color-scheme:dark){.l{fill:#b1bac4}.h{fill:#7d8590}.v{fill:#e6edf3}.t{fill:#ffffff;fill-opacity:.09}.warning{fill:#e3b341}.error{fill:#ff7b72}}`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SVG_W} ${SVG_H}" width="${SVG_W}" height="${SVG_H}"><defs>${defs}<style>${style}</style></defs>${body}</svg>`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    const u = await $.session.usage()
    await update($, snapshot, () => toSnapshot(u.context, u.rateLimits))
    return result
  })

  on('session.measure', async ($, e, next) => {
    await update($, snapshot, () => toSnapshot(e.context, e.rateLimits))
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const snap = await read($, snapshot)
    if (e.props.hasSurvey || snap === null) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    const ctxPct = snap.contextPercent ?? (snap.contextTokens !== undefined ? (snap.contextTokens / snap.contextWindow) * 100 : 0)
    const ctxHint =
      snap.contextTokens !== undefined
        ? `${tokens(snap.contextTokens)} von ${tokens(snap.contextWindow)}`
        : `von ${tokens(snap.contextWindow)}`

    const meters: Meter[] = [
      { key: 'ctx', label: 'Kontext', percent: ctxPct, value: `${Math.round(ctxPct)}%`, hint: ctxHint },
      ...snap.limits.map(l => ({
        key: l.kind,
        label: NAMES[l.kind] ?? l.kind,
        percent: l.percentUsed,
        value: `${Math.round(l.percentUsed)}%`,
        hint: resetTime(l.resetsAt).trim(),
      })),
    ]

    if (e.surface !== 'terminal') {
      const { Svg } = $.ui.resolve(e)
      const alt = meters.map(m => `${m.label} ${m.value}${m.hint ? ` (${m.hint})` : ''}`).join(', ')
      return (
        <Box paddingX={1} paddingY="xs">
          <Svg source={meterSvg(meters)} alt={alt} />
        </Box>
      )
    }

    return (
      <Box flexDirection="row" flexWrap="wrap" columnGap="lg" paddingX={1}>
        {meters.map(m => {
          const n = filled(m.percent)
          const color = colorFor(m.percent)
          return (
            <Box key={m.key} flexDirection="row" alignItems="center" gap="xs">
              <Text color="subtle">{m.label}</Text>
              <Box width={BAR} height={1} backgroundColor="promptBorder" overflow="hidden">
                {n > 0 ? (
                  <Box width={n} height={1} backgroundColor={color}>
                    <Text>{' '.repeat(n)}</Text>
                  </Box>
                ) : null}
              </Box>
              <Text bold color={m.percent >= 70 ? color : 'text'}>{m.value}</Text>
              {m.hint ? <Text color="subtle">{m.hint}</Text> : null}
            </Box>
          )
        })}
      </Box>
    )
  })
}
