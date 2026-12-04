import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { KeepWarm, Limit, Snapshot } from '../types'

const snapshot = atom({ plugin: 'limit-band', key: 'snapshot' } as const, null)
const nowAtom = atom({ plugin: 'limit-band', key: 'now' } as const, 0)
const keepWarm = atom({ plugin: 'limit-band', key: 'keepWarm' } as const, { isOn: false, pokes: 0 })

/** Wie lange vor dem Ablauf der Warmhalte-Modus anstupst. */
const POKE_BEFORE_MS = 90_000
/** Höchstens so viele Anstupser hintereinander ohne eigene Nachricht (≈ 8 Std. bei 1-Std.-Cache). */
const MAX_POKES = 8
const POKE_TEXT = 'Cache warm halten – bitte nur mit „ok“ antworten, nichts weiter tun.'

const NAMES: Record<string, string> = { five_hour: '5 Std.', seven_day: 'Woche', spend_limit: 'Ausgaben' }
const URGENT_MS = 5 * 60_000
const FIXED_KINDS = ['five_hour', 'seven_day']
const SEGMENTS: Record<string, number> = { five_hour: 5, seven_day: 7 }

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

function resetTime(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const now = new Date()
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return d.toDateString() === now.toDateString() ? `bis ${hm}` : `bis ${d.getDate()}.${d.getMonth() + 1}. ${hm}`
}

function toSnapshot(
  ctx: { tokens?: number; window: number; percent?: number },
  limits: Limit[],
  pc?: { expiresAt?: number; ttl: '5m' | '1h'; isWarm: boolean },
): Snapshot {
  return {
    contextTokens: ctx.tokens,
    contextWindow: ctx.window,
    contextPercent: ctx.percent,
    limits: limits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt })),
    cache: pc ? { expiresAt: pc.expiresAt, ttlMs: pc.ttl === '1h' ? 3_600_000 : 300_000, isWarm: pc.isWarm } : undefined,
  }
}

// ---------- Cache-Ring ----------

type Ring = { left: number; fraction: number; color: string; label: string; isCold: boolean }

/** Farbton von Grün (viel Zeit) über Gelb nach Rot (kurz vor kalt). */
function ringColor(fraction: number): string {
  // t = 1: frisch (sanftes Pastell-Mint), t = 0: kurz vor Ablauf (kräftiges Rot)
  const t = Math.max(0, Math.min(1, (fraction - 0.04) / 0.6))
  const h = t * 145
  const sat = 0.72 - 0.34 * t
  const l = 0.55 + 0.12 * t
  const k = (n: number) => (n + h / 30) % 12
  const a = sat * Math.min(l, 1 - l)
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  const hex = (x: number) => Math.round(x * 255).toString(16).padStart(2, '0')
  return `#${hex(f(0))}${hex(f(8))}${hex(f(4))}`
}

function ringFor(cache: Snapshot['cache'], now: number): Ring | null {
  if (!cache) return null
  const left = cache.expiresAt === undefined ? 0 : Math.max(0, cache.expiresAt - now)
  if (left <= 0) return { left: 0, fraction: 0, color: '#8c959f', label: 'kalt', isCold: true }
  const fraction = Math.min(1, left / cache.ttlMs)
  const label = left >= 60_000 ? `${Math.ceil(left / 60_000)}m` : `${Math.ceil(left / 1000)}s`
  return { left, fraction, color: ringColor(fraction), label, isCold: false }
}

/** Kuchen-Symbol für die verbleibende Zeit: voll ● bis leer ○. */
function pie(ring: Ring): string {
  if (ring.isCold) return '○'
  const f = ring.fraction
  if (f > 0.875) return '●'
  if (f > 0.625) return '◕'
  if (f > 0.375) return '◑'
  if (f > 0.125) return '◔'
  return '◌'
}

// ---------- SVG ----------

type Meter = { key: string; label: string; percent: number; value: string; hint: string; segments: number; pace?: number }

type Tone = 'success' | 'warning' | 'error'

/** Wie lang ein Limit-Fenster ist – für die Tempo-Marke (wie weit die Zeit schon gelaufen ist). */
const WINDOW_MS: Record<string, number> = { five_hour: 5 * 3_600_000, seven_day: 7 * 86_400_000 }

function paceFor(kind: string, resetsAt: string | undefined, now: number): number | undefined {
  const len = WINDOW_MS[kind]
  if (!len || !resetsAt) return undefined
  const end = new Date(resetsAt).getTime()
  if (isNaN(end)) return undefined
  const f = 1 - (end - now) / len
  return f > 0 && f < 1 ? f : undefined
}

function esc(t: string): string {
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

const SVG_W = 590
const SVG_H = 30
const RING_W = 70
const SEP_GAP = 22

const BAR_Y = 20
const BAR_H = 5

function barSvg(width: number, percent: number, segments: number, tone: Tone, pace?: number): string {
  const p = Math.max(0, Math.min(100, percent)) / 100
  const n = Math.max(1, segments)
  const gap = n > 1 ? 2.5 : 0
  const seg = (width - gap * (n - 1)) / n
  const r = BAR_H / 2
  let out = ''
  for (let i = 0; i < n; i++) {
    const x = i * (seg + gap)
    const f = Math.max(0, Math.min(1, p * n - i))
    out += `<rect x="${x.toFixed(1)}" y="${BAR_Y}" width="${seg.toFixed(1)}" height="${BAR_H}" rx="${r}" class="t"/>`
    if (f > 0) {
      const w = Math.max(BAR_H, seg * f)
      out += `<rect x="${x.toFixed(1)}" y="${BAR_Y}" width="${w.toFixed(1)}" height="${BAR_H}" rx="${r}" class="f ${tone}"/>`
    }
  }
  if (pace !== undefined) {
    // Tempo-Marke: so viel dürfte verbraucht sein, wenn du gleichmäßig arbeitest.
    const px = Math.max(1, Math.min(width - 1, width * pace))
    out += `<rect x="${(px - 1).toFixed(1)}" y="${BAR_Y - 3}" width="2" height="${BAR_H + 6}" rx="1" class="m"/>`
  }
  return out
}

function ringSvg(ring: Ring, isKeepWarm: boolean, x0: number): string {
  const r = 11
  const cx = x0 + RING_W - 13
  const cy = 15
  const c = 2 * Math.PI * r
  const dash = (c * ring.fraction).toFixed(2)
  return (
    `<text x="${cx - 18}" y="12" text-anchor="end" class="l">Cache</text>` +
    `<text x="${cx - 18}" y="25" text-anchor="end" class="h">${isKeepWarm ? 'warm ☕' : ring.isCold ? 'neu' : 'aktiv'}</text>` +
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke-width="3" class="rt"/>` +
    (ring.isCold
      ? ''
      : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${ring.color}" stroke-width="3" stroke-linecap="round" stroke-dasharray="${dash} ${c.toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"/>`) +
    `<text x="${cx}" y="${cy + 3.5}" text-anchor="middle" class="rl"${ring.isCold ? '' : ` style="fill:${ring.color}"`}>${esc(ring.label)}</text>`
  )
}

function bandSvg(meters: Meter[], ring: Ring | null, isKeepWarm: boolean): string {
  const ringX = SVG_W - RING_W
  const endX = ring ? ringX - SEP_GAP : SVG_W
  const n = meters.length
  const col = (endX - SEP_GAP * 2 * (n - 1)) / n
  const startX = 0 as number
  let body = ''
  if (ring) {
    body += `<line x1="${ringX - SEP_GAP / 2}" y1="5" x2="${ringX - SEP_GAP / 2}" y2="26" class="s"/>`
    body += ringSvg(ring, isKeepWarm, ringX)
  }
  meters.forEach((m, i) => {
    const x = startX + i * (col + SEP_GAP * 2)
    if (i > 0) {
      const sx = x - SEP_GAP
      body += `<line x1="${sx.toFixed(1)}" y1="5" x2="${sx.toFixed(1)}" y2="26" class="s"/>`
    }
    const c = colorFor(m.percent)
    body +=
      `<g transform="translate(${x.toFixed(1)},0)">` +
      `<text x="0" y="12" class="l">${esc(m.label)}` +
      (m.hint ? `<tspan class="h" dx="8">${esc(m.hint)}</tspan>` : '') +
      `</text>` +
      `<text x="${col.toFixed(1)}" y="12" text-anchor="end" class="${m.percent >= 70 ? `v ${c}` : 'v'}">${esc(m.value)}</text>` +
      barSvg(col, m.percent, m.segments, c, m.pace) +
      `</g>`
  })
  // Ruhige, flache Farben statt Verläufen; Ziffern in fester Breite, damit nichts zittert.
  const style =
    `text{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI Variable Text","Segoe UI",Roboto,sans-serif;font-size:12px;font-variant-numeric:tabular-nums}` +
    `.l{fill:#4a5361;font-weight:550}.h{fill:#7f8794;font-weight:400;font-size:11px}.v{fill:#1d232b;font-weight:640}` +
    `.t{fill:#7f8794;fill-opacity:.16}.s{stroke:#7f8794;stroke-opacity:.28;stroke-width:1}.m{fill:#1d232b;fill-opacity:.55}` +
    `.f.success{fill:#2f8f7f}.f.warning{fill:#c08419}.f.error{fill:#cc4536}.v.warning{fill:#9a6a10}.v.error{fill:#b8382a}` +
    `.rl{fill:#4a5361;font-weight:650;font-size:8.5px}.rt{stroke:#7f8794;stroke-opacity:.2}` +
    `@media (prefers-color-scheme:dark){.l{fill:#b4bcc7}.h{fill:#848d99}.v{fill:#eef1f4}` +
    `.t{fill:#ffffff;fill-opacity:.08}.s{stroke:#ffffff;stroke-opacity:.14}.m{fill:#eef1f4;fill-opacity:.6}` +
    `.f.success{fill:#4fb8a5}.f.warning{fill:#e5aa3c}.f.error{fill:#f0705f}.v.warning{fill:#e5aa3c}.v.error{fill:#f0705f}` +
    `.rl{fill:#b4bcc7}.rt{stroke:#ffffff;stroke-opacity:.1}}`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SVG_W} ${SVG_H}" width="${SVG_W}" height="${SVG_H}"><defs><style>${style}</style></defs>${body}</svg>`
}

// ---------- Terminal ----------

const BAR = 14

function termBar(percent: number, segments: number): { filled: string; empty: string } {
  const p = Math.max(0, Math.min(100, percent)) / 100
  if (segments <= 1) {
    const n = Math.round(p * BAR)
    return { filled: '█'.repeat(n), empty: '░'.repeat(BAR - n) }
  }
  const per = Math.max(2, Math.floor(BAR / segments))
  const total = per * segments
  const n = Math.round(p * total)
  let filled = ''
  let empty = ''
  for (let i = 0; i < total; i++) {
    const ch = i < n ? '█' : '░'
    const sep = i > 0 && i % per === 0 ? ' ' : ''
    if (i < n) filled += sep + ch
    else empty += sep + ch
  }
  return { filled, empty }
}

// ---------- Hooks ----------

let ticker: Timer | undefined
let pokeTimer: Timer | undefined

/** Neue Messung übernehmen, aber fehlende Werte (Limits, Cache) von der letzten behalten, damit nichts verschwindet. */
function merge(prev: Snapshot | null, next: Snapshot): Snapshot {
  if (!prev) return next
  return {
    ...next,
    limits: next.limits.length ? next.limits : prev.limits,
    cache: next.cache ?? prev.cache,
  }
}

async function refresh($: EngineInterface) {
  const u = await $.session.usage()
  await update($, snapshot, prev => merge(prev, toSnapshot(u.context, u.rateLimits, u.promptCache)))
  return u
}

/** Stellt den Warmhalte-Wecker passend zum aktuellen Cache-Ablauf. */
async function arm($: EngineInterface) {
  pokeTimer?.cancel()
  pokeTimer = undefined
  const kw: KeepWarm = await read($, keepWarm)
  if (!kw.isOn) return
  const u = await $.session.usage()
  const at: number | undefined = u.promptCache?.expiresAt
  if (at === undefined) return
  const left = at - (await $.clock.now())
  if (left <= 0) return
  const wait = Math.max(1_000, left - POKE_BEFORE_MS)
  pokeTimer = $.clock.after(wait, () => void poke($))
}

async function poke($: EngineInterface) {
  const kw: KeepWarm = await read($, keepWarm)
  if (!kw.isOn) return
  const u = await $.session.usage()
  const at: number | undefined = u.promptCache?.expiresAt
  const left = at === undefined ? 0 : at - (await $.clock.now())
  // Inzwischen hat etwas den Cache erneuert: Wecker neu stellen.
  if (left > POKE_BEFORE_MS + 5_000) return arm($)
  if (left <= 0) {
    $.ui.toast('Cache ist schon kalt – Warmhalten pausiert bis zur nächsten Nachricht.')
    return
  }
  if (kw.pokes >= MAX_POKES) {
    await update($, keepWarm, v => ({ ...v, isOn: false }))
    $.ui.toast(`Warmhalten nach ${MAX_POKES} Anstupsern ohne deine Nachricht ausgeschaltet.`)
    return
  }
  await update($, keepWarm, v => ({ ...v, pokes: v.pokes + 1 }))
  void $.prompt.submit({ text: POKE_TEXT })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    const t0 = await $.clock.now()
    await update($, nowAtom, () => t0)
    await refresh($)
    ticker?.cancel()
    ticker = $.clock.every(15_000, () => void $.clock.now().then((t: number) => update($, nowAtom, () => t)))
    await arm($)
    return result
  })

  on('session.measure', async ($, e, next) => {
    await update($, snapshot, prev => merge(prev, toSnapshot(e.context, e.rateLimits, e.promptCache)))
    const t1 = await $.clock.now()
    await update($, nowAtom, () => t1)
    if (e.changed.includes('promptCache')) await arm($)
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    // Eine echte Nachricht von dir setzt den Zähler zurück.
    if (e.origin.kind !== 'plugin') await update($, keepWarm, v => (v.pokes === 0 ? v : { ...v, pokes: 0 }))
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const snap: Snapshot = (await read($, snapshot)) ?? { contextWindow: 0, limits: [] }

    const now = (await read($, nowAtom)) || (await $.clock.now())
    const kw = await read($, keepWarm)
    const ring = ringFor(snap.cache, now)

    const hasCtx = snap.contextWindow > 0
    const ctxPct = snap.contextPercent ?? (snap.contextTokens !== undefined && hasCtx ? (snap.contextTokens / snap.contextWindow) * 100 : 0)
    const ctxHint = !hasCtx ? '' : snap.contextTokens !== undefined ? `${tokens(snap.contextTokens)} von ${tokens(snap.contextWindow)}` : `von ${tokens(snap.contextWindow)}`
    const limitMeter = (kind: string): Meter => {
      const l = snap.limits.find(x => x.kind === kind)
      const pace = l ? paceFor(kind, l.resetsAt, now) : undefined
      return {
        key: kind,
        label: NAMES[kind] ?? kind,
        percent: l ? l.percentUsed : 0,
        value: l ? `${Math.round(l.percentUsed)}%` : '–',
        hint: l ? resetTime(l.resetsAt) : '',
        segments: SEGMENTS[kind] ?? 1,
        pace,
      }
    }
    // Feste Spalten: Kontext, 5 Std., Woche – so springt das Layout nicht, wenn ein Wert kurz fehlt.
    const extra = snap.limits.filter(l => !FIXED_KINDS.includes(l.kind)).map(l => limitMeter(l.kind))
    const meters: Meter[] = [
      { key: 'ctx', label: 'Kontext', percent: ctxPct, value: hasCtx ? `${Math.round(ctxPct)}%` : '–', hint: ctxHint, segments: 1 },
      ...FIXED_KINDS.map(limitMeter),
      ...extra,
    ]

    const { Box, Text, Button } = $.ui.resolve(e)

    const cacheColor = ring && !ring.isCold ? ring.color : '#8c959f'
    // Zurückhaltend: nur der Kreis. Die Restzeit erscheint erst in den letzten 5 Minuten.
    const isUrgent = !!ring && !ring.isCold && ring.left <= URGENT_MS
    const toggle = (
      <Button
        key="keep-warm"
        variant="secondary"
        dimColor={!isUrgent}
        onPress={async () => {
          const isOn = !(await read($, keepWarm)).isOn
          await update($, keepWarm, () => ({ isOn, pokes: 0 }))
          $.ui.toast(
            isOn
              ? 'Warmhalten an: Kurz vor Ablauf schicke ich eine Mini-Nachricht, damit der Cache warm bleibt.'
              : 'Warmhalten aus.',
          )
          await arm($)
        }}
      >
        <Text color={cacheColor}>{ring ? pie(ring) : '○'}</Text>
        {isUrgent ? ' ' : ''}
        {isUrgent ? <Text bold color={cacheColor}>{ring!.label}</Text> : ''}
        {kw.isOn ? ' ☕' : ''}
      </Button>
    )

    if (e.surface !== 'terminal') {
      const { Svg } = $.ui.resolve(e)
      const alt = [
        ring ? `Cache ${ring.isCold ? 'kalt' : `noch ${ring.label}`}` : '',
        ...meters.map(m => `${m.label} ${m.value}${m.hint ? ` (${m.hint})` : ''}`),
      ]
        .filter(Boolean)
        .join(', ')
      return (
        <Box flexDirection="row" flexWrap="wrap" alignItems="center" gap="sm" paddingX={1}>
          <Box flexShrink={0}>
            <Svg source={bandSvg(meters, null, kw.isOn)} alt={alt} width={SVG_W} height={SVG_H} />
          </Box>
          <Box flexGrow={1} flexDirection="row" justifyContent="flex-end" alignItems="center">
            {toggle}
          </Box>
        </Box>
      )
    }

    return (
      <Box flexDirection="row" flexWrap="wrap" columnGap="lg" paddingX={1}>
        {meters.map((m, i) => {
          const b = termBar(m.percent, m.segments)
          const color = colorFor(m.percent)
          return (
            <Box key={m.key} flexDirection="row" gap="xs">
              {i > 0 ? <Text color="subtle">│</Text> : null}
              <Text color="subtle">{m.label}</Text>
              <Text color={color}>{b.filled}</Text>
              <Text dimColor>{b.empty}</Text>
              <Text bold color={m.percent >= 70 ? color : 'text'}>{m.value}</Text>
              {m.hint ? <Text color="subtle">{m.hint}</Text> : null}
            </Box>
          )
        })}
        <Text color="subtle">│</Text>
        {toggle}
      </Box>
    )
  })
}
