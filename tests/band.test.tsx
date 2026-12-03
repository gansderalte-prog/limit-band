import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'limit-band',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 4 },
} as const

test('die Leiste zeigt Kontext und Limits auf jeder Oberfläche', async ($, on) => {
  on('state.get', () => ({
    value: {
      value: {
        contextTokens: 412000,
        contextWindow: 1000000,
        contextPercent: 41.2,
        limits: [
          { kind: 'five_hour', percentUsed: 76, resetsAt: '2026-12-03T18:20:00Z' },
          { kind: 'seven_day', percentUsed: 12 },
        ],
      },
      version: 1,
    },
  }))

  const term = await $.ui.mount({ ...BAND, surface: 'terminal' } as any)
  expect((await term.find({ type: 'Text', text: /^41%$/ }))?.text).toBe('41%')
  expect((await term.find({ type: 'Text', text: /412k von 1M/ }))?.text).toBe('412k von 1M')
  await term.unmount()

  for (const surface of ['desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface } as any)
    const svg: any = await ui.find({ type: 'Svg' } as any)
    expect(svg).toBeTruthy()
    const src: string = svg.props?.source ?? svg.source
    expect(src).toContain('Kontext')
    expect(src).toContain('76%')
    await ui.unmount()
  }
})
