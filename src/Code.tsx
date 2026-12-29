import { useStore } from '@nanostores/react'
import { useControls } from 'leva'
import { useMemo, useRef, type PointerEvent as ReactPointerEvent } from 'react'

import {
  $output,
  $shaderParams,
  $xray,
  DEFAULT_SHADER_PARAMS,
  type LiveShaderParams
} from './store'

const mask =
  'linear-gradient(to bottom, transparent 0%, black 8%, black 88%, transparent 100%)'

type ScrubKey = keyof LiveShaderParams

const SCRUB_SPECS: Record<
  ScrubKey,
  { max: number; min: number; stepPerPx: number }
> = {
  bevel: { max: 0.96, min: 0.02, stepPerPx: 0.004 },
  fogDensity: { max: 0.22, min: 0.0, stepPerPx: 0.0008 },
  hoverRadius: { max: 1.6, min: 0.22, stepPerPx: 0.005 }
}

function ScrubNumber({
  name,
  value
}: {
  name: ScrubKey
  value: string
}) {
  const dragRef = useRef<{ startVal: number; startX: number } | null>(null)
  const spec = SCRUB_SPECS[name]

  const onPointerDown = (e: ReactPointerEvent<HTMLSpanElement>) => {
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = {
      startVal: $shaderParams.get()[name],
      startX: e.clientX
    }
  }

  const onPointerMove = (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (!dragRef.current) return

    e.stopPropagation()
    const dx = e.clientX - dragRef.current.startX

    const next = Math.min(
      spec.max,
      Math.max(spec.min, dragRef.current.startVal + dx * spec.stepPerPx)
    )

    $shaderParams.set({
      ...$shaderParams.get(),
      [name]: next
    })
  }

  const onPointerUp = (e: ReactPointerEvent<HTMLSpanElement>) => {
    if (!dragRef.current) return

    e.stopPropagation()
    dragRef.current = null
  }

  return (
    <span
      className="
        cursor-ew-resize select-none text-white
        underline decoration-white/45 decoration-dotted underline-offset-2
        transition-colors hover:decoration-white
      "
      onClick={e => e.stopPropagation()}
      onDoubleClick={e => {
        e.stopPropagation()
        $shaderParams.set({
          ...$shaderParams.get(),
          [name]: DEFAULT_SHADER_PARAMS[name]
        })
      }}
      onPointerCancel={onPointerUp}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      title="Drag horizontally to scrub live (double-click to reset)">
      {value}
    </span>
  )
}

export default function Code() {
  const { template, vals } = useStore($output)
  const xrayActive = useStore($xray)
  const flashTimer = useRef<number | null>(null)

  const { fillOpacity } = useControls({
    fillOpacity: {
      label: 'Code Opacity',
      max: 1,
      min: 0,
      step: 0.01,
      value: 0.57
    }
  })

  const parts = useMemo(() => template.split(/\{(\w+)\}/g), [template])

  const triggerXrayPeek = () => {
    if (flashTimer.current !== null) {
      window.clearTimeout(flashTimer.current)
      flashTimer.current = null
    }

    if ($xray.get()) {
      $xray.set(false)

      return
    }

    $xray.set(true)
    flashTimer.current = window.setTimeout(() => {
      flashTimer.current = null
      $xray.set(false)
    }, 2400)
  }

  return (
    <pre
      className="
        pointer-events-auto fixed bottom-16 left-[30px] top-[86px] z-10 m-0
        max-w-[55vw] overflow-x-hidden overflow-y-auto
        touch-pan-y select-text whitespace-pre
        font-mono text-[11px] leading-[1.45] tracking-tight
      "
      style={{
        WebkitMaskImage: mask,
        color: `rgba(255, 255, 255, ${fillOpacity})`,
        maskImage: mask
      }}>
      {parts.map((part, i) => {
        if (i % 2 === 0) return part

        const val = vals[part] ?? ''

        if (
          part === 'bevel' ||
          part === 'hoverRadius' ||
          part === 'fogDensity'
        ) {
          return <ScrubNumber key={i} name={part} value={val} />
        }

        if (part === 'sdfFn') {
          return (
            <button
              className="
                cursor-pointer border-0 bg-transparent p-0 font-mono text-[11px]
                text-white underline decoration-white/45 decoration-dotted
                underline-offset-2 transition-colors hover:decoration-white
              "
              key={i}
              onClick={e => {
                e.stopPropagation()
                triggerXrayPeek()
              }}
              title="Click (or hold Shift) to peek at raw SDF contours"
              type="button">
              {val}
              {xrayActive ? ' /* x-ray */' : ''}
            </button>
          )
        }

        return (
          <span className="text-white" key={i}>
            {val}
          </span>
        )
      })}
    </pre>
  )
}
