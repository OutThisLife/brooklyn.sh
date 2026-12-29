import type { InstanceProps } from '@react-three/drei'
import { Instance } from '@react-three/drei'
import gsap from 'gsap'
import { memo, useEffect, useMemo, useRef } from 'react'
import type * as THREE from 'three'

function Particle({
  color,
  hidden = false,
  highlight,
  id = 0,
  seed,
  spacing,
  ...props
}: ParticleProps) {
  const ref = useRef<(THREE.Object3D & { color?: THREE.Color }) | null>(null)
  const init = useRef(false)
  const hiddenRef = useRef(hidden)

  hiddenRef.current = hidden

  const stableSeed = useMemo(
    () => seed ?? (id * 0.618033988749895) % 1,
    [id, seed]
  )

  const scale = useMemo(() => spacing * 0.9, [spacing])
  const scaleRef = useRef(scale)

  scaleRef.current = scale

  useEffect(() => {
    const current = ref.current

    if (!current) return

    const duration = Math.PI / 2 + stableSeed * Math.PI
    const delay = stableSeed * 1.8 + 0.2
    const scalar = stableSeed * 0.05 - 0.05
    let pulse: gsap.core.Tween | null = null

    const getRotation = () => ({
      [stableSeed < 0.5 ? 'x' : 'z']: `+=${Math.PI * 0.5}`,
      ease: ['power2.inOut', 'power3.inOut', 'power4.inOut'][
        Math.floor(stableSeed * 3)
      ]
    })

    const tl = gsap.timeline({
      defaults: { delay, duration, ease: 'power2.inOut' },
      onRepeat: () => {
        tl.clear().to(current.rotation, getRotation())
      },
      onStart: () => {
        if (hiddenRef.current) return

        pulse?.kill()
        pulse = gsap.to(current.scale, {
          delay,
          duration: 2,
          ease: 'sine.inOut',
          onComplete: () => {
            if (!hiddenRef.current) {
              const s = scaleRef.current

              gsap.set(current.scale, { x: s, y: s, z: s })
            }
          },
          repeat: 1,
          x: `+=${scalar}`,
          y: `+=${scalar}`,
          yoyo: true,
          z: `+=${scalar}`
        })
      },
      repeat: -1,
      repeatDelay: 2 + stableSeed
    })

    tl.clear().to(current.rotation, getRotation())

    return () => {
      pulse?.kill()
      tl.kill()
    }
  }, [stableSeed])

  useEffect(() => {
    ref.current?.color?.set(highlight ? 0xffffff : color)
    ref.current?.updateMatrix()
  }, [color, highlight])

  useEffect(() => {
    const c = ref.current

    if (!c) return

    const target = hidden ? 0.001 : scale

    if (!init.current) {
      init.current = true
      c.scale.setScalar(target)
      c.updateMatrix()

      return
    }

    const tween = gsap.to(c.scale, {
      duration: hidden ? 0.32 : 0.55,
      ease: hidden ? 'power2.in' : 'back.out(2.4)',
      onUpdate: () => c.updateMatrix(),
      overwrite: 'auto',
      x: target,
      y: target,
      z: target
    })

    return () => {
      tween.kill()
    }
  }, [hidden, scale])

  return <Instance color={color} ref={ref} {...props} />
}

export default memo(Particle)

interface ParticleProps extends InstanceProps {
  color: string
  hidden?: boolean
  highlight?: boolean
  seed?: number
  spacing: number
}
