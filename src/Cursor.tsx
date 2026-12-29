import { useEffect, useRef, useState } from 'react'

export default function Cursor() {
  const ref = useRef<HTMLDivElement>(null)

  const [enabled, setEnabled] = useState(
    () => !window.matchMedia('(pointer: coarse)').matches
  )

  useEffect(() => {
    const mq = window.matchMedia('(pointer: coarse)')
    const onChange = () => setEnabled(!mq.matches)

    mq.addEventListener('change', onChange)

    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    if (!enabled) return

    const el = ref.current

    if (!el) return

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return

      el.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`
    }

    window.addEventListener('pointermove', onMove, { passive: true })

    return () => window.removeEventListener('pointermove', onMove)
  }, [enabled])

  if (!enabled) return null

  return (
    <div
      className="pointer-events-none fixed left-0 top-0 z-50"
      ref={ref}
      style={{
        transform: 'translate3d(-100px, -100px, 0)',
        willChange: 'transform'
      }}>
      <div
        className="
          absolute left-0 top-0 -translate-x-1/2 -translate-y-1/2
          h-[10px] w-[10px] rounded-full bg-white/60
          shadow-[0_0_10px_rgba(255,255,255,0.5)]
        "
      />

      <div
        className="
          absolute left-0 top-0 -translate-x-1/2 -translate-y-1/2
          h-[22px] w-[22px] rounded-full border border-white/30
        "
      />
    </div>
  )
}
