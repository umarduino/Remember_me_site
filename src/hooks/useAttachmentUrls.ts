import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '@/store/useStore'
import { ATTACHMENT_URL_REFRESH_MS, attachmentOwnerFromPath, isSafeStoragePath } from '@/lib/attachmentModel'
import { getCachedAttachmentUrl, requestAttachmentUrls } from '@/lib/attachments'

interface FetchedUrls {
  key: string
  userId: string | null
  urls: Record<string, string | null>
}

/**
 * Resolve short-lived signed URLs for private photo objects of the active
 * account. URLs are cached in memory, refreshed before expiry, and cleared on
 * account switch. Signed-out views never request storage URLs.
 */
export function useAttachmentUrls(paths: readonly (string | null | undefined)[]): {
  urls: Record<string, string | null>
  refresh: () => void
} {
  const userId = useStore(s => (s.isAuthenticated && s.user && s.activeScope === s.user.id) ? s.user.id : null)
  const normalized = paths.filter((p): p is string => typeof p === 'string' && isSafeStoragePath(p))
  const key = [...new Set(normalized)].sort().join('\n')
  const list = useMemo(() => (key ? key.split('\n') : []), [key])

  const [fetched, setFetched] = useState<FetchedUrls>({ key: '', userId: null, urls: {} })
  const [refreshTick, setRefreshTick] = useState(0)
  const forceRef = useRef(false)
  const refresh = useCallback(() => {
    forceRef.current = true
    setRefreshTick(t => t + 1)
  }, [])

  useEffect(() => {
    const owned = userId ? list.filter(path => attachmentOwnerFromPath(path) === userId) : []
    if (owned.length === 0) {
      setFetched(prev => (prev.key === '' && prev.userId === null && Object.keys(prev.urls).length === 0)
        ? prev
        : { key: '', userId, urls: {} })
      return
    }
    let cancelled = false
    const force = forceRef.current
    forceRef.current = false

    const apply = (map: Map<string, string | null>) => {
      if (cancelled) return
      const next: Record<string, string | null> = {}
      for (const path of owned) next[path] = map.get(path) ?? null
      setFetched({ key, userId, urls: next })
    }

    const refreshUrls = (forceSign: boolean) => {
      void requestAttachmentUrls(owned, { force: forceSign })
        .then(apply)
        .catch(err => console.warn('[attachments] could not load photo links:', err))
    }

    // If every path already has a live cached URL, avoid a network round trip.
    const cachedOnly = !force && owned.every(path => getCachedAttachmentUrl(path) !== null)
    if (cachedOnly) {
      const next: Record<string, string | null> = {}
      for (const path of owned) next[path] = getCachedAttachmentUrl(path)
      setFetched({ key, userId, urls: next })
    } else {
      refreshUrls(force)
    }

    const timer = setInterval(() => {
      refreshUrls(true)
    }, ATTACHMENT_URL_REFRESH_MS)

    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [key, list, userId, refreshTick])

  const urls = useMemo(() => {
    const out: Record<string, string | null> = {}
    for (const path of list) {
      if (fetched.key === key && fetched.userId === userId && path in fetched.urls) {
        out[path] = fetched.urls[path]
      } else {
        out[path] = userId && attachmentOwnerFromPath(path) === userId
          ? getCachedAttachmentUrl(path)
          : null
      }
    }
    return out
  }, [list, key, fetched, userId])

  return { urls, refresh }
}
