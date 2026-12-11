import { useEffect, useState } from 'preact/hooks'

/**
 * Canonical loading state for Wensu workbench panels.
 *
 * Copy to `src/lib/quiet-load.tsx`. Loads that finish inside 250ms paint
 * nothing at all; slower loads get one 2px indeterminate line plus one
 * low-contrast status line. Never re-render a stack of skeleton rows on
 * refresh, tab switch, or minimize/restore.
 *
 * React panels: copy `quiet-load.react.tsx` instead.
 */
export function QuietLoad({ label, compact = false }: { label: string; compact?: boolean }) {
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 250)
    return () => window.clearTimeout(timer)
  }, [])

  return (
    <div
      class={`wf-quiet${compact ? ' is-compact' : ''}${visible ? ' is-visible' : ''}`}
      role="status"
      aria-busy="true"
      aria-label={label}
    >
      <span class="wf-quiet-line" aria-hidden="true" />
      <span class="wf-quiet-text">{label}</span>
    </div>
  )
}
