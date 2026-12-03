export type Limit = { kind: string; percentUsed: number; resetsAt?: string }
export type Cache = { expiresAt?: number; ttlMs: number; isWarm: boolean }
export type Snapshot = {
  contextTokens?: number
  contextWindow: number
  contextPercent?: number
  limits: Limit[]
  cache?: Cache
}
export type KeepWarm = { isOn: boolean; pokes: number }

declare module 'claude-code' {
  interface PluginState {
    'limit-band': { snapshot: Snapshot | null; now: number; keepWarm: KeepWarm }
  }
}
