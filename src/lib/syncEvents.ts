// Lets non-React modules (the store, delete hook) ask the active sync session
// to reconcile immediately without importing the hook (avoids a cycle).
let trigger: (() => void) | null = null

export function setSyncTrigger(fn: (() => void) | null): void {
  trigger = fn
}

export function requestSyncNow(reason = 'manual'): void {
  if (!trigger) return
  try {
    trigger()
  } catch (err) {
    console.warn('[sync] trigger failed:', reason, err)
  }
}
