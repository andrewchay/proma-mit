import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export function SegmentedGroup({ label, children }: { label: string; children: ReactNode }) {
  return <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">{children}</div>
}

export function SegmentedButton({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        'rounded-md border border-border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        selected ? 'border-primary bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
      )}
    >
      {children}
    </button>
  )
}

export function SegmentedControl<Value extends string | null>({
  label, options, value, onChange,
}: {
  label: string
  options: ReadonlyArray<{ id: Value; label: string }>
  value: Value
  onChange: (value: Value) => void
}) {
  return (
    <SegmentedGroup label={label}>
      {options.map(option => (
        <SegmentedButton key={option.id ?? option.label} selected={value === option.id} onClick={() => onChange(option.id)}>
          {option.label}
        </SegmentedButton>
      ))}
    </SegmentedGroup>
  )
}
