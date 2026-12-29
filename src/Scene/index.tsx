import { Instances } from '@react-three/drei'
import type { ThreeEvent } from '@react-three/fiber'
import { useThree } from '@react-three/fiber'
import { useControls } from 'leva'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'

import Geometry from './Geometry'
import Material from './Material'
import Output from './Output'
import Particle from './Particle'
import Poof, { poof } from './Poof'

const ROT: [number, number, number] = [Math.PI / 5, -Math.PI / 4, 0]

const gridInvQ = new THREE.Quaternion()
  .setFromEuler(new THREE.Euler(...ROT))
  .invert()

const HIDE_MS = 1600

export default function Scene() {
  const viewport = useThree(st => st.viewport)

  const { color, gridSize } = useControls({
    color: { label: 'Color', value: '#f51155' },
    gridSize: { label: 'Grid Size', max: 20, min: 1, step: 1, value: 16 }
  })

  const span = useMemo(
    () => Math.max(4, Math.max(viewport.width, viewport.height) * 1.1),
    [viewport.height, viewport.width]
  )

  const steps = Math.max(gridSize - 1, 1)
  const spacing = useMemo(() => span / steps, [span, steps])
  const count = gridSize ** 2

  const positions = useMemo(
    () =>
      Array.from(
        { length: count },
        (_, i): [number, number, number] => [
          (Math.floor(i / gridSize) - steps / 2) * spacing,
          0,
          ((i % gridSize) - steps / 2) * spacing
        ]
      ),
    [count, gridSize, spacing, steps]
  )

  const cellPos = useCallback((i: number) => positions[i], [positions])

  const highlight = useMemo(() => {
    const o = new THREE.Vector3(
      (viewport.width / 2) * 0.4,
      (viewport.height / 2) * 0.4,
      10
    ).applyQuaternion(gridInvQ)

    const d = new THREE.Vector3(0, 0, -1).applyQuaternion(gridInvQ)

    if (Math.abs(d.y) < 0.0001) return -1

    const t = -o.y / d.y

    const cell = (v: number) =>
      Math.max(
        0,
        Math.min(gridSize - 1, Math.round(v / spacing + gridSize / 2 - 0.5))
      )

    return cell(o.x + t * d.x) * gridSize + cell(o.z + t * d.z)
  }, [gridSize, spacing, viewport.height, viewport.width])

  const [hidden, setHidden] = useState<Set<number>>(() => new Set())
  const timers = useRef<Set<number>>(new Set())

  useEffect(() => {
    const active = timers.current

    active.forEach(id => window.clearTimeout(id))
    active.clear()
    setHidden(new Set())

    return () => {
      active.forEach(id => window.clearTimeout(id))
      active.clear()
    }
  }, [gridSize])

  const onClickCell = (e: ThreeEvent<MouseEvent>) => {
    if (e.instanceId === undefined) return

    e.stopPropagation()

    const id = e.instanceId

    if (hidden.has(id)) return

    setHidden(s => new Set(s).add(id))

    poof(cellPos(id), spacing)

    const timer = window.setTimeout(() => {
      timers.current.delete(timer)
      setHidden(s => {
        if (!s.has(id)) return s

        const ns = new Set(s)

        ns.delete(id)

        return ns
      })
    }, HIDE_MS)

    timers.current.add(timer)
  }

  const particles = useMemo(
    () =>
      positions.map((position, i) => (
        <Particle
          color={color}
          hidden={hidden.has(i)}
          highlight={i === highlight}
          id={i}
          key={`${gridSize}-${i}`}
          position={position}
          spacing={spacing}
        />
      )),
    [color, gridSize, hidden, highlight, positions, spacing]
  )

  return (
    <>
      <group rotation={ROT}>
        <Instances key={gridSize} onClick={onClickCell} range={count}>
          <Geometry />
          <Material />

          {particles}
        </Instances>

        <Poof />
      </group>

      <Output />
    </>
  )
}
