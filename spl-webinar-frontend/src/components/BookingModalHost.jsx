import { useEffect, useState } from 'react'
import BookingModal from './BookingModal.jsx'

// Mounted once in App. Listens for the 'open-booking' event that the CTA
// buttons dispatch (via lib/booking.js) and shows the Form 2 modal.
export default function BookingModalHost() {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const onOpen = () => setOpen(true)
    // 'spl-pay' is sent by LeadDetails only AFTER the Name + Phone check passes
    // (the sticky button's 'open-booking' goes to LeadDetails, not here).
    window.addEventListener('spl-pay', onOpen)
    return () => window.removeEventListener('spl-pay', onOpen)
  }, [])

  function close() {
    setOpen(false)
    // Tell the VSL player to resume from where it was paused on open.
    window.dispatchEvent(new CustomEvent('close-booking'))
  }

  if (!open) return null
  return <BookingModal onClose={close} />
}
