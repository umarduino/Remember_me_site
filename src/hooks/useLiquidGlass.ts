import { useEffect } from 'react'
import { useStore } from '@/store/useStore'
import '@/lib/liquidGL'

type Lens = {
  el: HTMLElement
  setTint?: (color: string) => void
  destroy?: () => void
}

type LiquidGL = ((options: Record<string, unknown>) => Lens | Lens[]) & {
  registerDynamic?: (elements: string | Element[]) => void
}

type Renderer = {
  captureSnapshot: () => void
  canvas?: HTMLCanvasElement
  lenses?: Lens[]
}

declare global {
  interface Window {
    liquidGL?: LiquidGL
    __liquidGLRenderer__?: Renderer
  }
}

const LIGHT_TINT = 'rgba(255, 249, 240, 0.3)'
const DARK_TINT = 'rgba(24, 21, 28, 0.34)'

/**
 * Real liquid-glass refraction for the two floating surfaces.
 *
 * liquidGL rasterises the app behind the header and dock, then refracts that
 * texture through a bevelled pane. The live DOM controls stay on top; the
 * canvas only supplies the optical layer.
 */
export function useLiquidGlass() {
  const theme = useStore(s => s.theme)
  const darkMode = useStore(s => s.darkMode)
  const activeTab = useStore(s => s.activeTab)

  useEffect(() => {
    let cancelled = false
    let lenses: Lens[] = []
    let scrollTimer = 0
    let refreshTimer = 0
    let scroller: HTMLElement | null = null

    const refresh = (delay = 0) => {
      window.clearTimeout(refreshTimer)
      refreshTimer = window.setTimeout(() => {
        window.__liquidGLRenderer__?.captureSnapshot()
      }, delay)
    }

    const onScroll = () => {
      window.clearTimeout(scrollTimer)
      scrollTimer = window.setTimeout(() => {
        window.__liquidGLRenderer__?.captureSnapshot()
      }, 120)
    }

    const start = async () => {
      try {
        if (document.fonts?.ready) await document.fonts.ready
      } catch {}
      // Let the first paint settle so the rasteriser sees the real layout.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      if (cancelled) return

      const fn = window.liquidGL
      if (!fn) return

      const result = fn({
        target: '.app-header, .bottom-nav',
        snapshot: '.app-shell',
        resolution: 2,
        zIndex: 60,
        content: false,
        reveal: 'none',
        refraction: 0.018,
        aberration: 0,
        bevelDepth: 0.02,
        bevelWidth: 0.28,
        frost: 0,
        magnify: 1.05,
        // The library's built-in shadow is a 30px black wash that reads as a
        // rectangular halo around a floating pill. The CSS rim below gives the
        // glass its edge without painting a second, square surface.
        shadow: false,
        specular: true,
        tint: document.documentElement.classList.contains('dark') ? DARK_TINT : LIGHT_TINT,
        on: {
          init: () => document.documentElement.classList.add('liquid-ready'),
        },
      })

      if (cancelled) {
        const stale = Array.isArray(result) ? result : [result]
        stale.forEach(lens => lens?.destroy?.())
        return
      }

      lenses = (Array.isArray(result) ? result : [result]).filter(Boolean) as Lens[]
      const hasGPU = Boolean(window.__liquidGLRenderer__)
      document.documentElement.classList.toggle('liquid-webgl', hasGPU)
      document.documentElement.classList.toggle('liquid-fallback', !hasGPU)

      scroller = document.querySelector('.app-content')
      scroller?.addEventListener('scroll', onScroll, { passive: true })

      // The first snapshot can land before web fonts settle.
      refresh(260)
    }

    start()

    return () => {
      cancelled = true
      window.clearTimeout(scrollTimer)
      window.clearTimeout(refreshTimer)
      scroller?.removeEventListener('scroll', onScroll)
      lenses.forEach(lens => lens.destroy?.())
      lenses = []
      document.documentElement.classList.remove('liquid-ready', 'liquid-webgl', 'liquid-fallback')
    }
  }, [])

  // Theme and dark-mode changes repaint the backdrop and the glass dye.
  useEffect(() => {
    const tint = darkMode ? DARK_TINT : LIGHT_TINT
    const fn = window.liquidGL
    if (!fn) return
    // The lenses are not stored in state; reach them through the renderer's
    // public surface instead of re-initialising the effect.
    const renderer = window.__liquidGLRenderer__
    if (!renderer) return
    renderer.lenses?.forEach(lens => lens.setTint?.(tint))
    const t = window.setTimeout(() => renderer.captureSnapshot(), 120)
    return () => window.clearTimeout(t)
  }, [theme, darkMode])

  // Tab switches swap the page under the glass.
  useEffect(() => {
    const t = window.setTimeout(() => window.__liquidGLRenderer__?.captureSnapshot(), 220)
    return () => window.clearTimeout(t)
  }, [activeTab])
}
