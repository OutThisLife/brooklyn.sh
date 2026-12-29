import { Leva, button, folder, useControls } from 'leva'
import { useEffect, useRef } from 'react'

import Code from './Code'
import Cursor from './Cursor'
import {
  type SceneConfig,
  type TypeGpuSceneHandle,
  mountTypeGpuScene
} from './gpu/scene'

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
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
    bevel: { label: 'Bevel', max: 0.72, min: 0.02, step: 0.01, value: 0.46 },
    codeMode: {
      label: 'Code',
      options: { 'Live WGSL': 'wgsl', TypeGPU: 'typegpu' },
      value: 'typegpu' as 'typegpu' | 'wgsl'
    },
    color: { label: 'Color', value: '#f51155' },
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
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true })

    return () => {
      window.removeEventListener('pointermove', onPointerMove)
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

        <p className="pointer-events-none fixed left-[30px] top-[30px] z-20 max-w-[calc(100vw-60px)] text-[12px] font-semibold leading-[1.38] text-white">
          I am a full stack, design engineer; top ~0.05% token user
          <br />
          &amp; have been coding since I was ~12
          <br />
          w/ over 18 years of professional experience
        </p>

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
