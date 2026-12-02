import { useCallback, useEffect, useRef, useState } from 'react'
import { afApi } from '../adminApi.js'
import { normalizeData } from '../adfarmer/lib/model.js'

/* The Ad Farmer register, held by a native page and changed in place (rebuild phase 3).
   Each change shows at once, then is saved — in order, each on the newest saved copy, through
   afApi.editRegister (rev-checked, retried on a 409). `onSaved` runs once the saving stops,
   so a page can ask the server for its figures again. Used by Creative and Playbook. */
export function useRegister(onSaved) {
  const [reg, setReg] = useState(null)
  const [err, setErr] = useState('')
  const queue = useRef(Promise.resolve())
  const pending = useRef(0)
  const load = useCallback(() => afApi.register().then((d) => { if (!pending.current) setReg(normalizeData(d)) }).catch((e) => setErr(e.message || 'Could not load the register')), [])
  useEffect(() => {
    load()
    // Another page (or the old Ad Farmer screens) saved the register.
    const again = () => { if (!pending.current) load() }
    window.addEventListener('af:register-changed', again)
    return () => window.removeEventListener('af:register-changed', again)
  }, [load])
  const update = useCallback((fn) => {
    setReg((prev) => (prev ? normalizeData(fn(prev)) : prev))
    pending.current += 1
    queue.current = queue.current
      .then(() => afApi.editRegister(fn))
      .then((saved) => { pending.current -= 1; if (!pending.current) { if (saved) setReg(normalizeData(saved)); onSaved?.() } })
      .catch((e) => { pending.current -= 1; setErr(e.message || 'Could not save'); if (!pending.current) load() })
  }, [load, onSaved])
  return { reg, err, update }
}
