// Component tests for <Select> — the app's custom drop-down replacement for <select>.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import Select from './Select.jsx'

function Fruits(props) {
  return (
    <Select aria-label="Fruit" {...props}>
      <option value="a">Apple</option>
      <option value="b">Banana</option>
      <option value="c">Cherry</option>
    </Select>
  )
}

describe('Select', () => {
  // TC-FE-ADMIN-013 — the trigger shows the label of the currently-selected value and is collapsed by default.
  it('renders the selected option label on a collapsed listbox trigger', () => {
    render(<Fruits value="b" onChange={() => {}} />)
    const trigger = screen.getByRole('button', { name: 'Fruit' })
    expect(trigger).toHaveTextContent('Banana')
    expect(trigger).toHaveAttribute('aria-haspopup', 'listbox')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  // TC-FE-ADMIN-014 — clicking the trigger opens a listbox containing every <option>.
  it('opens a listbox with one option per child on click', async () => {
    render(<Fruits value="a" onChange={() => {}} />)
    await userEvent.click(screen.getByRole('button', { name: 'Fruit' }))

    const listbox = screen.getByRole('listbox')
    expect(within(listbox).getAllByRole('option')).toHaveLength(3)
    expect(within(listbox).getByRole('button', { name: 'Cherry' })).toBeInTheDocument()
  })

  // TC-FE-ADMIN-015 — picking a different option calls onChange with { target: { value } } and closes the menu.
  it('calls onChange with the chosen value and closes', async () => {
    const onChange = vi.fn()
    render(<Fruits value="a" onChange={onChange} />)
    await userEvent.click(screen.getByRole('button', { name: 'Fruit' }))
    await userEvent.click(within(screen.getByRole('listbox')).getByRole('button', { name: 'Cherry' }))

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange.mock.calls[0][0].target.value).toBe('c')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  // TC-FE-ADMIN-016 — re-picking the already-selected value does NOT fire onChange (no spurious change events).
  it('does not fire onChange when the current value is re-picked', async () => {
    const onChange = vi.fn()
    render(<Fruits value="a" onChange={onChange} />)
    await userEvent.click(screen.getByRole('button', { name: 'Fruit' }))
    await userEvent.click(within(screen.getByRole('listbox')).getByRole('button', { name: 'Apple' }))

    expect(onChange).not.toHaveBeenCalled()
  })

  // TC-FE-ADMIN-017 — a disabled Select stays collapsed when its trigger is clicked.
  it('stays closed while disabled', async () => {
    render(<Fruits value="a" onChange={() => {}} disabled />)
    await userEvent.click(screen.getByRole('button', { name: 'Fruit' }))
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })
})
