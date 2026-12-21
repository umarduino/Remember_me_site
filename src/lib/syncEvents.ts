// Lets non-React modules (the store, delete hook) ask the active sync session
// to reconcile immediately without importing the hook (avoids a cycle).
let trigger: (() => void) | null = null

// Sign-out lifecycle. `supabase.auth.signOut()` revokes the token on the server
// before the local SIGNED_OUT event stops the sync loop; pausing first lets any
// in-flight write finish while the token is still valid and keeps new writes
// from being sent with a revoked one. If every sign-out attempt fails, the
// sync resumes.
export interface SyncSignOutControl {
  suspend: () => Promise<void>
  resume: () => void
}
let signOutControl: SyncSignOutControl | null = null

export function setSyncTrigger(fn: (() => void) | null): void {
  trigger = fn
}

export function setSyncSignOutControl(control: SyncSignOutControl | null): void {
  signOutControl = control
}

export function requestSyncNow(reason = 'manual'): void {
  if (!trigger) return
  try {
    trigger()
  } catch (err) {
    console.warn('[sync] trigger failed:', reason, err)
  }
}

export async function suspendSyncForSignOut(): Promise<void> {
  if (!signOutControl) return
  try {
    await signOutControl.suspend()
  } catch (err) {
    console.warn('[sync] could not pause sync before sign-out:', err)
  }
}

export function resumeSyncAfterFailedSignOut(): void {
  if (!signOutControl) return
  try {
    signOutControl.resume()
  } catch (err) {
    console.warn('[sync] could not resume sync after failed sign-out:', err)
  }
}
