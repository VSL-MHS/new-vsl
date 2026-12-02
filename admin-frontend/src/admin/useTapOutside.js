import { useEffect } from 'react'

/* Close a pop-over when the finger (or mouse) lands anywhere outside it. Taps inside any of the given
   refs, and inside the app's drop-down menus (which are drawn at the end of <body>), do not count. */
export default function useTapOutside(open, close, ...refs) {
  useEffect(() => {
    if (!open) return undefined
    const away = (e) => {
      const t = e.target
      if (refs.some((r) => r && r.current && r.current.contains(t))) return
      if (t && t.closest && t.closest('.dd-menu, .uisel__menu, .ma-menu, .trp-pop, .trp-back')) return
      close()
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
}
