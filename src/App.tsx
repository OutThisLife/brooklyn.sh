import { Leva, button, folder, useControls } from 'leva'
import { useEffect, useRef } from 'react'

import Code from './Code'
import Cursor from './Cursor'
import {
  type SceneConfig,
  type TypeGpuSceneHandle,
  mountTypeGpuScene
} from './gpu/scene'
import { $shaderParams, $xray } from './store'

const BIO_LINKS = [
  { href: 'https://github.com/outthislife', label: 'github' },
  { href: 'https://x.com/imbabybrooklyn', label: 'x' },
  { href: 'https://linkedin.com/in/bbbrooklyn', label: 'linkedin' },
  { href: '/resume.pdf', label: 'resume' },
  { href: 'mailto:brooklyn.bb.nicholson@gmail.com', label: 'email' }
] as const

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const bioRef = useRef<HTMLDivElement>(null)
  const handleRef = useRef<TypeGpuSceneHandle | null>(null)

  useControls('(ﾉ◕ヮ◕)ﾉ*:･ﾟ✧ 🐇', {
    'Email Me': button(() => {
      window.location.href = 'mailto:brooklyn.bb.nicholson@gmail.com'
    }),
    GitHub: button(() =>
      window.open(
        'https://github.com/outthislife',
        '_blank',
        'noopener,noreferrer'
      )
    ),
    LinkedIn: button(() =>
      window.open(
        'https://linkedin.com/in/bbbrooklyn',
        '_blank',
        'noopener,noreferrer'
      )
    ),
    Resume: button(() =>
      window.open('/resume.pdf', '_blank', 'noopener,noreferrer')
    ),
    x: button(() =>
      window.open(
        'https://x.com/imbabybrooklyn',
        '_blank',
        'noopener,noreferrer'
      )
    )
  })

  const sceneControls = useControls({
    bevel: { label: 'Bevel', max: 0.96, min: 0.02, step: 0.01, value: 0.46 },
    codeMode: {
      label: 'Code',
      options: { 'Live WGSL': 'wgsl', TypeGPU: 'typegpu' },
      value: 'typegpu' as 'typegpu' | 'wgsl'
    },
    color: { label: 'Color', value: '#f51155' },
    enableSound: { label: 'Sound', value: true },
    fog: { label: 'Fog', value: '#f800a8' },
    gridSize: { label: 'Grid Size', max: 20, min: 4, step: 1, value: 16 }
  })

  const fxControls = useControls(
    'Effects',
    {
      bloom: folder({
        bloomRadius: { max: 2, min: 0, step: 0.01, value: 0.95 },
        bloomStrength: { max: 3, min: 0, step: 0.01, value: 0.25 },
        bloomThreshold: { max: 1, min: 0, step: 0.01, value: 0.01 },
        enableBloom: { value: true }
      }),
      grain: folder({
        blendMode: {
          options: {
            Add: 0,
            Multiply: 1,
            Overlay: 2,
            Screen: 3,
            'Soft Light': 4
          },
          value: 0
        },
        enableGrain: { value: false },
        intensity: { max: 1, min: 0, step: 0.003, value: 0.03 },
        size: { max: 5, min: 0.5, step: 0.1, value: 0.5 },
        speed: { max: 60, min: 0, step: 1, value: 12 }
      })
    },
    { collapsed: true }
  )

  const config: SceneConfig = {
    ...sceneControls,
    ...fxControls,
    codeMode: sceneControls.codeMode === 'wgsl' ? 'wgsl' : 'typegpu'
  }

  const configRef = useRef<SceneConfig>(config)

  configRef.current = config

  // Sync Leva bevel slider changes into the shared live shader params store.
  useEffect(() => {
    const prev = $shaderParams.get()

    if (Math.abs(prev.bevel - sceneControls.bevel) > 0.0001) {
      $shaderParams.set({ ...prev, bevel: sceneControls.bevel })
    }
  }, [sceneControls.bevel])

  useEffect(() => {
    handleRef.current?.updateConfig(configRef.current)
  }, [sceneControls, fxControls])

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
    const onPointerMove = (e: PointerEvent) => {
      handleRef.current?.setPointer(e.clientX, e.clientY)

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
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)

    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  return (
    <>
      <div
        className="fixed inset-0 bg-black"
        onClick={e => {
          if (window.getSelection()?.toString()) return
          handleRef.current?.clickAt(e.clientX, e.clientY)
        }}>
        <canvas className="fixed inset-0 h-full w-full" ref={canvasRef} />

        <div
          className="pointer-events-none fixed left-[30px] top-[30px] z-20 max-w-[calc(100vw-60px)]"
          ref={bioRef}>
          <p className="text-[12.5px] font-semibold leading-[1.42] tracking-[-0.01em] text-white">
            I am a full stack, design engineer; top ~0.05% token user
            <br />
            &amp; have been coding since I was ~12
            <br />
            w/ over 18 years of professional experience
          </p>
        </div>

        <nav
          aria-label="Links"
          className="pointer-events-auto fixed bottom-[68px] left-[30px] z-20 flex flex-wrap items-center gap-x-2 text-[11.5px] font-medium tracking-[-0.005em] text-white/60 sm:bottom-[29px]"
          onClick={e => e.stopPropagation()}>
          {BIO_LINKS.map((link, idx) => (
            <span className="inline-flex items-center gap-2" key={link.label}>
              {idx > 0 && (
                <span aria-hidden className="text-white/25">
                  /
                </span>
              )}
              <a
                className="transition-colors hover:text-white"
                href={link.href}
                rel={
                  link.href.startsWith('http')
                    ? 'noopener noreferrer'
                    : undefined
                }
                target={link.href.startsWith('http') ? '_blank' : undefined}>
                {link.label}
              </a>
            </span>
          ))}
        </nav>

        <Code />

        <Cursor />
      </div>

      <Leva
        collapsed
        theme={{ colors: { accent2: '#ec4899' } }}
        titleBar={{ filter: false }}
      />
    </>
  )
}
