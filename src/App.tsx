import { Canvas } from '@react-three/fiber'
import { Leva, button, useControls } from 'leva'
import { Suspense, useState } from 'react'

import Code from './Code'
import Cursor from './Cursor'
import Env from './Env'
import Scene from './Scene'
import FX from './Scene/effects'

export default function App() {
  const [stage, setStage] = useState<HTMLDivElement | null>(null)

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

  return (
    <>
      <div className="fixed inset-0" ref={setStage}>
        <Canvas
          camera={{ zoom: 600 }}
          dpr={[1, 1.5]}
          eventPrefix="client"
          eventSource={stage ?? undefined}
          gl={{ antialias: false, powerPreference: 'high-performance' }}
          orthographic>
          <Suspense>
            <Scene />
            <FX />
          </Suspense>

          <Suspense fallback={null}>
            <Env />
          </Suspense>
        </Canvas>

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
