import { useEffect } from 'react'

/* While a full-screen pop-over (a filter drawer) is open, the page behind it must not scroll: a swipe on the list
   scrolls the list only. The page keeps its place and gets its scrolling back when the drawer closes. */
export default function useScrollLock(locked) {
  useEffect(() => {
    if (!locked) return undefined
    const html = document.documentElement
    const body = document.body
    const was = { html: html.style.overflow, body: body.style.overflow, over: html.style.overscrollBehavior }
    html.style.overflow = 'hidden'
    body.style.overflow = 'hidden'
    html.style.overscrollBehavior = 'none'
    return () => {
      html.style.overflow = was.html
      body.style.overflow = was.body
      html.style.overscrollBehavior = was.over
    }
  }, [locked])
}
