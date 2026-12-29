import { useEffect, useMemo } from 'react'
import * as THREE from 'three'

import { createShape, eps } from '../../utils'

export default function Geometry() {
  const geometry = useMemo(() => {
    const mesh = new THREE.ExtrudeGeometry(createShape(1, 1, 0.175), {
      bevelEnabled: true,
      bevelSegments: 5,
      bevelSize: 0.15,
      curveSegments: 6,
      depth: 1 - 0.175 - eps
    })

    mesh.center()

    return mesh
  }, [])

  useEffect(() => () => geometry.dispose(), [geometry])

  return <primitive attach="geometry" object={geometry} />
}
