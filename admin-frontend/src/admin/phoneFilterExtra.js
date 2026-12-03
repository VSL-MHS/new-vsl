// One phone "Filter" button for everything on a page (the user's call, 2026-12-03).
//
// A page frame (Ad Farmer's shell: the next free numbers, Show band, its ⋯ page menu) has
// controls of its own above the page's Filter button. On a phone they move INTO that
// Filter drawer: the frame hands its controls here, and every PhoneFilterDrawer shows them
// under its own topics. The frame only hides its own copies while a Filter drawer is on
// the page (useFilterHostCount() > 0), so a page without one keeps them where they were.
import { useEffect, useSyncExternalStore } from 'react'

let extra = null      // the frame's controls (a React node), or null
let hosts = 0         // PhoneFilterDrawers mounted right now (open or not)
const subs = new Set()
const emit = () => subs.forEach((fn) => fn())
const subscribe = (fn) => { subs.add(fn); return () => subs.delete(fn) }

export function setPhoneFilterExtra(node) { extra = node; emit() }
export const usePhoneFilterExtra = () => useSyncExternalStore(subscribe, () => extra, () => null)
export const useFilterHostCount = () => useSyncExternalStore(subscribe, () => hosts, () => 0)

// Called by PhoneFilterDrawer: "a Filter button is on this page".
export function useRegisterFilterHost() {
  useEffect(() => {
    hosts += 1; emit()
    return () => { hosts -= 1; emit() }
  }, [])
}
