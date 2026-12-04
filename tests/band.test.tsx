import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'limit-band',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 4 },
} as const

const SNAP = {
  contextTokens: 412000,
  contextWindow: 1000000,
  contextPercent: 41.2,
  limits: [
    { kind: 'five_hour', percentUsed: 76, resetsAt: '2026-12-03T18:20:00Z' },
    { kind: 'seven_day', percentUsed: 12 },
  ],
  cache: { expiresAt: 1_000_000 + 42 * 60_000, ttlMs: 3_600_000, isWarm: true },
}

test('Leiste mit Cache-Ring, Segmenten und Warmhalte-Knopf', async ($, on) => {
  on('state.get', (_, e: any) => {
    if (e.key === 'snapshot') return { value: { value: SNAP, version: 1 } }
    if (e.key === 'now') return { value: { value: 1_000_000, version: 1 } }
    return { value: { value: { isOn: false, pokes: 0 }, version: 1 } }
  })

  const term = await $.ui.mount({ ...BAND, surface: 'terminal' } as any)
  expect((await term.find({ type: 'Text', text: /^41%$/ }))?.text).toBe('41%')
  expect(await term.find({ type: 'Text', text: /42m/ })).toBeFalsy()
  await term.unmount()

  for (const surface of ['desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface } as any)
    const svg: any = await ui.find({ type: 'Svg' } as any)
    const src: string = svg.props?.source ?? svg.source
    expect(src).toContain('Kontext')
    expect(src).toContain('76%')
    expect(await ui.find({ type: 'Button', key: 'keep-warm' } as any)).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /42m/ })).toBeFalsy()
    await ui.unmount()
  }
})

test('Leiste bleibt sichtbar, bevor die ersten Werte da sind', async ($, on) => {
  on('state.get', (_, e: any) => {
    if (e.key === 'snapshot') return { value: { value: null, version: 1 } }
    if (e.key === 'now') return { value: { value: 1_000_000, version: 1 } }
    return { value: { value: { isOn: false, pokes: 0 }, version: 1 } }
  })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as any)
  const svg: any = await ui.find({ type: 'Svg' } as any)
  const src: string = svg.props?.source ?? svg.source
  expect(src).toContain('Kontext')
  expect(src).toContain('Woche')
  expect(await ui.find({ type: 'Button', key: 'keep-warm' } as any)).toBeTruthy()
  await ui.unmount()
})

test('Restzeit erscheint erst in den letzten 5 Minuten', async ($, on) => {
  on('state.get', (_, e: any) => {
    if (e.key === 'snapshot') return { value: { value: { ...SNAP, cache: { ...SNAP.cache, expiresAt: 1_000_000 + 4 * 60_000 } }, version: 1 } }
    if (e.key === 'now') return { value: { value: 1_000_000, version: 1 } }
    return { value: { value: { isOn: false, pokes: 0 }, version: 1 } }
  })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' } as any)
  expect((await ui.find({ type: 'Text', text: /^4m$/ }))?.text).toBe('4m')
  await ui.unmount()
})
