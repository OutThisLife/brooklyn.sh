import { useEffect, useState } from 'react'

export interface ControlsState {
  bloomStrength: number
  codeOpacity: number
  color: string
  enableSound: boolean
  fog: string
  grainIntensity: number
  gridSize: number
}

export const DEFAULT_CONTROLS: ControlsState = {
  bloomStrength: 0.25,
  codeOpacity: 0.57,
  color: '#f51155',
  enableSound: true,
  fog: '#f800a8',
  grainIntensity: 0,
  gridSize: 16
}

interface ControlsProps {
  onChange: (next: ControlsState) => void
  onResetAll: () => void
  state: ControlsState
}

function SliderRow({
  display,
  label,
  max,
  min,
  onChange,
  step,
  value
}: {
  display: string
  label: string
  max: number
  min: number
  onChange: (v: number) => void
  step: number
  value: number
}) {
  return (
    <label className="grid grid-cols-[48px_1fr_34px] items-center gap-2.5 text-[11.5px]">
      <span className="text-white/65">{label}</span>
      <input
        className="tune-range w-full"
        max={max}
        min={min}
        onChange={e => onChange(Number(e.target.value))}
        step={step}
        type="range"
        value={value}
      />
      <span className="text-right font-mono text-[10.5px] tabular-nums text-white/75">
        {display}
      </span>
    </label>
  )
}

function ColorRow({
  label,
  onChange,
  value
}: {
  label: string
  onChange: (v: string) => void
  value: string
}) {
  return (
    <label className="flex cursor-pointer items-center justify-between text-[11.5px]">
      <span className="text-white/65">{label}</span>
      <span className="inline-flex items-center gap-2">
        <span className="font-mono text-[10.5px] tracking-tight text-white/75">
          {value}
        </span>
        <span
          className="relative inline-block h-3.5 w-3.5 overflow-hidden rounded-[4px] ring-1 ring-white/30"
          style={{ backgroundColor: value }}>
          <input
            aria-label={label}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            onChange={e => onChange(e.target.value)}
            type="color"
            value={value}
          />
        </span>
      </span>
    </label>
  )
}

function SoundIcon({ enabled }: { enabled: boolean }) {
  return (
    <svg
      aria-hidden
      fill="none"
      height="15"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.6"
      viewBox="0 0 16 16"
      width="15">
      <path d="M2.5 6.2H5L8.5 3.3v9.4L5 9.8H2.5a.8.8 0 0 1-.8-.8V7a.8.8 0 0 1 .8-.8Z" />
      {enabled ? (
        <>
          <path d="M11 5.7a3.2 3.2 0 0 1 0 4.6" />
          <path d="M12.9 3.9a5.8 5.8 0 0 1 0 8.2" />
        </>
      ) : (
        <path d="M11 6.2 14.2 9.8M14.2 6.2 11 9.8" />
      )}
    </svg>
  )
}

function TuneIcon() {
  return (
    <svg
      aria-hidden
      fill="none"
      height="15"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.6"
      viewBox="0 0 16 16"
      width="15">
      <path d="M2.2 5.2h4.2M10.4 5.2h3.4" />
      <circle cx="8.4" cy="5.2" r="1.7" />
      <path d="M2.2 10.8h2.2M8.4 10.8h5.4" />
      <circle cx="6.4" cy="10.8" r="1.7" />
    </svg>
  )
}

export default function Controls({
  onChange,
  onResetAll,
  state
}: ControlsProps) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }

    window.addEventListener('keydown', onKeyDown)

    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  const patch = (partial: Partial<ControlsState>) => {
    onChange({ ...state, ...partial })
  }

  return (
    <div
      className="pointer-events-auto fixed bottom-[24px] right-[24px] z-30 flex flex-col items-end gap-2.5 sm:bottom-[29px] sm:right-[30px]"
      data-ui-control
      onClick={e => e.stopPropagation()}
      onPointerDown={e => e.stopPropagation()}>
      {open && (
        <div className="w-[228px] rounded-2xl border border-white/15 bg-black/35 px-3.5 py-3 text-white shadow-[0_12px_36px_rgba(24,0,14,0.45)] backdrop-blur-xl">
          <div className="flex flex-col gap-2.5">
            <ColorRow
              label="color"
              onChange={color => patch({ color })}
              value={state.color}
            />
            <ColorRow
              label="fog"
              onChange={fog => patch({ fog })}
              value={state.fog}
            />

            <div className="my-0.5 h-px bg-white/10" />

            <SliderRow
              display={String(state.gridSize)}
              label="grid"
              max={20}
              min={6}
              onChange={gridSize => patch({ gridSize })}
              step={1}
              value={state.gridSize}
            />
            <SliderRow
              display={state.codeOpacity.toFixed(2)}
              label="code"
              max={1}
              min={0}
              onChange={codeOpacity => patch({ codeOpacity })}
              step={0.01}
              value={state.codeOpacity}
            />
            <SliderRow
              display={state.bloomStrength.toFixed(2)}
              label="bloom"
              max={1.4}
              min={0}
              onChange={bloomStrength => patch({ bloomStrength })}
              step={0.01}
              value={state.bloomStrength}
            />
            <SliderRow
              display={state.grainIntensity.toFixed(3)}
              label="grain"
              max={0.12}
              min={0}
              onChange={grainIntensity => patch({ grainIntensity })}
              step={0.003}
              value={state.grainIntensity}
            />

            <div className="flex justify-end pt-0.5">
              <button
                className="cursor-pointer border-0 bg-transparent p-0 text-[11px] font-medium text-white/45 transition-colors hover:text-white"
                onClick={onResetAll}
                type="button">
                reset
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="flex items-center gap-3.5 text-white/80 drop-shadow-[0_1px_10px_rgba(32,0,18,0.5)]">
        <button
          aria-label={state.enableSound ? 'Mute sound' : 'Unmute sound'}
          aria-pressed={state.enableSound}
          className={`flex h-6 w-6 cursor-pointer items-center justify-center border-0 bg-transparent p-0 transition-colors hover:text-white ${
            state.enableSound ? '' : 'text-white/40'
          }`}
          onClick={() => patch({ enableSound: !state.enableSound })}
          title={state.enableSound ? 'Mute sound' : 'Unmute sound'}
          type="button">
          <SoundIcon enabled={state.enableSound} />
        </button>
        <button
          aria-expanded={open}
          aria-label="Scene controls"
          className={`flex h-6 w-6 cursor-pointer items-center justify-center border-0 bg-transparent p-0 transition-colors hover:text-white ${
            open ? 'text-white' : ''
          }`}
          onClick={() => setOpen(v => !v)}
          title="Tune scene"
          type="button">
          <TuneIcon />
        </button>
      </div>
    </div>
  )
}
