import { initWithGLFallback, isGLRoot } from '@typegpu/gl'
import { sdRoundedBox3d, sdSphere } from '@typegpu/sdf'
import tgpu, { type TgpuRoot } from 'typegpu'
import { fullScreenTriangle } from 'typegpu/common'
import * as d from 'typegpu/data'
import * as std from 'typegpu/std'

import { $backend, $output } from '../store'

const PI = Math.PI
const MAX_POOFS = 8
const HIDE_SEC = 1.6
const REAPPEAR_SEC = 0.55
const POOF_LIFE_SEC = 1.05

// Same isometric tilt as the original scene: Euler(PI/5, -PI/4, 0) in XYZ order.
const RX = PI / 5
const RY = -PI / 4

const CX = Math.cos(RX)
const SX = Math.sin(RX)
const CY = Math.cos(RY)
const SY = Math.sin(RY)

const worldToGrid = (x: number, y: number, z: number): [number, number, number] => [
  CY * x + SX * SY * y - CX * SY * z,
  CX * y + SX * z,
  SY * x - SX * CY * y + CX * CY * z
]

export interface SceneConfig {
  bevel: number
  blendMode: number
  bloomRadius: number
  bloomStrength: number
  bloomThreshold: number
  codeMode: 'typegpu' | 'wgsl'
  color: string
  enableBloom: boolean
  enableGrain: boolean
  fog: string
  gridSize: number
  intensity: number
  size: number
  speed: number
}

const Uniforms = d.struct({
  activePoofs: d.f32,
  bevel: d.f32,
  color: d.vec3f,
  fog: d.vec3f,
  gridSize: d.f32,
  halfView: d.vec2f,
  highlightCell: d.vec2f,
  mouseWorld: d.vec3f,
  poofs: d.arrayOf(d.vec4f, MAX_POOFS),
  spacing: d.f32,
  time: d.f32
})

const PostUniforms = d.struct({
  blendMode: d.f32,
  bloomEnabled: d.f32,
  bloomRadius: d.f32,
  bloomStrength: d.f32,
  bloomThreshold: d.f32,
  grainEnabled: d.f32,
  grainIntensity: d.f32,
  grainSize: d.f32,
  grainTime: d.f32,
  texelSize: d.vec2f
})

const hexToVec3 = (hex: string): d.v3f => {
  const clean = hex.replace('#', '')

  const full =
    clean.length === 3
      ? clean
          .split('')
          .map(c => c + c)
          .join('')
      : clean

  const n = Number.parseInt(full, 16) || 0

  return d.vec3f(
    ((n >> 16) & 255) / 255,
    ((n >> 8) & 255) / 255,
    (n & 255) / 255
  )
}

const sgn = (n: number) => `${n >= 0 ? '+' : '-'}${Math.abs(n).toFixed(2)}`

const numberLines = (src: string) =>
  src
    .split('\n')
    .map((ln, i) => `${String(i + 1).padStart(3, ' ')} │ ${ln}`)
    .join('\n')

const TYPEGPU_DISPLAY_SOURCE = numberLines(`import { sdRoundedBox3d, sdSphere } from '@typegpu/sdf'
import tgpu from 'typegpu'
import * as d from 'typegpu/data'
import * as std from 'typegpu/std'

// Zero-polygon SDF bunny cubes — analytical AABB + local bevel march
const mouseWorld = d.vec3f({mx}, {my}, {mz})
const time = {t}

const intersectRoundedCube = tgpu.fn([d.vec3f, d.vec3f, d.f32, d.f32], d.f32)(
  (roLocal, rdLocal, half, bevel) => {
    'use gpu'
    const slab = intersectBox(roLocal, rdLocal, half)
    if (slab.y <= std.max(slab.x, 0.0)) return -1.0
    const rad = half * bevel
    const inner = d.vec3f(half - rad)
    let t = std.max(slab.x, 0.0)
    for (let i = 0; i < 8; i++) {
      const dist = sdRoundedBox3d(std.add(roLocal, std.mul(rdLocal, t)), inner, rad)
      if (dist < half * 0.002) return t
      t = t + dist
      if (t > slab.y) break
    }
    return -1.0
  }
)

const roundedBoxNormal = tgpu.fn([d.vec3f, d.vec3f], d.vec3f)((p, b) => {
  'use gpu'
  const q = std.sub(std.abs(p), b)
  return std.normalize(std.mul(std.max(q, d.vec3f(0)), std.sign(p)))
})`)

// --- Pure GPU helper functions compiled by unplugin-typegpu ---

const toGridFn = tgpu.fn([d.vec3f], d.vec3f)(v => {
  'use gpu'

  return d.vec3f(
    0.70710678 * v.x - 0.41562694 * v.y + 0.5720614 * v.z,
    0.80901699 * v.y + 0.58778525 * v.z,
    -0.70710678 * v.x - 0.41562694 * v.y + 0.5720614 * v.z
  )
})

const toWorldFn = tgpu.fn([d.vec3f], d.vec3f)(v => {
  'use gpu'

  return d.vec3f(
    0.70710678 * v.x - 0.70710678 * v.z,
    -0.41562694 * v.x + 0.80901699 * v.y - 0.41562694 * v.z,
    0.5720614 * v.x + 0.58778525 * v.y + 0.5720614 * v.z
  )
})

const rotate2d = tgpu.fn([d.vec2f, d.f32], d.vec2f)((p, a) => {
  'use gpu'
  const c = std.cos(a)
  const s = std.sin(a)

  return d.vec2f(c * p.x - s * p.y, s * p.x + c * p.y)
})

const cellSeedFn = tgpu.fn([d.vec2f], d.f32)(cell => {
  'use gpu'
  const id = std.abs(cell.x * 17.0 + cell.y * 31.0 + cell.x * cell.y * 0.37)

  return std.fract(id * 0.618033988749895)
})

const cellAngleFn = tgpu.fn([d.f32, d.f32], d.f32)((time, seed) => {
  'use gpu'
  const delay = seed * 1.8 + 0.2
  const dur = 1.5707963 + seed * 3.1415926
  const period = dur + 2.0 + seed
  const t = std.max(0.0, time - delay)
  const cycle = std.floor(t / period)
  const u = std.clamp((t - cycle * period) / dur, 0.0, 1.0)
  let eased = d.f32(0)

  if (u < 0.5) {
    eased = 4.0 * u * u * u
  } else {
    const k = -2.0 * u + 2.0

    eased = 1.0 - k * k * k * 0.5
  }

  return (cycle + eased) * 1.5707963
})

const cellPulseFn = tgpu.fn([d.f32, d.f32], d.f32)((time, seed) => {
  'use gpu'
  const delay = seed * 1.8 + 0.2
  const dur = 1.5707963 + seed * 3.1415926
  const period = dur + 2.0 + seed
  const t = std.max(0.0, time - delay)
  const localT = t - std.floor(t / period) * period
  const wave = std.sin(std.clamp(localT / 4.0, 0.0, 1.0) * 3.1415926)

  return 1.0 + wave * (seed * 0.045 - 0.045)
})

const rotateLocalCell = tgpu.fn([d.vec3f, d.f32, d.f32], d.vec3f)(
  (p, angle, seed) => {
    'use gpu'

    if (seed < 0.5) {
      const yz = rotate2d(d.vec2f(p.y, p.z), -angle)

      return d.vec3f(p.x, yz.x, yz.y)
    }

    const xy = rotate2d(d.vec2f(p.x, p.y), -angle)

    return d.vec3f(xy.x, xy.y, p.z)
  }
)

// Exact ray-AABB slab intersection for [-half, +half]^3.
const intersectBox = tgpu.fn([d.vec3f, d.vec3f, d.f32], d.vec2f)(
  (ro, rd, half) => {
    'use gpu'

    const inv = d.vec3f(
      1.0 / std.select(rd.x, 0.00001, std.abs(rd.x) < 0.00001),
      1.0 / std.select(rd.y, 0.00001, std.abs(rd.y) < 0.00001),
      1.0 / std.select(rd.z, 0.00001, std.abs(rd.z) < 0.00001)
    )

    const h = d.vec3f(half, half, half)
    const nh = d.vec3f(-half, -half, -half)
    const t0 = std.mul(std.sub(nh, ro), inv)
    const t1 = std.mul(std.sub(h, ro), inv)
    const tMin = std.min(t0, t1)
    const tMax = std.max(t0, t1)

    return d.vec2f(
      std.max(std.max(tMin.x, tMin.y), tMin.z),
      std.min(std.min(tMax.x, tMax.y), tMax.z)
    )
  }
)

// Exact analytical gradient of sdRoundedBox3d (zero finite-difference calls!).
const roundedBoxNormal = tgpu.fn([d.vec3f, d.vec3f], d.vec3f)((p, b) => {
  'use gpu'
  const q = std.sub(std.abs(p), b)

  const s = d.vec3f(
    std.select(-1.0, 1.0, p.x >= 0.0),
    std.select(-1.0, 1.0, p.y >= 0.0),
    std.select(-1.0, 1.0, p.z >= 0.0)
  )

  const pos = std.max(q, d.vec3f(0.0, 0.0, 0.0))
  const len = std.length(pos)

  if (len > 0.00001) {
    return std.div(std.mul(pos, s), len)
  }

  if (q.x >= q.y && q.x >= q.z) {
    return d.vec3f(s.x, 0.0, 0.0)
  }

  if (q.y >= q.z) {
    return d.vec3f(0.0, s.y, 0.0)
  }

  return d.vec3f(0.0, 0.0, s.z)
})

const hash21 = tgpu.fn([d.vec2f], d.f32)(p => {
  'use gpu'

  return std.fract(std.sin(std.dot(p, d.vec2f(12.9898, 78.233))) * 43758.5453)
})

const loadTexture = async (root: TgpuRoot, url: string) => {
  const res = await fetch(url)
  const blob = await res.blob()
  const bitmap = await createImageBitmap(blob)

  const tex = root
    .createTexture({
      format: 'rgba8unorm',
      size: [bitmap.width, bitmap.height] as const
    })
    .$usage('sampled', 'render')

  tex.write(bitmap)
  bitmap.close()

  return tex
}

export interface TypeGpuSceneHandle {
  clickAt: (clientX: number, clientY: number) => void
  destroy: () => void
  setPointer: (clientX: number, clientY: number) => void
  updateConfig: (next: SceneConfig) => void
}

export async function mountTypeGpuScene(
  canvas: HTMLCanvasElement,
  initialConfig: SceneConfig
): Promise<TypeGpuSceneHandle> {
  const root = await initWithGLFallback()

  $backend.set(isGLRoot(root) ? 'webgl2' : 'webgpu')

  const context = root.configureContext({
    alphaMode: 'opaque',
    canvas
  })

  const canvasFormat =
    navigator.gpu?.getPreferredCanvasFormat?.() ?? 'bgra8unorm'

  const [tex0, tex1] = await Promise.all([
    loadTexture(root, '/tex0.png'),
    loadTexture(root, '/tex1.png')
  ])

  const tex0View = tex0.createView()
  const tex1View = tex1.createView()

  const linearSampler = root.createSampler({
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    magFilter: 'linear',
    minFilter: 'linear'
  })

  let config = { ...initialConfig }
  let widthCss = canvas.clientWidth || window.innerWidth
  let heightCss = canvas.clientHeight || window.innerHeight
  let dpr = Math.min(window.devicePixelRatio || 1, 1.5)

  let sceneTex = root
    .createTexture({
      format: 'rgba8unorm',
      size: [
        Math.max(1, Math.round(widthCss * dpr)),
        Math.max(1, Math.round(heightCss * dpr))
      ] as const
    })
    .$usage('sampled', 'render')

  let sceneSampleView = sceneTex.createView()
  let sceneRenderView = sceneTex.createView('render')

  const uniforms = root.createUniform(Uniforms, {
    activePoofs: 0,
    bevel: config.bevel,
    color: hexToVec3(config.color),
    fog: hexToVec3(config.fog),
    gridSize: config.gridSize,
    halfView: d.vec2f(widthCss / 1200, heightCss / 1200),
    highlightCell: d.vec2f(0, 0),
    mouseWorld: d.vec3f(0, 0, 0),
    poofs: Array.from({ length: MAX_POOFS }, () => d.vec4f(0, 0, -100, 0)),
    spacing: 0.28,
    time: 0
  })

  const postUniforms = root.createUniform(PostUniforms, {
    blendMode: config.blendMode,
    bloomEnabled: config.enableBloom ? 1 : 0,
    bloomRadius: config.bloomRadius,
    bloomStrength: config.bloomStrength,
    bloomThreshold: config.bloomThreshold,
    grainEnabled: config.enableGrain ? 1 : 0,
    grainIntensity: config.intensity,
    grainSize: config.size,
    grainTime: 0,
    texelSize: d.vec2f(1 / (widthCss * dpr), 1 / (heightCss * dpr))
  })

  const postLayout = tgpu.bindGroupLayout({
    sceneTex: { texture: d.texture2d(d.f32) }
  })

  let postBindGroup = root.createBindGroup(postLayout, {
    sceneTex: sceneSampleView
  })

  // Scale for one cell (fast-paths past poof loop when activePoofs == 0).
  const cellScaleFn = tgpu.fn([d.vec2f, d.f32, d.f32], d.f32)(
    (cell, time, seed) => {
      'use gpu'
      let s = cellPulseFn(time, seed)

      if (uniforms.$.activePoofs > 0.5) {
        for (let i = 0; i < MAX_POOFS; i++) {
          const pf = uniforms.$.poofs[i]

          if (pf.w > 0.5) {
            const dCell = std.abs(cell.x - pf.x) + std.abs(cell.y - pf.y)

            if (dCell < 0.1) {
              const age = time - pf.z

              if (age >= 0.0 && age < HIDE_SEC) {
                const k = std.clamp(age / 0.32, 0.0, 1.0)

                s = s * std.mix(1.0, 0.001, k * k)
              } else if (age >= HIDE_SEC && age < HIDE_SEC + REAPPEAR_SEC) {
                const k = std.clamp((age - HIDE_SEC) / REAPPEAR_SEC, 0.0, 1.0)
                const c1 = 2.4
                const c3 = c1 + 1.0
                const u = k - 1.0
                const bounce = 1.0 + c3 * u * u * u + c1 * u * u

                s = s * std.max(0.001, bounce)
              }
            }
          }
        }
      }

      return s
    }
  )

  // Ray-vs-single-cell analytical AABB entry + exact local bevel march.
  // Returns hit t (or 1e6 on miss). Runs trig ONCE per candidate cell, zero trig inside loop!
  const intersectCell = tgpu.fn(
    [d.vec3f, d.vec3f, d.vec2f, d.f32],
    d.f32
  )((ro, rd, cell, bestT) => {
    'use gpu'
    const sp = uniforms.$.spacing
    const center = d.vec3f(cell.x * sp, 0.0, cell.y * sp)
    const toC = std.sub(center, ro)
    const proj = std.dot(toC, rd)
    const maxR = sp * 0.92
    const perpSq = std.dot(toC, toC) - proj * proj

    // 3-ALU bounding-sphere pre-reject before any trig or SDF work!
    if (perpSq > maxR * maxR || proj - maxR > bestT) {
      return 1000000.0
    }

    const seed = cellSeedFn(cell)
    const sc = cellScaleFn(cell, uniforms.$.time, seed)
    const half = sp * 0.415 * sc

    if (half < 0.001) {
      return 1000000.0
    }

    const angle = cellAngleFn(uniforms.$.time, seed)
    const roL = rotateLocalCell(std.sub(ro, center), angle, seed)
    const rdL = rotateLocalCell(rd, angle, seed)
    const slab = intersectBox(roL, rdL, half)

    if (slab.y <= std.max(slab.x, 0.0) || slab.x > bestT) {
      return 1000000.0
    }

    const rad = half * uniforms.$.bevel
    const outer = d.vec3f(half, half, half)
    const tEnd = std.min(slab.y, bestT)
    const eps = half * 0.002
    let t = std.max(slab.x, 0.0)

    for (let i = 0; i < 10; i++) {
      const p = std.add(roL, std.mul(rdL, t))
      const dist = sdRoundedBox3d(p, outer, rad)

      if (dist < eps) {
        return t
      }

      t = t + dist

      if (t > tEnd) {
        break
      }
    }

    return 1000000.0
  })

  // Poof burst SDF glow accumulated analytically along the ray (skipped when idle).
  const evalPoofGlow = tgpu.fn([d.vec3f, d.vec3f, d.f32], d.vec3f)(
    (ro, rd, maxT) => {
      'use gpu'
      let glow = d.vec3f(0, 0, 0)

      if (uniforms.$.activePoofs < 0.5) {
        return glow
      }

      const sp = uniforms.$.spacing
      const time = uniforms.$.time

      for (let slot = 0; slot < MAX_POOFS; slot++) {
        const pf = uniforms.$.poofs[slot]

        if (pf.w > 0.5) {
          const age = time - pf.z

          if (age >= 0.0 && age < POOF_LIFE_SEC) {
            const originCell = d.vec3f(pf.x * sp, 0.0, pf.y * sp)
            const toOrigin = std.sub(originCell, ro)
            const projO = std.dot(toOrigin, rd)
            const perpO = std.dot(toOrigin, toOrigin) - projO * projO
            const poofBound = sp * 1.45

            if (perpO < poofBound * poofBound) {
              for (let i = 0; i < 14; i++) {
                const fi = d.f32(i)
                const h1 = hash21(d.vec2f(fi * 1.31, pf.z * 7.13))
                const h2 = hash21(d.vec2f(fi * 3.77 + 2.1, pf.z * 3.91))
                const h3 = hash21(d.vec2f(fi * 5.19 + 4.7, pf.z * 5.27))
                const delay = h1 * 0.1
                const t = age - delay

                if (t > 0.0 && t < 0.78) {
                  const moveU = std.clamp(t / 0.7, 0.0, 1.0)
                  const easeOut = 1.0 - (1.0 - moveU) * (1.0 - moveU)

                  const dir = std.normalize(
                    d.vec3f(h1 - 0.5, h2 * 0.65 + 0.55, h3 - 0.5)
                  )

                  const startOff = d.vec3f(
                    (h2 - 0.5) * 0.35 * sp,
                    (h3 - 0.5) * 0.18 * sp,
                    (h1 - 0.5) * 0.35 * sp
                  )

                  const reach = (0.58 + h3 * 0.52) * sp * easeOut

                  const pos = std.add(
                    std.add(originCell, startOff),
                    std.mul(dir, reach)
                  )

                  const grow = std.clamp(t / 0.14, 0.0, 1.0)
                  const fade = 1.0 - std.smoothstep(0.2, 0.75, t)
                  const radius = sp * (0.024 + h2 * 0.02) * grow * fade

                  const toP = std.sub(pos, ro)
                  const proj = std.dot(toP, rd)

                  if (proj > 0.0 && proj < maxT + sp) {
                    const closest = std.add(ro, std.mul(rd, proj))
                    const dist = sdSphere(std.sub(closest, pos), radius)

                    const dotMask = std.smoothstep(
                      radius * 0.45,
                      -radius * 0.2,
                      dist
                    )

                    const halo =
                      std.exp(-std.max(0.0, dist) / (sp * 0.035)) * 0.14 * fade

                    const tint = std.select(
                      d.vec3f(1.0, 0.98, 1.0),
                      d.vec3f(1.0, 0.71, 0.82),
                      i % 4 === 0
                    )

                    glow = std.add(
                      glow,
                      std.mul(tint, (dotMask * 1.15 + halo) * fade)
                    )
                  }
                }
              }
            }
          }
        }
      }

      return glow
    }
  )

  // --- Pass 1: Analytical-AABB + Local-SDF Bunny Cubes -> sceneTex ---
  const scenePipeline = root.createRenderPipeline({
    fragment: ({ uv }) => {
      'use gpu'
      const ndc = d.vec2f(uv.x * 2.0 - 1.0, (1.0 - uv.y) * 2.0 - 1.0)

      const rayWorldOrigin = d.vec3f(
        ndc.x * uniforms.$.halfView.x,
        ndc.y * uniforms.$.halfView.y,
        5.0
      )

      const ro = toGridFn(rayWorldOrigin)
      const rd = std.normalize(toGridFn(d.vec3f(0.0, 0.0, -1.0)))

      const sp = uniforms.$.spacing

      // Intersect ortho ray with y = 0 grid plane to find the exact 7-cell footprint.
      const tPlane = -ro.y / rd.y
      const pPlane = std.add(ro, std.mul(rd, tPlane))
      const base = std.round(d.vec2f(pPlane.x / sp, pPlane.z / sp))

      // Candidate cells in front-to-back order along rd = (-0.57, -0.59, -0.57).
      const candidates = [
        d.vec2f(1.0, 1.0),
        d.vec2f(1.0, 0.0),
        d.vec2f(0.0, 1.0),
        d.vec2f(0.0, 0.0),
        d.vec2f(-1.0, 0.0),
        d.vec2f(0.0, -1.0),
        d.vec2f(-1.0, -1.0)
      ]

      let bestT = d.f32(1000000)
      let winCell = d.vec2f(base.x, base.y)

      for (let i = 0; i < 7; i++) {
        const c = std.add(base, candidates[i])
        const tHit = intersectCell(ro, rd, c, bestT)

        if (tHit < bestT) {
          bestT = tHit
          winCell = d.vec2f(c.x, c.y)
        }
      }

      let col = d.vec3f(0.13, 0.01, 0.06)

      if (bestT < 999999.0) {
        const hitPos = std.add(ro, std.mul(rd, bestT))
        const seed = cellSeedFn(winCell)
        const angle = cellAngleFn(uniforms.$.time, seed)
        const sc = cellScaleFn(winCell, uniforms.$.time, seed)
        const center = d.vec3f(winCell.x * sp, 0.0, winCell.y * sp)
        const local = rotateLocalCell(std.sub(hitPos, center), angle, seed)
        const half = std.max(0.0001, sp * 0.415 * sc)
        const rad = half * uniforms.$.bevel
        const inner = d.vec3f(half - rad, half - rad, half - rad)

        // Exact analytical normal in local space -> unrotate to grid -> world!
        const nLocal = roundedBoxNormal(local, inner)
        const nGrid = rotateLocalCell(nLocal, -angle, seed)
        const nWorld = std.normalize(toWorldFn(nGrid))

        const q = std.div(local, half)
        const aq = std.abs(q)

        // Box-mapped face UVs in [0, 1]
        let faceUv = d.vec2f(q.x * 0.5 + 0.5, q.z * 0.5 + 0.5)

        if (aq.x >= aq.y && aq.x >= aq.z) {
          faceUv = d.vec2f(q.z * 0.5 + 0.5, q.y * 0.5 + 0.5)
        } else if (aq.z >= aq.x && aq.z >= aq.y) {
          faceUv = d.vec2f(q.x * 0.5 + 0.5, q.y * 0.5 + 0.5)
        }

        const worldHit = toWorldFn(hitPos)
        const mv = std.sub(uniforms.$.mouseWorld.xy, worldHit.xy)
        const mvLen = std.length(mv)

        const st = std.sub(std.mul(faceUv, 2.2), d.vec2f(0.6, 0.6))

        const spun = std.add(
          rotate2d(
            std.sub(st, d.vec2f(0.5, 0.5)),
            mvLen * 3.1415926 + uniforms.$.time * 0.15
          ),
          d.vec2f(0.5, 0.5)
        )

        const inTex =
          spun.x >= 0.0 && spun.x <= 1.0 && spun.y >= 0.0 && spun.y <= 1.0

        const clampedUv = std.clamp(
          spun,
          d.vec2f(0.0, 0.0),
          d.vec2f(1.0, 1.0)
        )

        const sample0 = std.textureSampleLevel(
          tex0View.$,
          linearSampler.$,
          clampedUv,
          0
        )

        const sample1 = std.textureSampleLevel(
          tex1View.$,
          linearSampler.$,
          clampedUv,
          0
        )

        const isHighlight =
          std.abs(winCell.x - uniforms.$.highlightCell.x) +
            std.abs(winCell.y - uniforms.$.highlightCell.y) <
          0.1

        let baseCol = d.vec3f(
          uniforms.$.color.x,
          uniforms.$.color.y,
          uniforms.$.color.z
        )

        if (isHighlight) {
          baseCol = d.vec3f(0.98, 0.9, 0.95)
        }

        const isBottom = std.step(q.y, -0.45)
        const onMarkedFace = q.y > 0.62 || q.z < -0.62

        const texCol = std.mix(
          sample0,
          sample1,
          std.select(isBottom, 0.0, isHighlight)
        )

        const invFactor = 1.0 - std.smoothstep(0.2, 0.745, mvLen)

        const markRgb = std.mix(
          texCol.rgb,
          std.sub(d.vec3f(1.0, 1.0, 1.0), texCol.rgb),
          invFactor
        )

        const markAlpha = std.select(
          0.0,
          std.pow(texCol.a, 3.2),
          inTex && onMarkedFace
        )

        const edgeGlow =
          std.smoothstep(
            0.55,
            1.15,
            std.length(std.sub(faceUv, d.vec2f(0.5, 0.5))) * 2.0
          ) * 0.14

        let albedo = std.mix(baseCol, d.vec3f(1.12, 0.78, 0.94), edgeGlow)

        albedo = std.mix(
          albedo,
          std.mul(markRgb, std.select(0.95, 1.15, isHighlight)),
          markAlpha * std.select(0.45, 0.72, isHighlight)
        )

        const spot = 1.0 - std.smoothstep(-0.2, 0.6, mvLen)

        albedo = std.mix(albedo, std.mul(albedo, 1.2), spot)

        // Studio lighting + zero-cost analytical crevice AO
        const lKey = std.normalize(d.vec3f(-0.35, 0.8, 0.55))
        const lFill = std.normalize(d.vec3f(0.7, -0.15, 0.5))
        const vDir = d.vec3f(0.0, 0.0, 1.0)
        const hKey = std.normalize(std.add(lKey, vDir))

        const diffKey = std.max(0.0, std.dot(nWorld, lKey))
        const diffFill = std.max(0.0, std.dot(nWorld, lFill))
        const spec = std.pow(std.max(0.0, std.dot(nWorld, hKey)), 24.0)

        const fresnel = std.pow(
          1.0 - std.max(0.0, std.dot(nWorld, vDir)),
          3.0
        )

        // Analytical crease AO: deeper shading toward the lower crevices between cubes
        const heightAo = std.smoothstep(-half * 0.95, half * 0.55, hitPos.y)
        const ao = 0.42 + 0.58 * heightAo

        const lighting = std.add(
          std.add(
            d.vec3f(0.18, 0.1, 0.16),
            std.mul(d.vec3f(0.82, 0.72, 0.78), diffKey * 0.8)
          ),
          std.mul(d.vec3f(0.45, 0.12, 0.34), diffFill * 0.42)
        )

        col = std.mul(std.mul(albedo, lighting), ao)
        col = std.add(
          col,
          std.mul(d.vec3f(1.0, 0.82, 0.92), spec * 0.26 * ao)
        )
        col = std.add(
          col,
          std.mul(d.vec3f(1.0, 0.32, 0.72), fresnel * 0.2)
        )

        if (isHighlight) {
          col = std.add(col, d.vec3f(0.22, 0.16, 0.2))
        }

        const fogFactor = 1.0 - std.exp(-bestT * bestT * 0.0085)

        col = std.mix(col, uniforms.$.fog, std.clamp(fogFactor, 0.0, 0.55))
      }

      const poofLight = evalPoofGlow(
        ro,
        rd,
        std.select(tPlane + sp, bestT, bestT < 999999.0)
      )

      col = std.add(col, poofLight)

      return d.vec4f(col, 1.0)
    },
    targets: { format: 'rgba8unorm' },
    vertex: fullScreenTriangle
  })

  // --- Pass 2: Fast 8-Tap Bloom + Optional Film Grain -> Canvas ---
  const postPipeline = root.createRenderPipeline({
    fragment: ({ uv }) => {
      'use gpu'

      const base = std.textureSampleLevel(
        postLayout.$.sceneTex,
        linearSampler.$,
        uv,
        0
      )

      let color = d.vec3f(base.x, base.y, base.z)

      if (postUniforms.$.bloomEnabled > 0.5) {
        const px = std.mul(
          postUniforms.$.texelSize,
          3.0 + postUniforms.$.bloomRadius * 7.0
        )

        const thresh = postUniforms.$.bloomThreshold
        let acc = d.vec3f(0.0, 0.0, 0.0)

        const offsets = [
          d.vec2f(1.0, 0.0),
          d.vec2f(-1.0, 0.0),
          d.vec2f(0.0, 1.0),
          d.vec2f(0.0, -1.0),
          d.vec2f(1.4, 1.4),
          d.vec2f(-1.4, 1.4),
          d.vec2f(1.4, -1.4),
          d.vec2f(-1.4, -1.4)
        ]

        for (let i = 0; i < 8; i++) {
          const off = offsets[i]

          const sUv = std.clamp(
            std.add(uv, d.vec2f(off.x * px.x, off.y * px.y)),
            d.vec2f(0.0, 0.0),
            d.vec2f(1.0, 1.0)
          )

          const s = std.textureSampleLevel(
            postLayout.$.sceneTex,
            linearSampler.$,
            sUv,
            0
          ).rgb

          const lum = std.dot(s, d.vec3f(0.2126, 0.7152, 0.0722))
          const bright = std.max(0.0, lum - thresh) / std.max(0.001, lum)

          acc = std.add(acc, std.mul(s, bright))
        }

        color = std.add(
          color,
          std.mul(acc, (postUniforms.$.bloomStrength * 0.55) / 8.0)
        )
      }

      if (postUniforms.$.grainEnabled > 0.5) {
        const gUv = std.add(
          std.mul(uv, postUniforms.$.grainSize * 200.0),
          d.vec2f(postUniforms.$.grainTime, postUniforms.$.grainTime * 1.37)
        )

        const n = (hash21(gUv) * 2.0 - 1.0) * postUniforms.$.grainIntensity

        color = std.add(color, d.vec3f(n, n, n))
      }

      return d.vec4f(
        std.clamp(color, d.vec3f(0.0, 0.0, 0.0), d.vec3f(1.0, 1.0, 1.0)),
        1.0
      )
    },
    targets: { format: canvasFormat },
    vertex: fullScreenTriangle
  })

  // Compile actual live WGSL source once for the WGSL code overlay mode!
  let wgslDisplaySource = TYPEGPU_DISPLAY_SOURCE

  try {
    const resolved = tgpu.resolve([
      cellSeedFn,
      cellAngleFn,
      intersectBox,
      intersectCell,
      roundedBoxNormal
    ])

    wgslDisplaySource = numberLines(
      `// Live WGSL compiled by TypeGPU (${isGLRoot(root) ? 'WebGL2 fallback' : 'WebGPU'})\n// uMouse = vec3f({mx}, {my}, {mz})  uTime = {t}\n\n${resolved.trim()}`
    )
  } catch {
    // Keep TypeGPU TypeScript display if resolve fails in fallback mode.
  }

  // Track active click/poof slots (ring buffer of 8)
  const poofVecs: d.v4f[] = Array.from({ length: MAX_POOFS }, () =>
    d.vec4f(0, 0, -100, 0)
  )

  let poofCursor = 0
  let pointerNdcX = 0
  let pointerNdcY = 0
  let mouseWorldX = 0
  let mouseWorldY = 0
  let currentSpacing = 0.28
  let highlightX = 0
  let highlightZ = 0

  const computeGridMetrics = () => {
    const viewW = widthCss / 600
    const viewH = heightCss / 600
    const span = Math.max(4, Math.max(viewW, viewH) * 1.1)
    const steps = Math.max(config.gridSize - 1, 1)

    currentSpacing = span / steps

    const o = worldToGrid((viewW / 2) * 0.4, (viewH / 2) * 0.4, 10)
    const dir = worldToGrid(0, 0, -1)

    if (Math.abs(dir[1]) > 0.0001) {
      const hitT = -o[1] / dir[1]

      highlightX = Math.round((o[0] + hitT * dir[0]) / currentSpacing)
      highlightZ = Math.round((o[2] + hitT * dir[2]) / currentSpacing)
    }
  }

  const resize = () => {
    widthCss = canvas.clientWidth || window.innerWidth
    heightCss = canvas.clientHeight || window.innerHeight
    dpr = Math.min(window.devicePixelRatio || 1, 1.5)

    const pw = Math.max(1, Math.round(widthCss * dpr))
    const ph = Math.max(1, Math.round(heightCss * dpr))

    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw
      canvas.height = ph
      sceneTex.destroy()
      sceneTex = root
        .createTexture({
          format: 'rgba8unorm',
          size: [pw, ph] as const
        })
        .$usage('sampled', 'render')
      sceneSampleView = sceneTex.createView()
      sceneRenderView = sceneTex.createView('render')
      postBindGroup = root.createBindGroup(postLayout, {
        sceneTex: sceneSampleView
      })
    }

    computeGridMetrics()
  }

  resize()
  window.addEventListener('resize', resize, { passive: true })

  let rafId = 0
  let destroyed = false
  const startTime = performance.now()
  let lastFrame = startTime
  let grainTime = 0
  let lastCodeTick = 0

  const render = (now: number) => {
    if (destroyed) return

    const elapsed = (now - startTime) / 1000
    const dt = Math.min(0.1, (now - lastFrame) / 1000)

    lastFrame = now
    grainTime += dt * config.speed

    const halfW = widthCss / 1200
    const halfH = heightCss / 1200

    mouseWorldX = pointerNdcX * halfW
    mouseWorldY = pointerNdcY * halfH

    let hasActivePoof = 0

    for (let i = 0; i < MAX_POOFS; i++) {
      const p = poofVecs[i]

      if (p.w > 0.5 && elapsed - p.z < HIDE_SEC + REAPPEAR_SEC) {
        hasActivePoof = 1

        break
      }
    }

    uniforms.write({
      activePoofs: hasActivePoof,
      bevel: config.bevel,
      color: hexToVec3(config.color),
      fog: hexToVec3(config.fog),
      gridSize: config.gridSize,
      halfView: d.vec2f(halfW, halfH),
      highlightCell: d.vec2f(highlightX, highlightZ),
      mouseWorld: d.vec3f(mouseWorldX, mouseWorldY, 0),
      poofs: poofVecs,
      spacing: currentSpacing,
      time: elapsed
    })

    postUniforms.write({
      blendMode: config.blendMode,
      bloomEnabled: config.enableBloom ? 1 : 0,
      bloomRadius: config.bloomRadius,
      bloomStrength: config.bloomStrength,
      bloomThreshold: config.bloomThreshold,
      grainEnabled: config.enableGrain ? 1 : 0,
      grainIntensity: config.intensity,
      grainSize: config.size,
      grainTime,
      texelSize: d.vec2f(1 / canvas.width, 1 / canvas.height)
    })

    scenePipeline
      .withColorAttachment({
        clearValue: [0, 0, 0, 1],
        loadOp: 'clear',
        storeOp: 'store',
        view: sceneRenderView
      })
      .draw(3)

    postPipeline
      .with(postBindGroup)
      .withColorAttachment({
        clearValue: [0, 0, 0, 1],
        loadOp: 'clear',
        storeOp: 'store',
        view: context
      })
      .draw(3)

    if (!document.hidden && now - lastCodeTick >= 83) {
      lastCodeTick = now
      $output.set({
        template:
          config.codeMode === 'wgsl'
            ? wgslDisplaySource
            : TYPEGPU_DISPLAY_SOURCE,
        vals: {
          mx: sgn(mouseWorldX),
          my: sgn(mouseWorldY),
          mz: sgn(0),
          t: elapsed.toFixed(2).padStart(6, ' ')
        }
      })
    }

    rafId = requestAnimationFrame(render)
  }

  rafId = requestAnimationFrame(render)

  return {
    clickAt(clientX: number, clientY: number) {
      const rect = canvas.getBoundingClientRect()
      const nx = ((clientX - rect.left) / rect.width) * 2 - 1
      const ny = -(((clientY - rect.top) / rect.height) * 2 - 1)
      const halfW = widthCss / 1200
      const halfH = heightCss / 1200

      const o = worldToGrid(nx * halfW, ny * halfH, 5)
      const dir = worldToGrid(0, 0, -1)

      if (Math.abs(dir[1]) < 0.0001) return

      const hitT = -o[1] / dir[1]
      const cx = Math.round((o[0] + hitT * dir[0]) / currentSpacing)
      const cz = Math.round((o[2] + hitT * dir[2]) / currentSpacing)
      const elapsed = (performance.now() - startTime) / 1000

      const alreadyHidden = poofVecs.some(
        p =>
          p.w > 0.5 &&
          p.x === cx &&
          p.y === cz &&
          elapsed - p.z < HIDE_SEC
      )

      if (alreadyHidden) return

      poofVecs[poofCursor] = d.vec4f(cx, cz, elapsed, 1)
      poofCursor = (poofCursor + 1) % MAX_POOFS
    },
    destroy() {
      destroyed = true
      cancelAnimationFrame(rafId)
      window.removeEventListener('resize', resize)
      sceneTex.destroy()
      tex0.destroy()
      tex1.destroy()
      root.destroy()
    },
    setPointer(clientX: number, clientY: number) {
      const rect = canvas.getBoundingClientRect()

      pointerNdcX = ((clientX - rect.left) / rect.width) * 2 - 1
      pointerNdcY = -(((clientY - rect.top) / rect.height) * 2 - 1)
    },
    updateConfig(next: SceneConfig) {
      const gridChanged = next.gridSize !== config.gridSize

      config = { ...next }

      if (gridChanged) {
        computeGridMetrics()
      }
    }
  }
}
