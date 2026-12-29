import { useEffect, useMemo, useRef, useState } from 'react'

import Code from './Code'
import Controls, {
  type ControlsState,
  DEFAULT_CONTROLS
} from './Controls'
import Cursor from './Cursor'
import {
  type SceneConfig,
  type TypeGpuSceneHandle,
  mountTypeGpuScene
} from './gpu/scene'
import { $shaderParams, $xray, DEFAULT_SHADER_PARAMS } from './store'

const BIO_LINKS = [
  { href: 'https://github.com/outthislife', icon: 'github', label: 'GitHub' },
  { href: 'https://x.com/imbabybrooklyn', icon: 'x', label: 'X' },
  { href: 'https://linkedin.com/in/bbbrooklyn', icon: 'linkedin', label: 'LinkedIn' },
  { href: '/resume.pdf', icon: 'resume', label: 'Resume' },
  { href: 'mailto:brooklyn.bb.nicholson@gmail.com', icon: 'email', label: 'Email' }
] as const

function SocialIcon({ name }: { name: (typeof BIO_LINKS)[number]['icon'] }) {
  switch (name) {
    case 'github':
      return (
        <svg aria-hidden fill="currentColor" height="16" viewBox="0 0 24 24" width="16">
          <path d="M12 2C6.48 2 2 6.58 2 12.24c0 4.52 2.87 8.36 6.84 9.71.5.1.68-.22.68-.49 0-.24-.01-1.04-.01-1.88-2.78.62-3.37-1.21-3.37-1.21-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.89 1.57 2.34 1.12 2.91.85.09-.66.35-1.12.63-1.38-2.22-.26-4.55-1.14-4.55-5.08 0-1.12.39-2.04 1.03-2.76-.1-.26-.45-1.31.1-2.73 0 0 .84-.28 2.75 1.05A9.38 9.38 0 0 1 12 6.84c.85 0 1.7.12 2.5.35 1.91-1.33 2.75-1.05 2.75-1.05.55 1.42.2 2.47.1 2.73.64.72 1.03 1.64 1.03 2.76 0 3.95-2.34 4.82-4.57 5.07.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.6.69.49A10.25 10.25 0 0 0 22 12.24C22 6.58 17.52 2 12 2Z" />
        </svg>
      )

    case 'x':
      return (
        <svg aria-hidden fill="currentColor" height="14.5" viewBox="0 0 24 24" width="14.5">
          <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.45-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117L17.083 19.77Z" />
        </svg>
      )

    case 'linkedin':
      return (
        <svg aria-hidden fill="currentColor" height="15.5" viewBox="0 0 24 24" width="15.5">
          <path d="M6.94 8.5a1.56 1.56 0 1 1 0-3.12 1.56 1.56 0 0 1 0 3.12ZM5.58 18.8V9.9h2.72v8.9H5.58Zm4.42 0V9.9h2.6v1.22h.04c.36-.69 1.25-1.42 2.57-1.42 2.75 0 3.26 1.81 3.26 4.16v4.94h-2.72v-4.38c0-1.04-.02-2.38-1.45-2.38-1.45 0-1.67 1.13-1.67 2.3v4.46H10Z" />
        </svg>
      )

    case 'resume':
      return (
        <svg
          aria-hidden
          fill="none"
          height="15.5"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.75"
          viewBox="0 0 24 24"
          width="15.5">
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
          <path d="M14 3v5h5M9 13h6M9 17h4" />
        </svg>
      )

    case 'email':
      return (
        <svg
          aria-hidden
          fill="none"
          height="16"
          stroke="currentColor"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="1.75"
          viewBox="0 0 24 24"
          width="16">
          <rect height="15" rx="2.5" width="18" x="3" y="4.5" />
          <path d="m4.5 7 7.5 5.5L19.5 7" />
        </svg>
      )
  }
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const bioRef = useRef<HTMLDivElement>(null)
  const handleRef = useRef<TypeGpuSceneHandle | null>(null)

  const holdRef = useRef<{
    lastMoveCheckAt: number
    lastMoveX: number
    lastMoveY: number
    lastPopAt: number
    timer: number | null
    x: number
    y: number
  } | null>(null)

  const [controls, setControls] = useState<ControlsState>(DEFAULT_CONTROLS)

  const config = useMemo<SceneConfig>(
    () => ({
      bevel: DEFAULT_SHADER_PARAMS.bevel,
      bloomRadius: 0.95,
      bloomStrength: controls.bloomStrength,
      bloomThreshold: 0.01,
      color: controls.color,
      enableBloom: controls.bloomStrength > 0.001,
      enableGrain: controls.grainIntensity > 0.0005,
      enableSound: controls.enableSound,
      fog: controls.fog,
      gridSize: controls.gridSize,
      intensity: controls.grainIntensity,
      size: 0.5,
      speed: 12
    }),
    [controls]
  )

  const configRef = useRef<SceneConfig>(config)

  configRef.current = config

  // Sync Allo's variable ROND axis (0..100) live to the SDF bevel parameter!
  useEffect(() => {
    const syncRond = (bevel: number) => {
      const rond = Math.round(
        Math.min(100, Math.max(0, ((bevel - 0.02) / (0.96 - 0.02)) * 100))
      )

      document.documentElement.style.setProperty('--allo-rond', String(rond))
    }

    syncRond($shaderParams.get().bevel)

    return $shaderParams.subscribe(p => syncRond(p.bevel))
  }, [])

  useEffect(() => {
    handleRef.current?.updateConfig(config)
  }, [config])

  useEffect(() => {
    const canvas = canvasRef.current

    if (!canvas) return

    let disposed = false

    mountTypeGpuScene(canvas, configRef.current)
      .then(handle => {
        if (disposed) {
          handle.destroy()

          return
        }

        handleRef.current = handle
      })
      .catch(err => {
        console.error('TypeGPU init failed:', err)
      })

    return () => {
      disposed = true
      handleRef.current?.destroy()
      handleRef.current = null
    }
  }, [])

  useEffect(() => {
    const stopHolding = () => {
      if (holdRef.current?.timer !== null && holdRef.current?.timer !== undefined) {
        window.clearInterval(holdRef.current.timer)
      }

      holdRef.current = null
    }

    const onPointerMove = (e: PointerEvent) => {
      handleRef.current?.setPointer(e.clientX, e.clientY)

      if (holdRef.current) {
        holdRef.current.x = e.clientX
        holdRef.current.y = e.clientY

        const now = performance.now()

        const movedSq =
          (e.clientX - holdRef.current.lastMoveX) ** 2 +
          (e.clientY - holdRef.current.lastMoveY) ** 2

        if (movedSq >= 100 || now - holdRef.current.lastMoveCheckAt >= 26) {
          holdRef.current.lastMoveCheckAt = now
          holdRef.current.lastMoveX = e.clientX
          holdRef.current.lastMoveY = e.clientY

          if (handleRef.current?.clickAt(e.clientX, e.clientY, false)) {
            holdRef.current.lastPopAt = now
          }
        }

        return
      }

      // Subtle proximity luminance lift on the bio block as cursor passes nearby.
      const bio = bioRef.current

      if (bio) {
        const rect = bio.getBoundingClientRect()
        const cx = rect.left + rect.width * 0.5
        const cy = rect.top + rect.height * 0.5
        const dist = Math.hypot(e.clientX - cx, e.clientY - cy)
        const glow = Math.max(0, 1 - dist / 280)

        bio.style.textShadow =
          glow > 0.02
            ? `0 0 ${Math.round(glow * 18)}px rgba(255, 200, 235, ${(glow * 0.65).toFixed(2)})`
            : 'none'
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift' && !e.repeat) {
        $xray.set(true)
      }
    }

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        $xray.set(false)
      }
    }

    const onBlur = () => {
      $xray.set(false)
      stopHolding()
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerup', stopHolding)
    window.addEventListener('pointercancel', stopHolding)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)

    return () => {
      stopHolding()
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', stopHolding)
      window.removeEventListener('pointercancel', stopHolding)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  return (
    <>
      <div
        className="fixed inset-0 bg-black"
        onPointerDown={e => {
          if (e.button !== 0) return

          const target = e.target as HTMLElement

          if (target.closest('a, button, [data-ui-control]')) return

          if (holdRef.current?.timer !== null && holdRef.current?.timer !== undefined) {
            window.clearInterval(holdRef.current.timer)
          }

          handleRef.current?.setPointer(e.clientX, e.clientY)
          handleRef.current?.clickAt(e.clientX, e.clientY, false)

          const now = performance.now()

          const state = {
            lastMoveCheckAt: now,
            lastMoveX: e.clientX,
            lastMoveY: e.clientY,
            lastPopAt: now,
            timer: null as number | null,
            x: e.clientX,
            y: e.clientY
          }

          // Gentle outward pop only if held completely still on an already-popped hole
          state.timer = window.setInterval(() => {
            if (!holdRef.current) return

            const tick = performance.now()

            if (tick - holdRef.current.lastPopAt < 230) return

            if (handleRef.current?.clickAt(holdRef.current.x, holdRef.current.y, true)) {
              holdRef.current.lastPopAt = tick
            }
          }, 220)

          holdRef.current = state
        }}>
        <canvas className="fixed inset-0 h-full w-full" ref={canvasRef} />

        <div
          className="pointer-events-none fixed left-[30px] top-[30px] z-20 max-w-[calc(100vw-60px)]"
          ref={bioRef}>
          <p className="text-[13px] font-medium leading-[1.46] tracking-[-0.006em] text-white">
            I am a full stack, design engineer; top ~0.05% token user
            <br />
            &amp; have been coding since I was ~12
            <br />
            w/ over 18 years of professional experience
          </p>
        </div>

        <nav
          aria-label="Links"
          className="pointer-events-auto fixed bottom-[24px] left-[24px] z-20 flex items-center gap-3.5 text-white/85 drop-shadow-[0_1px_12px_rgba(32,0,18,0.5)] sm:bottom-auto sm:left-auto sm:right-[30px] sm:top-[30px] sm:gap-4"
          onClick={e => e.stopPropagation()}
          onPointerDown={e => e.stopPropagation()}>
          {BIO_LINKS.map(link => (
            <a
              aria-label={link.label}
              className="flex h-6 w-6 items-center justify-center transition-all hover:scale-110 hover:text-white"
              href={link.href}
              key={link.label}
              rel={
                link.href.startsWith('http')
                  ? 'noopener noreferrer'
                  : undefined
              }
              target={link.href.startsWith('http') ? '_blank' : undefined}
              title={link.label}>
              <SocialIcon name={link.icon} />
            </a>
          ))}
        </nav>

        <Controls
          onChange={setControls}
          onResetAll={() => {
            setControls(DEFAULT_CONTROLS)
            $shaderParams.set({ ...DEFAULT_SHADER_PARAMS })
          }}
          state={controls}
        />

        <Code opacity={controls.codeOpacity} />

        <Cursor />
      </div>
    </>
  )
}
