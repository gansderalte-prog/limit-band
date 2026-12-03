export type Limit = { kind: string; percentUsed: number; resetsAt?: string }
export type Snapshot = {
  contextTokens?: number
  contextWindow: number
  contextPercent?: number
  limits: Limit[]
}

declare module 'claude-code' {
  interface PluginState {
    'limit-band': { snapshot: Snapshot | null }
  }
}
