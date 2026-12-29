import { initWithGLFallback, isGLRoot } from '@typegpu/gl'
import { sdRoundedBox3d, sdSphere } from '@typegpu/sdf'
import tgpu, { type TgpuRoot } from 'typegpu'
import * as d from 'typegpu/data'
import * as std from 'typegpu/std'

import { playCubePlop } from '../audio'
import { $output, $shaderParams, $xray } from '../store'

const PI = Math.PI
const MAX_POOFS = 12
const HIDE_SEC = 1.6
const REAPPEAR_SEC = 0.55
const POOF_LIFE_SEC = 1.15

// Exact isometric tilt from original Scene: Euler(PI/5, -PI/4, 0) in XYZ order.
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
  bloomRadius: number
  bloomStrength: number
  bloomThreshold: number
  color: string
  enableBloom: boolean
  enableGrain: boolean
  enableSound: boolean
  fog: string
  gridSize: number
  intensity: number
  size: number
  speed: number
}

// All uniforms use flat vec2f/vec4f/mat4x4f (no structs) so both WebGPU AND @typegpu/gl WebGL2 bind 100% of uniforms.

// Convert sRGB hex directly to Three.js linear RGB.
const hexToLinearVec3 = (hex: string): d.v3f => {
  const clean = hex.replace('#', '')

  const full =
    clean.length === 3
      ? clean
          .split('')
          .map(c => c + c)
          .join('')
      : clean

  const n = Number.parseInt(full, 16) || 0

  const toLin = (c: number) =>
    c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)

  return d.vec3f(
    toLin(((n >> 16) & 255) / 255),
    toLin(((n >> 8) & 255) / 255),
    toLin((n & 255) / 255)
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

// Zero-polygon SDF bunny cubes — drag numbers to scrub live, click SDF to X-ray
const mouseWorld = d.vec3f({mx}, {my}, {mz})
const time = {t}
const bevel = {bevel}
const hoverRadius = {hoverRadius}
const fogDensity = {fogDensity}

const intersectRoundedCube = tgpu.fn([d.vec3f, d.vec3f, d.f32, d.f32], d.f32)(
  (roLocal, rdLocal, half, rad) => {
    'use gpu'
    const slab = intersectBox(roLocal, rdLocal, half)
    if (slab.y <= std.max(slab.x, 0.0)) return -1.0
    const outer = d.vec3f(half, half, half)
    let t = std.max(slab.x, 0.0)
    for (let i = 0; i < 24; i++) {
      const dist = {sdfFn}(std.add(roLocal, std.mul(rdLocal, t)), outer, rad)
      if (dist < half * 0.0015) return t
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

// Pure `'use gpu'` fullscreen triangle vertex shader so both WebGPU AND @typegpu/gl WebGL2 transpile `uv` cleanly.
const fullScreenVertex = tgpu.vertexFn({
  in: { vertexIndex: d.builtin.vertexIndex },
  out: { pos: d.builtin.position, uv: d.vec2f }
})(({ vertexIndex }) => {
  'use gpu'
  const pos = [d.vec2f(-1.0, -1.0), d.vec2f(3.0, -1.0), d.vec2f(-1.0, 3.0)]
  const uv = [d.vec2f(0.0, 1.0), d.vec2f(2.0, 1.0), d.vec2f(0.0, -1.0)]

  return {
    pos: d.vec4f(pos[vertexIndex], 0.0, 1.0),
    uv: uv[vertexIndex]
  }
})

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

  return d.vec2f(c * p.x + s * p.y, c * p.y - s * p.x)
})

const cellSeedFn = tgpu.fn([d.vec2f], d.f32)(cell => {
  'use gpu'
  const id = std.abs(cell.x * 17.0 + cell.y * 31.0 + cell.x * cell.y * 0.37)

  return std.fract(id * 0.618033988749895)
})

// Stepped 90-degree rotation matching Particle.tsx (with non-zero initial phase so bunnies show immediately).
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

  // Start at 0 (clean cushions at load) so bunnies & heart faces roll in on the first turn, matching Particle.tsx.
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
      const yz = rotate2d(d.vec2f(p.y, p.z), angle)

      return d.vec3f(p.x, yz.x, yz.y)
    }

    const xy = rotate2d(d.vec2f(p.x, p.y), angle)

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

// Exact Three.js ACESFilmicToneMapping (ACESInputMat -> RRTAndODTFit -> ACESOutputMat).
const acesFilmic = tgpu.fn([d.vec3f], d.vec3f)(color => {
  'use gpu'
  const c = std.mul(color, 1.18)

  // ACESInputMat (sRGB -> ACEScg/AP1)
  const v = d.vec3f(
    0.59719 * c.x + 0.35458 * c.y + 0.04823 * c.z,
    0.076 * c.x + 0.90834 * c.y + 0.01566 * c.z,
    0.0284 * c.x + 0.13383 * c.y + 0.83777 * c.z
  )

  // RRTAndODTFit
  const a = std.sub(
    std.mul(v, std.add(v, d.vec3f(0.0245786, 0.0245786, 0.0245786))),
    d.vec3f(0.000090537, 0.000090537, 0.000090537)
  )

  const b = std.add(
    std.mul(
      v,
      std.add(
        std.mul(v, 0.983729),
        d.vec3f(0.432951, 0.432951, 0.432951)
      )
    ),
    d.vec3f(0.238081, 0.238081, 0.238081)
  )

  const rrt = std.div(a, b)

  // ACESOutputMat (AP1 -> linear sRGB)
  const out = d.vec3f(
    1.60475 * rrt.x - 0.53108 * rrt.y - 0.07367 * rrt.z,
    -0.10208 * rrt.x + 1.10813 * rrt.y - 0.00605 * rrt.z,
    -0.00327 * rrt.x - 0.07276 * rrt.y + 1.07602 * rrt.z
  )

  return std.clamp(out, d.vec3f(0.0, 0.0, 0.0), d.vec3f(1.0, 1.0, 1.0))
})

const linearToSrgb = tgpu.fn([d.vec3f], d.vec3f)(c => {
  'use gpu'

  return std.pow(
    std.max(c, d.vec3f(0.0, 0.0, 0.0)),
    d.vec3f(0.45454545, 0.45454545, 0.45454545)
  )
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
  clickAt: (
    clientX: number,
    clientY: number,
    allowNeighbor?: boolean
  ) => boolean
  destroy: () => void
  setPointer: (clientX: number, clientY: number) => void
  updateConfig: (next: SceneConfig) => void
}

export async function mountTypeGpuScene(
  canvas: HTMLCanvasElement,
  initialConfig: SceneConfig
): Promise<TypeGpuSceneHandle> {
  const root = await initWithGLFallback()
  const useWebGL = isGLRoot(root)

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
  let dpr = Math.min(window.devicePixelRatio || 1, widthCss < 768 ? 1.25 : 1.5)

  const initPw = Math.max(1, Math.round(widthCss * dpr))
  const initPh = Math.max(1, Math.round(heightCss * dpr))
  const initBw = Math.max(1, Math.ceil(initPw / 4))
  const initBh = Math.max(1, Math.ceil(initPh / 4))

  const initCol = hexToLinearVec3(config.color)
  const initFog = hexToLinearVec3(config.fog)

  const emptyPoofMat = d.mat4x4f(
    d.vec4f(0, 0, -100, 0),
    d.vec4f(0, 0, -100, 0),
    d.vec4f(0, 0, -100, 0),
    d.vec4f(0, 0, -100, 0)
  )

  // Flat vector/matrix uniforms (100% compatible with both WebGPU and @typegpu/gl WebGL2!)
  const uScene0 = root.createUniform(
    d.vec4f,
    d.vec4f(0, 0.28, config.bevel, config.gridSize % 2 === 0 ? 0.5 : 0)
  )

  const uScene1 = root.createUniform(
    d.vec4f,
    d.vec4f(widthCss / 1200, heightCss / 1200, 0, 0)
  )

  const uColor = root.createUniform(
    d.vec4f,
    d.vec4f(initCol.x, initCol.y, initCol.z, 0)
  )

  const uFog = root.createUniform(
    d.vec4f,
    d.vec4f(initFog.x, initFog.y, initFog.z, config.gridSize)
  )

  const uMouse = root.createUniform(d.vec4f, d.vec4f(0, 0, 0, 0))
  const uPoofsA = root.createUniform(d.mat4x4f, emptyPoofMat)
  const uPoofsB = root.createUniform(d.mat4x4f, emptyPoofMat)
  const uPoofsC = root.createUniform(d.mat4x4f, emptyPoofMat)

  const uPost0 = root.createUniform(
    d.vec4f,
    d.vec4f(
      config.enableBloom ? 1 : 0,
      config.bloomRadius,
      config.bloomStrength,
      config.bloomThreshold
    )
  )

  const uPost1 = root.createUniform(
    d.vec4f,
    d.vec4f(config.enableGrain ? 1 : 0, config.intensity, config.size, 0)
  )

  const uTexel = root.createUniform(d.vec2f, d.vec2f(1 / initBw, 1 / initBh))
  // uFx0: (hoverRadius, fogDensity, xrayAmount, morphAge)
  const uFx0 = root.createUniform(d.vec4f, d.vec4f(0.745, 0.092, 0.0, 99.0))
  // uFx1: (keyLightDir.xyz, hasPointer) — subtly tilted by mobile gyro when available
  const uFx1 = root.createUniform(d.vec4f, d.vec4f(-0.25, 0.85, 0.46, 0.0))

  const getPoofSlot = tgpu.fn([d.i32], d.vec4f)(idx => {
    'use gpu'

    if (idx === 0) return uPoofsA.$.columns[0]

    if (idx === 1) return uPoofsA.$.columns[1]

    if (idx === 2) return uPoofsA.$.columns[2]

    if (idx === 3) return uPoofsA.$.columns[3]

    if (idx === 4) return uPoofsB.$.columns[0]

    if (idx === 5) return uPoofsB.$.columns[1]

    if (idx === 6) return uPoofsB.$.columns[2]

    if (idx === 7) return uPoofsB.$.columns[3]

    if (idx === 8) return uPoofsC.$.columns[0]

    if (idx === 9) return uPoofsC.$.columns[1]

    if (idx === 10) return uPoofsC.$.columns[2]

    return uPoofsC.$.columns[3]
  })

  const singleTexLayout = tgpu.bindGroupLayout({
    srcTex: { texture: d.texture2d(d.f32) }
  })

  const compositeLayout = tgpu.bindGroupLayout({
    bloomTex: { texture: d.texture2d(d.f32) },
    sceneTex: { texture: d.texture2d(d.f32) }
  })

  // Offscreen render targets + bind groups are WebGPU-only (@typegpu/gl does not support createBindGroup).
  const makeOffscreen = (pw: number, ph: number) => {
    const bw = Math.max(1, Math.ceil(pw / 4))
    const bh = Math.max(1, Math.ceil(ph / 4))

    const sceneTex = root
      .createTexture({
        format: 'rgba8unorm',
        size: [pw, ph] as const
      })
      .$usage('sampled', 'render')

    const bloomA = root
      .createTexture({
        format: 'rgba8unorm',
        size: [bw, bh] as const
      })
      .$usage('sampled', 'render')

    const bloomB = root
      .createTexture({
        format: 'rgba8unorm',
        size: [bw, bh] as const
      })
      .$usage('sampled', 'render')

    const sceneSample = sceneTex.createView()
    const bloomASample = bloomA.createView()
    const bloomBSample = bloomB.createView()

    return {
      bloomA,
      bloomARender: bloomA.createView('render'),
      bloomB,
      bloomBRender: bloomB.createView('render'),
      bloomHGroup: root.createBindGroup(singleTexLayout, {
        srcTex: sceneSample
      }),
      bloomVGroup: root.createBindGroup(singleTexLayout, {
        srcTex: bloomASample
      }),
      compGroup: root.createBindGroup(compositeLayout, {
        bloomTex: bloomBSample,
        sceneTex: sceneSample
      }),
      sceneRender: sceneTex.createView('render'),
      sceneTex
    }
  }

  let offscreen: ReturnType<typeof makeOffscreen> | null = useWebGL
    ? null
    : makeOffscreen(initPw, initPh)

  // Fused per-cell animation: cursor press + shockwave dy, pop/bounce scale, and pearl-morph/melt bevel in ONE loop.
  // Returns vec3f(offsetY, scale, bevel).
  const cellAnimFn = tgpu.fn(
    [d.vec2f, d.f32, d.f32, d.f32, d.f32, d.f32],
    d.vec3f
  )((cell, time, seed, sp, off, baseBevel) => {
    'use gpu'
    let dy = d.f32(0.0)
    let sc = cellPulseFn(time, seed)
    let bev = d.f32(baseBevel)

    // Subtle downward depression under the cursor (memory-foam keycap bed)
    if (uFx1.$.w > 0.5) {
      const wCenter = toWorldFn(
        d.vec3f((cell.x + off) * sp, 0.0, (cell.y + off) * sp)
      )

      const dMouse = std.length(
        std.sub(wCenter.xy, d.vec2f(uMouse.$.x, uMouse.$.y))
      )

      const press = 1.0 - std.smoothstep(0.06, 0.52, dMouse)

      dy = dy - press * sp * 0.075
    }

    // Highlight-cube radial pearl-morph wave
    const morphAge = uFx0.$.w

    if (morphAge >= 0.0 && morphAge < 2.8) {
      const hd = std.length(
        d.vec2f(cell.x - uScene1.$.z, cell.y - uScene1.$.w)
      )

      const waveDiff = hd - morphAge * 7.2
      const fade = 1.0 - std.smoothstep(1.8, 2.8, morphAge)
      const pulse = std.exp(-waveDiff * waveDiff * 0.35) * fade

      bev = std.mix(bev, 0.96, pulse)
    }

    // Single fused poof loop with fast Manhattan early-out (cuts GPU work ~4x during heavy drag-popping!)
    if (uColor.$.w > 0.5) {
      for (let i = 0; i < MAX_POOFS; i++) {
        const pf = getPoofSlot(i)

        if (pf.w > 0.5) {
          const dx = std.abs(cell.x - pf.x)
          const dz = std.abs(cell.y - pf.y)
          const man = dx + dz

          if (man < 5.5) {
            const age = time - pf.z

            if (man < 0.1) {
              if (age >= 0.0 && age < HIDE_SEC) {
                // Snappy 0.18s bubble-wrap squash-pop vanish (tiny 1.07x pop swell then crisp vanish)
                const k = std.clamp(age / 0.18, 0.0, 1.0)
                const swell = 1.0 + std.sin(std.clamp(age / 0.055, 0.0, 1.0) * 3.1415926) * 0.07

                sc = sc * std.mix(swell, 0.001, k * k)

                if (age < 0.22) {
                  bev = std.mix(bev, 0.97, std.smoothstep(0.0, 0.14, age))
                }
              } else if (age >= HIDE_SEC && age < HIDE_SEC + REAPPEAR_SEC) {
                const k = std.clamp((age - HIDE_SEC) / REAPPEAR_SEC, 0.0, 1.0)
                const c1 = 2.4
                const c3 = c1 + 1.0
                const u = k - 1.0
                const bounce = 1.0 + c3 * u * u * u + c1 * u * u

                sc = sc * std.max(0.001, bounce)
              }
            } else if (age > 0.0 && age < 1.65) {
              const distCells = std.sqrt(dx * dx + dz * dz)

              if (distCells < 5.2) {
                const env = std.exp(-age * 2.4) * std.exp(-distCells * 0.5)
                const wave = std.sin(distCells * 2.5 - age * 11.5)

                dy = dy + wave * env * sp * 0.065
              }
            }
          }
        }
      }
    }

    return d.vec3f(dy, sc, bev)
  })

  // Match ExtrudeGeometry(createShape(1,1,0.175), bevelSize:0.15) * spacing * 0.9:
  // Outer half-extent = 0.56 * spacing -> lush wall-to-wall quilted cushion bed!
  const intersectCell = tgpu.fn(
    [d.vec3f, d.vec3f, d.vec2f, d.f32],
    d.f32
  )((ro, rd, cell, bestT) => {
    'use gpu'
    const time = uScene0.$.x
    const sp = uScene0.$.y
    const baseBevel = uScene0.$.z
    const off = uScene0.$.w

    // 3-ALU bounding-sphere pre-reject BEFORE running cellAnimFn (skips ~75% of cells!)
    const cx = (cell.x + off) * sp
    const cz = (cell.y + off) * sp
    const toC0 = std.sub(d.vec3f(cx, 0.0, cz), ro)
    const proj0 = std.dot(toC0, rd)
    const maxR = sp * 1.2
    const perpSq0 = std.dot(toC0, toC0) - proj0 * proj0

    if (perpSq0 > maxR * maxR || proj0 - maxR > bestT) {
      return 1000000.0
    }

    const seed = cellSeedFn(cell)
    const anim = cellAnimFn(cell, time, seed, sp, off, baseBevel)
    const half = sp * 0.572 * anim.y

    if (half < 0.001) {
      return 1000000.0
    }

    const center = d.vec3f(cx, anim.x, cz)
    const angle = cellAngleFn(time, seed)
    const roL = rotateLocalCell(std.sub(ro, center), angle, seed)
    const rdL = rotateLocalCell(rd, angle, seed)
    const slab = intersectBox(roL, rdL, half)

    if (slab.y <= std.max(slab.x, 0.0) || slab.x > bestT) {
      return 1000000.0
    }

    const rad = half * anim.z
    const outer = d.vec3f(half, half, half)
    const tEnd = std.min(slab.y, bestT)
    const eps = half * 0.0015
    let t = std.max(slab.x, 0.0)

    for (let i = 0; i < 24; i++) {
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

  // Plump 3D blown-glass heart SDF (exact IQ 2D heart + rounded pillow extrusion, world-oriented).
  const sdGlassHeart = tgpu.fn([d.vec3f, d.f32], d.f32)((qW, r) => {
    'use gpu'
    const s = std.max(0.0001, r * 1.38)
    const p = std.div(qW, s)
    const x = std.abs(p.x)
    const y = p.y + 0.52
    let d2 = d.f32(0.0)

    if (y + x > 1.0) {
      const dx = x - 0.25
      const dy = y - 0.75

      d2 = std.sqrt(dx * dx + dy * dy) - 0.35355339
    } else {
      const ay = y - 1.0
      const m = 0.5 * std.max(x + y, 0.0)
      const bx = x - m
      const by = y - m
      const dSq = std.min(x * x + ay * ay, bx * bx + by * by)

      d2 = std.sqrt(dSq) * std.select(1.0, -1.0, x - y < 0.0)
    }

    // Smooth C1 pillow-dome extrusion so the front face curves like real blown glass (zero flat slab!)
    const inDepth = std.max(-d2, 0.0)
    const dome = (inDepth * 0.68) / (1.0 + inDepth * 1.35)
    const wx = d2 + 0.14
    const wy = std.abs(p.z) - (0.03 + dome)
    const outD = std.length(d.vec2f(std.max(wx, 0.0), std.max(wy, 0.0)))
    const inD = std.min(std.max(wx, wy), 0.0)

    return (outD + inD - 0.14) * s * 0.86
  })

  // Plump 3D blown-glass 5-point star SDF (exact IQ sdStar5 + rounded pillow extrusion, world-oriented).
  const sdGlassStar5 = tgpu.fn([d.vec3f, d.f32], d.f32)((qW, r) => {
    'use gpu'
    const s = std.max(0.0001, r * 1.32)
    const p = std.div(qW, s)
    const k1x = d.f32(0.80901699)
    const k1y = d.f32(-0.58778525)
    const k2x = d.f32(-0.80901699)
    const k2y = d.f32(-0.58778525)
    let px = std.abs(p.x)
    let py = d.f32(p.y)
    const d1 = 2.0 * std.max(k1x * px + k1y * py, 0.0)

    px = px - d1 * k1x
    py = py - d1 * k1y

    const d2f = 2.0 * std.max(k2x * px + k2y * py, 0.0)

    px = px - d2f * k2x
    py = py - d2f * k2y
    px = std.abs(px)
    py = py - 0.96

    const bax = d.f32(0.58778525 * 0.48)
    const bay = d.f32(0.80901699 * 0.48 - 1.0)
    const h = std.clamp((px * bax + py * bay) / (bax * bax + bay * bay), 0.0, 0.96)
    const dx = px - bax * h
    const dy = py - bay * h

    const d2 =
      std.sqrt(dx * dx + dy * dy) *
      std.select(1.0, -1.0, py * bax - px * bay < 0.0)

    // Smooth pillow-dome extrusion so every star arm bulges like plump blown glass
    const inDepth = std.max(-d2, 0.0)
    const dome = (inDepth * 0.68) / (1.0 + inDepth * 1.35)
    const wx = d2 + 0.13
    const wy = std.abs(p.z) - (0.025 + dome)
    const outD = std.length(d.vec2f(std.max(wx, 0.0), std.max(wy, 0.0)))
    const inD = std.min(std.max(wx, wy), 0.0)

    return (outD + inD - 0.13) * s * 0.86
  })

  // Plump 3D blown-glass 4-point Y2K sparkle star SDF (exact octant fold + rounded pillow extrusion).
  const sdGlassSparkle4 = tgpu.fn([d.vec3f, d.f32], d.f32)((qW, r) => {
    'use gpu'
    const s = std.max(0.0001, r * 1.36)
    const p = std.div(qW, s)
    const ax = std.abs(p.x)
    const ay = std.abs(p.y)
    const ux = std.max(ax, ay)
    const uy = std.min(ax, ay)
    const pax = ux - 1.0
    const pay = uy
    const bax = d.f32(-0.72)
    const bay = d.f32(0.28)
    const h = std.clamp((pax * bax + pay * bay) / (bax * bax + bay * bay), 0.0, 1.0)
    const dx = pax - bax * h
    const dy = pay - bay * h

    const d2 =
      std.sqrt(dx * dx + dy * dy) *
      std.select(1.0, -1.0, pax * bay - pay * bax < 0.0)

    // Smooth pillow-dome extrusion so the 4-point glass sparkle catches curved specular light
    const inDepth = std.max(-d2, 0.0)
    const dome = (inDepth * 0.72) / (1.0 + inDepth * 1.35)
    const wx = d2 + 0.1
    const wy = std.abs(p.z) - (0.025 + dome)
    const outD = std.length(d.vec2f(std.max(wx, 0.0), std.max(wy, 0.0)))
    const inD = std.min(std.max(wx, wy), 0.0)

    return (outD + inD - 0.1) * s * 0.86
  })

  // Randomized glass charm burst SDF: mixes blown-glass bubbles, puffy hearts, 5-point stars & 4-point sparkles!
  const puffCloudSdf = tgpu.fn(
    [d.vec3f, d.vec3f, d.f32, d.f32, d.f32],
    d.f32
  )((p, origin, age, sp, seed) => {
    'use gpu'
    const u = std.clamp(age / POOF_LIFE_SEC, 0.0, 1.0)
    const easeOut = 1.0 - (1.0 - u) * (1.0 - u) * (1.0 - u)
    const pop = std.smoothstep(0.0, 0.08, age)
    const centerLife = pop * (1.0 - std.smoothstep(0.08, 0.34, age))
    const outerLife = pop * (1.0 - std.smoothstep(0.54, POOF_LIFE_SEC, age))
    const k = sp * std.mix(0.06, 0.003, std.smoothstep(0.0, 0.3, age))

    // Brief melting core bubble that splits cleanly into tiny dainty glass charms
    const cPos = std.add(
      origin,
      d.vec3f(0.0, (0.28 + 0.16 * easeOut) * sp, 0.0)
    )

    let best = sdSphere(std.sub(p, cPos), sp * 0.075 * centerLife)

    for (let i = 0; i < 6; i++) {
      const fi = d.f32(i)
      const h0 = hash21(d.vec2f(fi * 1.73 + 0.5, seed * 9.17))
      const h1 = h0
      const h2 = std.fract(h0 * 17.31 + 0.37)
      const h3 = std.fract(h0 * 43.19 + 0.71)
      const shapeRoll = std.fract(h0 * 97.13 + 0.19)
      const a = fi * 1.0472 + seed * 6.28318 + (h1 - 0.5) * 0.34
      const radial = (0.07 + (0.16 + h1 * 0.17) * easeOut) * sp
      const lift = (0.28 + (0.2 + h2 * 0.3) * easeOut) * sp

      const lobePos = std.add(
        origin,
        d.vec3f(std.cos(a) * radial, lift, std.sin(a) * radial)
      )

      const baseR = 0.044 + h3 * 0.032
      const r = sp * baseR * outerLife
      const relGrid = std.sub(p, lobePos)
      const boundDist = std.length(relGrid) - r * 1.42

      // Fast per-charm bounding cull so non-sphere shapes only run near their own silhouette
      if (boundDist < best + k + sp * 0.02) {
        let dLobe = sdSphere(relGrid, r)

        // ~44% glossy bubbles so bursts stay bubbly, mixed with dainty hearts, 5-pt stars & 4-pt sparkles
        if (shapeRoll >= 0.44) {
          const qW = toWorldFn(relGrid)

          // Gentle playful 3D wobble (yaw + Z tilt) so pillow thickness & glass highlights catch the light
          const yaw = (h3 - 0.5) * 0.7 + std.sin(age * 2.5 + fi * 1.9) * 0.28
          const cy = std.cos(yaw)
          const sy = std.sin(yaw)
          const qx1 = qW.x * cy + qW.z * sy
          const qz1 = -qW.x * sy + qW.z * cy

          const tilt = (h1 - 0.5) * 0.55 + (h2 - 0.5) * age * 1.35
          const ct = std.cos(tilt)
          const st = std.sin(tilt)
          const qRot = d.vec3f(qx1 * ct - qW.y * st, qx1 * st + qW.y * ct, qz1)

          if (shapeRoll < 0.66) {
            dLobe = sdGlassHeart(qRot, r)
          } else if (shapeRoll < 0.84) {
            dLobe = sdGlassStar5(qRot, r)
          } else {
            dLobe = sdGlassSparkle4(qRot, r)
          }
        }

        const h = std.clamp(0.5 + (0.5 * (best - dLobe)) / k, 0.0, 1.0)

        best = std.mix(best, dLobe, h) - k * h * (1.0 - h)
      }
    }

    return best
  })

  // Glassen cube-merged charms (bubbles, hearts, 5-point stars, 4-point sparkles) + crystal droplets.
  // Completely skipped (0 ALU) when uColor.w < 0.5, and tightly sphere-culled for 97% of screen pixels.
  const evalPoofVolume = tgpu.fn([d.vec3f, d.vec3f, d.f32], d.vec4f)(
    (ro, rd, maxT) => {
      'use gpu'
      let accum = d.vec3f(0.0, 0.0, 0.0)
      let transm = d.f32(1.0)

      if (uColor.$.w < 0.5) {
        return d.vec4f(accum, transm)
      }

      const time = uScene0.$.x
      const sp = uScene0.$.y
      const off = uScene0.$.w
      const xray = uFx0.$.z
      const vDir = d.vec3f(0.0, 0.0, 1.0)
      const keyDir = std.normalize(d.vec3f(-0.22, 0.86, 0.46))
      const hDir = std.normalize(std.add(keyDir, vDir))
      const bounceDir = std.normalize(d.vec3f(0.45, -0.45, 0.77))
      const hBounce = std.normalize(std.add(bounceDir, vDir))

      for (let slot = 0; slot < MAX_POOFS; slot++) {
        if (transm < 0.05) {
          break
        }

        const pf = getPoofSlot(slot)

        if (pf.w > 0.5) {
          const age = time - pf.z

          if (age >= 0.0 && age < POOF_LIFE_SEC) {
            const originCell = d.vec3f(
              (pf.x + off) * sp,
              0.0,
              (pf.y + off) * sp
            )

            const isPoofHighlight =
              std.abs(pf.x - uScene1.$.z) + std.abs(pf.y - uScene1.$.w) < 0.1

            const cubeTint = std.select(
              d.vec3f(uColor.$.x, uColor.$.y, uColor.$.z),
              d.vec3f(0.95, 0.82, 0.94),
              isPoofHighlight
            )

            const u = std.clamp(age / POOF_LIFE_SEC, 0.0, 1.0)
            const easeOut = 1.0 - (1.0 - u) * (1.0 - u) * (1.0 - u)
            const inflate = std.smoothstep(0.05, 0.48, age)

            const boundCenter = std.add(
              originCell,
              d.vec3f(0.0, sp * (0.38 + easeOut * 0.24), 0.0)
            )

            const toB = std.sub(boundCenter, ro)
            const projB = std.dot(toB, rd)
            const perpSq = std.dot(toB, toB) - projB * projB
            const boundR = sp * 0.65

            if (perpSq < boundR * boundR) {
              const halfChord = std.sqrt(
                std.max(0.0, boundR * boundR - perpSq)
              )

              const tStart = std.max(0.0, projB - halfChord)
              const tEnd = std.min(maxT, projB + halfChord)

              if (tEnd > tStart) {
                let t = d.f32(tStart)
                let hit = d.f32(0.0)
                let minDist = d.f32(1000.0)
                const eps = sp * 0.0025

                for (let s = 0; s < 14; s++) {
                  const pos = std.add(ro, std.mul(rd, t))
                  const dCloud = puffCloudSdf(pos, originCell, age, sp, pf.z)

                  minDist = std.min(minDist, dCloud)

                  if (dCloud < eps) {
                    hit = d.f32(1.0)

                    break
                  }

                  t = t + dCloud

                  if (t > tEnd) {
                    break
                  }
                }

                const puffFade =
                  std.smoothstep(0.0, 0.06, age) *
                  (1.0 - std.smoothstep(0.76, POOF_LIFE_SEC, age))

                if (hit > 0.5) {
                  const hitP = std.add(ro, std.mul(rd, t))
                  const e = sp * 0.006

                  // 4-tap tetrahedron 3D SDF normal -> world space matching cube studio lighting
                  const k0 = d.vec3f(1.0, -1.0, -1.0)
                  const k1 = d.vec3f(-1.0, -1.0, 1.0)
                  const k2 = d.vec3f(-1.0, 1.0, -1.0)
                  const k3 = d.vec3f(1.0, 1.0, 1.0)

                  const nGrid = std.normalize(
                    std.add(
                      std.add(
                        std.mul(
                          k0,
                          puffCloudSdf(
                            std.add(hitP, std.mul(k0, e)),
                            originCell,
                            age,
                            sp,
                            pf.z
                          )
                        ),
                        std.mul(
                          k1,
                          puffCloudSdf(
                            std.add(hitP, std.mul(k1, e)),
                            originCell,
                            age,
                            sp,
                            pf.z
                          )
                        )
                      ),
                      std.add(
                        std.mul(
                          k2,
                          puffCloudSdf(
                            std.add(hitP, std.mul(k2, e)),
                            originCell,
                            age,
                            sp,
                            pf.z
                          )
                        ),
                        std.mul(
                          k3,
                          puffCloudSdf(
                            std.add(hitP, std.mul(k3, e)),
                            originCell,
                            age,
                            sp,
                            pf.z
                          )
                        )
                      )
                    )
                  )

                  const nW = std.normalize(toWorldFn(nGrid))
                  const ndotv = std.max(0.0, std.dot(nW, vDir))

                  const topDome = std.clamp(
                    std.dot(nW, keyDir) * 0.5 + 0.5,
                    0.0,
                    1.0
                  )

                  const fresnel = std.pow(1.0 - ndotv, 2.35)
                  const rimEdge = std.pow(1.0 - ndotv, 1.25)

                  // Bubbly pearlescent white blown-glass optics + whisper of cube color in the caustic/rim
                  const rDir = std.sub(std.mul(nW, 2.0 * ndotv), vDir)

                  const skyBand =
                    std.smoothstep(0.45, 0.88, rDir.y) * (0.38 + 0.62 * fresnel)

                  const caustic =
                    std.pow(std.max(0.0, -std.dot(nW, keyDir)), 2.2) *
                    (0.3 + 0.7 * rimEdge)

                  const specPin = std.pow(
                    std.max(0.0, std.dot(nW, hDir)),
                    96.0
                  )

                  const specGlow = std.pow(
                    std.max(0.0, std.dot(nW, hDir)),
                    14.0
                  )

                  const specBounce = std.pow(
                    std.max(0.0, std.dot(nW, hBounce)),
                    24.0
                  )

                  // Luminous pearly-white glass body kissed with the cube's blush tint
                  const pearlGlass = std.mix(
                    d.vec3f(1.32, 1.24, 1.3),
                    cubeTint,
                    std.select(0.24, 0.08, isPoofHighlight)
                  )

                  const glassBody = std.mul(
                    pearlGlass,
                    0.42 + 0.48 * topDome + 0.22 * rimEdge
                  )

                  // Soft cube-colored internal caustic glow along the lower-right inner edge
                  const causticCol = std.mul(
                    std.mix(cubeTint, d.vec3f(1.32, 0.78, 1.12), 0.52),
                    caustic * 0.72
                  )

                  // Airy white-to-blush-lilac soap-bubble Fresnel rim
                  const prismPhase =
                    (1.0 - ndotv) * 2.8 + nW.x * 0.85 - nW.y * 0.45 + age * 1.2

                  const prismT = 0.5 + 0.5 * std.sin(prismPhase)

                  const prismRim = std.mix(
                    d.vec3f(1.44, 1.26, 1.38),
                    d.vec3f(1.18, 1.12, 1.46),
                    prismT
                  )

                  let glassCol = std.add(
                    std.add(glassBody, causticCol),
                    std.mul(prismRim, fresnel * 1.05 + rimEdge * 0.22)
                  )

                  // Crisp bright white studio reflection + wet bubble specular dot
                  glassCol = std.add(
                    glassCol,
                    std.mul(
                      d.vec3f(1.5, 1.46, 1.5),
                      skyBand * 0.52 + specPin * 1.45 + specGlow * 0.24
                    )
                  )

                  glassCol = std.add(
                    glassCol,
                    std.mul(
                      std.mix(cubeTint, d.vec3f(1.36, 1.12, 1.28), 0.65),
                      specBounce * 0.36
                    )
                  )

                  // Smoked obsidian crystal glass in X-ray mode!
                  if (xray > 0.005) {
                    const xrayGlass = std.add(
                      d.vec3f(0.025, 0.004, 0.02),
                      std.add(
                        std.mul(
                          std.select(
                            d.vec3f(1.36, 0.48, 0.96),
                            d.vec3f(1.46, 1.38, 1.5),
                            isPoofHighlight
                          ),
                          fresnel * 1.15 + skyBand * 0.35
                        ),
                        std.mul(d.vec3f(1.48, 1.42, 1.48), specPin * 1.35)
                      )
                    )

                    glassCol = std.mix(glassCol, xrayGlass, xray)
                  }

                  // Bubbly glass translucency: airy see-through pearl center (0.2) -> bright luminous white rim (0.94)!
                  const centerAlpha = std.mix(0.42, 0.2, inflate)

                  const shellAlpha = std.mix(
                    centerAlpha,
                    0.94,
                    std.clamp(fresnel * 1.15 + rimEdge * 0.16, 0.0, 1.0)
                  )

                  const alpha =
                    puffFade *
                    std.clamp(
                      shellAlpha + specPin * 0.72 + skyBand * 0.38,
                      0.0,
                      0.97
                    )

                  accum = std.add(accum, std.mul(glassCol, transm * alpha))
                  transm = transm * (1.0 - alpha)
                } else if (minDist < sp * 0.01) {
                  // Crisp pearly-white glass silhouette AA
                  const aa =
                    (1.0 - std.smoothstep(0.0, sp * 0.01, minDist)) *
                    puffFade *
                    0.32

                  accum = std.add(
                    accum,
                    std.mul(d.vec3f(1.42, 1.3, 1.38), transm * aa)
                  )
                  transm = transm * (1.0 - aa)
                }

                // 5 tiny dainty white-pearl micro-bubbles arcing out around the charms
                for (let i = 0; i < 5; i++) {
                  const fi = d.f32(i)
                  const h0 = hash21(d.vec2f(fi * 1.31 + 0.7, pf.z * 7.13))
                  const h1 = h0
                  const h2 = std.fract(h0 * 23.7 + 0.41)
                  const h3 = std.fract(h0 * 61.3 + 0.17)
                  const tSpark = age - h1 * 0.06

                  if (tSpark > 0.0 && tSpark < 0.92) {
                    const su = std.clamp(tSpark / 0.88, 0.0, 1.0)
                    const sEase = 1.0 - (1.0 - su) * (1.0 - su)
                    const sa = fi * 1.2566 + pf.z * 4.3 + h1 * 0.8
                    const sRadDist = (0.18 + h3 * 0.28) * sp * sEase

                    const sLift =
                      (0.32 + h2 * 0.22 + sEase * 0.36 - su * su * 0.1) * sp

                    const spPos = std.add(
                      originCell,
                      d.vec3f(
                        std.cos(sa) * sRadDist,
                        sLift,
                        std.sin(sa) * sRadDist
                      )
                    )

                    const sFade =
                      std.smoothstep(0.0, 0.08, tSpark) *
                      (1.0 - std.smoothstep(0.38, 0.9, tSpark))

                    const sRad = sp * (0.01 + h2 * 0.013) * sFade
                    const toS = std.sub(spPos, ro)
                    const projS = std.dot(toS, rd)

                    if (projS > 0.0 && projS < maxT + sp * 0.2) {
                      const sPerpSq = std.dot(toS, toS) - projS * projS

                      if (sPerpSq < sRad * sRad) {
                        const sHalf = std.sqrt(
                          std.max(0.0, sRad * sRad - sPerpSq)
                        )

                        const sHit = std.add(ro, std.mul(rd, projS - sHalf))

                        const sNormW = std.normalize(
                          toWorldFn(std.normalize(std.sub(sHit, spPos)))
                        )

                        const sFres = std.pow(
                          1.0 - std.max(0.0, std.dot(sNormW, vDir)),
                          2.0
                        )

                        const sSpec = std.pow(
                          std.max(0.0, std.dot(sNormW, hDir)),
                          56.0
                        )

                        const dropCol = std.add(
                          std.mul(
                            d.vec3f(1.36, 1.24, 1.32),
                            0.48 + 0.55 * sFres
                          ),
                          std.mul(d.vec3f(1.5, 1.46, 1.5), sSpec * 1.2)
                        )

                        const dropA =
                          sFade *
                          std.clamp(
                            0.28 + sFres * 0.68 + sSpec * 0.55,
                            0.0,
                            0.96
                          )

                        accum = std.add(accum, std.mul(dropCol, transm * dropA))
                        transm = transm * (1.0 - dropA)
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }

      return d.vec4f(accum, transm)
    }
  )

  // Shimmering liquid-pink mirror pool recessed beneath the cushion bed (only evaluated on open/popped pixels).
  const evalLiquidPool = tgpu.fn([d.vec3f, d.vec3f, d.vec3f], d.vec3f)(
    (ro, rd, fogRgb) => {
      'use gpu'
      const time = uScene0.$.x
      const sp = uScene0.$.y
      const off = uScene0.$.w
      const yPool = -sp * 0.42
      const tPool = (yPool - ro.y) / rd.y
      const pPool = std.add(ro, std.mul(rd, tPool))
      const px = pPool.x / sp - off
      const pz = pPool.z / sp - off

      // Gentle ambient capillary waves
      const w1 = px * 3.8 + pz * 2.9 + time * 1.45
      const w2 = -px * 2.7 + pz * 4.4 - time * 1.15
      let gx = std.cos(w1) * 0.085 - std.cos(w2) * 0.06
      let gz = std.cos(w1) * 0.065 + std.cos(w2) * 0.095
      let splashGlow = d.f32(0.0)
      let rippleCrest = d.f32(0.0)

      // Expanding concentric ripples radiating from every popped cube
      if (uColor.$.w > 0.5) {
        for (let i = 0; i < MAX_POOFS; i++) {
          const pf = getPoofSlot(i)

          if (pf.w > 0.5) {
            const age = time - pf.z

            if (age >= 0.0 && age < HIDE_SEC + REAPPEAR_SEC) {
              const dx = px - pf.x
              const dz = pz - pf.y
              const dist = std.sqrt(dx * dx + dz * dz + 0.0004)
              const phase = dist * 13.5 - age * 12.5

              const env =
                std.exp(-age * 1.05) *
                std.exp(-dist * 0.68) *
                std.smoothstep(0.0, 0.06, age)

              const slope = std.cos(phase) * env * 0.36

              gx = gx + (dx / dist) * slope
              gz = gz + (dz / dist) * slope

              splashGlow = std.max(
                splashGlow,
                std.exp(-dist * dist * 1.8) * std.exp(-age * 0.72)
              )

              rippleCrest = std.max(
                rippleCrest,
                (0.5 + 0.5 * std.sin(phase)) * env
              )
            }
          }
        }
      }

      const nGrid = std.normalize(d.vec3f(-gx, 1.0, -gz))
      const nWorld = std.normalize(toWorldFn(nGrid))
      const vDir = d.vec3f(0.0, 0.0, 1.0)
      const keyLight = std.normalize(d.vec3f(uFx1.$.x, uFx1.$.y, uFx1.$.z))
      const hDir = std.normalize(std.add(keyLight, vDir))
      const ndotv = std.max(0.0, std.dot(nWorld, vDir))
      const fresnel = std.pow(1.0 - ndotv, 2.3)
      const rDir = std.sub(std.mul(nWorld, 2.0 * ndotv), vDir)
      const skyShimmer = std.smoothstep(0.28, 0.86, rDir.y)
      const specSharp = std.pow(std.max(0.0, std.dot(nWorld, hDir)), 52.0)
      const specSilk = std.pow(std.max(0.0, std.dot(nWorld, hDir)), 10.0)

      // Dreamy liquid caustic ribbons bent by the live wave gradient
      const c1 = std.sin(px * 4.8 + pz * 3.4 + time * 1.1 + gx * 4.4)
      const c2 = std.cos(px * 3.5 - pz * 4.9 - time * 0.9 + gz * 4.4)
      const caustic = std.pow(std.clamp(0.5 + 0.5 * c1 * c2, 0.0, 1.0), 3.0)

      // Soft cursor spotlight over the open pool
      const worldPool = toWorldFn(pPool)

      const dMouse = std.length(
        std.sub(worldPool.xy, d.vec2f(uMouse.$.x, uMouse.$.y))
      )

      const mouseGlow = 1.0 - std.smoothstep(0.05, 0.72, dMouse)
      const cubeCol = d.vec3f(uColor.$.x, uColor.$.y, uColor.$.z)

      // Rich glossy liquid rose-magenta base so concentric ripples & white glass charms both pop cleanly
      let poolCol = std.add(
        std.mul(
          cubeCol,
          0.19 + 0.14 * skyShimmer + 0.22 * splashGlow + 0.12 * mouseGlow
        ),
        std.mul(fogRgb, 0.06)
      )

      poolCol = std.add(
        poolCol,
        std.mul(
          d.vec3f(1.18, 0.14, 0.62),
          caustic * (0.28 + 0.26 * splashGlow + 0.16 * mouseGlow)
        )
      )

      poolCol = std.add(
        poolCol,
        std.mul(
          d.vec3f(1.28, 0.36, 0.88),
          rippleCrest * 0.36 + specSilk * 0.12
        )
      )

      poolCol = std.add(
        poolCol,
        std.mul(
          d.vec3f(1.48, 1.12, 1.36),
          specSharp * 0.72 + fresnel * skyShimmer * 0.24
        )
      )

      // Keep recessed depth rich instead of washing out in fog
      const fogD = tPool * uFx0.$.y
      const fogFactor = 1.0 - std.exp(-fogD * fogD)

      poolCol = std.mix(poolCol, fogRgb, std.clamp(fogFactor * 0.28, 0.0, 0.35))

      // X-ray harmony: dark obsidian-rose liquid mirror with glowing hot-pink ripple rings
      const xray = uFx0.$.z

      if (xray > 0.005) {
        const xrayPool = std.add(
          d.vec3f(0.02, 0.003, 0.016),
          std.add(
            std.mul(
              d.vec3f(1.12, 0.12, 0.56),
              rippleCrest * 0.58 + caustic * 0.18 + splashGlow * 0.14
            ),
            std.mul(d.vec3f(1.35, 0.95, 1.25), specSharp * 0.68)
          )
        )

        poolCol = std.mix(poolCol, xrayPool, xray)
      }

      return poolCol
    }
  )

  // --- Pass 1: Analytical-AABB + Local-SDF Bunny Cubes -> sceneTex ---
  const scenePipeline = root.createRenderPipeline({
    fragment: ({ uv }) => {
      'use gpu'
      const ndc = d.vec2f(uv.x * 2.0 - 1.0, (1.0 - uv.y) * 2.0 - 1.0)
      const time = uScene0.$.x
      const sp = uScene0.$.y
      const bevel = uScene0.$.z
      const off = uScene0.$.w

      const rayWorldOrigin = d.vec3f(
        ndc.x * uScene1.$.x,
        ndc.y * uScene1.$.y,
        5.0
      )

      const ro = toGridFn(rayWorldOrigin)
      const rd = std.normalize(toGridFn(d.vec3f(0.0, 0.0, -1.0)))

      const tPlane = -ro.y / rd.y
      const pPlane = std.add(ro, std.mul(rd, tPlane))

      const base = std.round(
        d.vec2f(pPlane.x / sp - off, pPlane.z / sp - off)
      )

      // Extended 12-cell neighborhood (3-ALU sphere-rejected) so 45-deg rotated cube corners never clip!
      const candidates = [
        d.vec2f(2.0, 2.0),
        d.vec2f(2.0, 1.0),
        d.vec2f(1.0, 2.0),
        d.vec2f(1.0, 1.0),
        d.vec2f(1.0, 0.0),
        d.vec2f(0.0, 1.0),
        d.vec2f(0.0, 0.0),
        d.vec2f(1.0, -1.0),
        d.vec2f(-1.0, 1.0),
        d.vec2f(-1.0, 0.0),
        d.vec2f(0.0, -1.0),
        d.vec2f(-1.0, -1.0)
      ]

      let bestT = d.f32(1000000)
      let winCell = d.vec2f(base.x, base.y)

      for (let i = 0; i < 12; i++) {
        const c = std.add(base, candidates[i])
        const tHit = intersectCell(ro, rd, c, bestT)

        if (tHit < bestT) {
          bestT = tHit
          winCell = d.vec2f(c.x, c.y)
        }
      }

      const fogRgb = d.vec3f(uFog.$.x, uFog.$.y, uFog.$.z)

      let linCol = d.vec3f(0.0, 0.0, 0.0)

      if (bestT < 999999.0) {
        const hitPos = std.add(ro, std.mul(rd, bestT))
        const seed = cellSeedFn(winCell)
        const angle = cellAngleFn(time, seed)
        const anim = cellAnimFn(winCell, time, seed, sp, off, bevel)

        const center = d.vec3f(
          (winCell.x + off) * sp,
          anim.x,
          (winCell.y + off) * sp
        )

        const local = rotateLocalCell(std.sub(hitPos, center), angle, seed)
        const half = std.max(0.0001, sp * 0.572 * anim.y)
        const rad = half * anim.z
        const inner = d.vec3f(half - rad, half - rad, half - rad)

        // Exact analytical normal -> unrotate to grid -> world
        const nLocal = roundedBoxNormal(local, inner)
        const nGrid = rotateLocalCell(nLocal, -angle, seed)
        const nWorld = std.normalize(toWorldFn(nGrid))

        const q = std.div(local, half)
        const aq = std.abs(q)

        // Exact face UVs in [0, 1] matching ExtrudeGeometry caps cleanly
        let faceUv = d.vec2f(q.x * 0.5 + 0.5, q.z * 0.5 + 0.5)

        if (aq.x >= aq.y && aq.x >= aq.z) {
          faceUv = d.vec2f(q.z * 0.5 + 0.5, 0.5 - q.y * 0.5)
        } else if (aq.z >= aq.x && aq.z >= aq.y) {
          faceUv = d.vec2f(0.5 - q.x * 0.5, 0.5 - q.y * 0.5)
        }

        // Exact Material.tsx hover vector: mv = (uMouse - (hitPos - center) - worldHit).xy
        const worldHit = toWorldFn(hitPos)
        const relGrid = std.sub(hitPos, center)

        const mv = std.sub(
          std.sub(d.vec2f(uMouse.$.x, uMouse.$.y), relGrid.xy),
          worldHit.xy
        )

        const mvLen = std.length(mv)

        // Exact ExtrudeGeometry cap UV scale (full 1.30 bevelled width -> centered st)
        const st = std.add(
          std.mul(std.sub(faceUv, d.vec2f(0.5, 0.5)), 2.55),
          d.vec2f(0.5, 0.5)
        )

        const spun = std.add(
          rotate2d(
            std.sub(st, d.vec2f(0.5, 0.5)),
            mvLen * 3.1415926 + time * 0.15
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

        // Exact Material.tsx: tex0 (bunny) on isBack, tex1 (heart face) on isBottom; highlight always shows tex0 (bunny)
        const sample0 = std.textureSampleLevel(
          tex0View.$,
          linearSampler.$,
          clampedUv,
          d.f32(0)
        )

        const sample1 = std.textureSampleLevel(
          tex1View.$,
          linearSampler.$,
          clampedUv,
          d.f32(0)
        )

        const isHighlight =
          std.abs(winCell.x - uScene1.$.z) + std.abs(winCell.y - uScene1.$.w) <
          0.1

        // Exact Material.tsx face selection: isBottom (-Y) + isBack (-Z) only (zero double stickers)
        const isBottom = std.step(q.y, -0.58)
        const isBack = std.step(q.z, -0.58)
        const faceMask = std.min(isBottom + isBack, 1.0)

        const texSample = std.mix(
          sample0,
          sample1,
          std.select(isBottom, 0.0, isHighlight)
        )

        const linAlpha = std.select(0.0, texSample.a * faceMask, inTex)

        // Exact Material.tsx hover radius (scrubbable via live code overlay!)
        const invFactor = 1.0 - std.smoothstep(0.2, uFx0.$.x, mvLen)

        const invTarget = std.add(
          std.mul(std.sub(d.vec3f(1.0, 1.0, 1.0), texSample.rgb), 0.8),
          d.vec3f(0.08, 0.08, 0.08)
        )

        const linRgb = std.mix(texSample.rgb, invTarget, invFactor)

        // Exact Three.js shader order: map_fragment runs BEFORE color_fragment!
        const edgeDist = std.length(
          std.sub(std.abs(st), d.vec2f(1.0, 0.5))
        )

        let diffuse = std.mix(
          d.vec3f(1.0, 1.0, 1.0),
          d.vec3f(1.2, 1.2, 1.2),
          std.smoothstep(1.5, 0.0, edgeDist)
        )

        diffuse = std.mix(
          diffuse,
          std.mul(linRgb, 2.0),
          std.pow(linAlpha, 4.0)
        )

        // Multiply by linear instanceColor (#f51155 or #ffffff on highlight)
        const instanceCol = std.select(
          d.vec3f(uColor.$.x, uColor.$.y, uColor.$.z),
          d.vec3f(1.0, 1.0, 1.0),
          isHighlight
        )

        diffuse = std.mul(diffuse, instanceCol)

        // Exact mouse spotlight boost: mix(diffuse, diffuse * 1.23, d)
        const spot = 1.0 - std.smoothstep(-0.2, 0.6, mvLen)

        diffuse = std.mix(diffuse, std.mul(diffuse, 1.23), spot)

        // Calibrated against live brooklyn.sh invert overlay & RGB percentiles:
        // Strong overhead sky dome vs deep ruby side walls (p10=166 -> p50=206 -> p90=227)
        const topLobe = std.pow(std.max(0.0, nWorld.y), 1.65)

        const sideFill = std.max(
          0.0,
          std.dot(nWorld, std.normalize(d.vec3f(-0.45, 0.45, 0.77)))
        )

        const rightRim = std.max(
          0.0,
          std.dot(nWorld, std.normalize(d.vec3f(0.75, 0.15, 0.64)))
        )

        const irradiance = std.add(
          d.vec3f(0.14, 0.13, 0.15),
          std.add(
            std.mul(d.vec3f(0.68, 0.64, 0.7), topLobe),
            std.add(
              std.mul(d.vec3f(0.18, 0.16, 0.19), sideFill),
              std.mul(d.vec3f(0.07, 0.06, 0.08), rightRim)
            )
          )
        )

        // Crevice depth between nestled cushions
        const crevice =
          0.42 + 0.58 * std.smoothstep(-half * 0.5, half * 0.4, hitPos.y)

        // Subtle dielectric F0=0.04 * envIntensity=0.24 sheen + warm subsurface bevel wrap
        // Overhead key light gently shifts with mobile gyroscope tilt via uFx1.xyz!
        const vDir = d.vec3f(0.0, 0.0, 1.0)
        const keyLight = std.normalize(d.vec3f(uFx1.$.x, uFx1.$.y, uFx1.$.z))
        const hDir = std.normalize(std.add(keyLight, vDir))

        const broadSpec = std.pow(std.max(0.0, std.dot(nWorld, hDir)), 10.0)
        const ndotv = std.max(0.0, std.dot(nWorld, vDir))
        const fresnel = std.pow(1.0 - ndotv, 3.5)
        const sssWrap = std.pow(1.0 - ndotv, 2.2) * topLobe

        linCol = std.mul(std.mul(diffuse, irradiance), crevice)
        linCol = std.add(
          linCol,
          std.mul(
            d.vec3f(0.025, 0.015, 0.022),
            (broadSpec * 0.7 + fresnel * 0.5) * crevice
          )
        )
        linCol = std.add(
          linCol,
          std.mul(
            std.select(
              d.vec3f(0.14, 0.012, 0.085),
              d.vec3f(0.12, 0.09, 0.13),
              isHighlight
            ),
            sssWrap * crevice
          )
        )

        // Exact Three.js <fogExp2 args={['#f800a8', fogDensity]} /> (scrubbable via live code!)
        const fogD = bestT * uFx0.$.y
        const fogFactor = 1.0 - std.exp(-fogD * fogD)

        // Highlight cube picks up blush-lilac bounce ([227,157,196]) while 2x white bunny stays crisp white
        const fogMix = std.select(
          fogFactor,
          std.min(1.0, fogFactor * 2.55),
          isHighlight
        )

        if (isHighlight) {
          linCol = std.mul(linCol, 1.32)
        }

        linCol = std.mix(linCol, fogRgb, std.clamp(fogMix, 0.0, 1.0))

        // SDF X-ray peek (hold Shift or click sdRoundedBox3d in code): smoked obsidian-rose glass + glowing bevel Fresnel + hairline topo scan + ghostly bunnies
        const xray = uFx0.$.z

        if (xray > 0.005) {
          const glassCore = std.mul(
            d.vec3f(0.028, 0.004, 0.02),
            0.35 + 0.65 * crevice
          )

          const glassRim = std.pow(1.0 - ndotv, 2.25) * (0.45 + 0.55 * crevice)

          const rimTint = std.select(
            d.vec3f(1.18, 0.09, 0.54),
            d.vec3f(1.42, 1.3, 1.46),
            isHighlight
          )

          const glassSpec =
            std.pow(std.max(0.0, std.dot(nWorld, hDir)), 24.0) * crevice

          const topo = std.smoothstep(
            0.972,
            0.997,
            std.abs(std.sin((hitPos.y / sp) * 24.0 - time * 1.1))
          )

          const ghostBunny =
            std.pow(linAlpha, 3.0) * (0.28 + 0.34 * invFactor)

          const xrayCol = std.add(
            glassCore,
            std.add(
              std.mul(rimTint, glassRim * 0.82),
              std.add(
                std.mul(d.vec3f(0.95, 0.72, 0.9), glassSpec * 0.24),
                std.add(
                  std.mul(d.vec3f(0.88, 0.16, 0.56), topo * 0.32 * crevice),
                  std.mul(d.vec3f(1.18, 0.84, 1.02), ghostBunny)
                )
              )
            )
          )

          linCol = std.mix(linCol, xrayCol, xray)
        }
      } else {
        linCol = evalLiquidPool(ro, rd, fogRgb)
      }

      // Composite blown-glass charm bursts + micro-bubbles in linear space
      const poofVol = evalPoofVolume(
        ro,
        rd,
        std.select((-sp * 0.42 - ro.y) / rd.y, bestT, bestT < 999999.0)
      )

      linCol = std.add(
        std.mul(linCol, poofVol.w),
        d.vec3f(poofVol.x, poofVol.y, poofVol.z)
      )

      // Subtle corner depth vignette so the highlight cube and cursor spotlight pop
      const vig = 1.0 - std.smoothstep(0.6, 1.52, std.length(ndc)) * 0.13

      linCol = std.mul(linCol, vig)

      // ACESFilmic + sRGB matches Live p50=[206,2,92] & highlight=[227,157,196]
      let outCol = linearToSrgb(acesFilmic(linCol))

      // Inline film grain for direct single-pass WebGL2 fallback mode
      if (useWebGL && uPost1.$.x > 0.5) {
        const gUv = std.add(
          std.mul(uv, uPost1.$.z * 200.0),
          d.vec2f(uPost1.$.w, uPost1.$.w * 1.37)
        )

        const n = (hash21(gUv) * 2.0 - 1.0) * uPost1.$.y

        outCol = std.clamp(
          std.add(outCol, d.vec3f(n, n, n)),
          d.vec3f(0.0, 0.0, 0.0),
          d.vec3f(1.0, 1.0, 1.0)
        )
      }

      return d.vec4f(outCol, 1.0)
    },
    targets: { format: useWebGL ? canvasFormat : 'rgba8unorm' },
    vertex: fullScreenVertex
  })

  // --- WebGPU Quarter-Res Separable Gaussian Bloom + Composite -> Canvas ---
  const bloomHPipeline = useWebGL
    ? null
    : root.createRenderPipeline({
        fragment: ({ uv }) => {
          'use gpu'

          const stepX = uTexel.$.x * (1.1 + uPost0.$.y * 1.8)
          const thresh = std.max(0.62, uPost0.$.w)
          const weights = [0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216]
          let acc = d.vec3f(0.0, 0.0, 0.0)

          for (let i = -4; i <= 4; i++) {
            const w = weights[std.abs(i)]

            const sUv = std.clamp(
              d.vec2f(uv.x + d.f32(i) * stepX, uv.y),
              d.vec2f(0.0, 0.0),
              d.vec2f(1.0, 1.0)
            )

            const s = std.textureSampleLevel(
              singleTexLayout.$.srcTex,
              linearSampler.$,
              sUv,
              d.f32(0)
            ).rgb

            const lum = std.dot(s, d.vec3f(0.2126, 0.7152, 0.0722))
            const bright = std.max(0.0, lum - thresh) / std.max(0.001, lum)

            acc = std.add(acc, std.mul(s, bright * w))
          }

          return d.vec4f(acc, 1.0)
        },
        targets: { format: 'rgba8unorm' },
        vertex: fullScreenVertex
      })

  const bloomVPipeline = useWebGL
    ? null
    : root.createRenderPipeline({
        fragment: ({ uv }) => {
          'use gpu'

          const stepY = uTexel.$.y * (1.1 + uPost0.$.y * 1.8)
          const weights = [0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216]
          let acc = d.vec3f(0.0, 0.0, 0.0)

          for (let i = -4; i <= 4; i++) {
            const w = weights[std.abs(i)]

            const sUv = std.clamp(
              d.vec2f(uv.x, uv.y + d.f32(i) * stepY),
              d.vec2f(0.0, 0.0),
              d.vec2f(1.0, 1.0)
            )

            const s = std.textureSampleLevel(
              singleTexLayout.$.srcTex,
              linearSampler.$,
              sUv,
              d.f32(0)
            ).rgb

            acc = std.add(acc, std.mul(s, w))
          }

          return d.vec4f(acc, 1.0)
        },
        targets: { format: 'rgba8unorm' },
        vertex: fullScreenVertex
      })

  const compositePipeline = useWebGL
    ? null
    : root.createRenderPipeline({
        fragment: ({ uv }) => {
          'use gpu'

          const base = std.textureSampleLevel(
            compositeLayout.$.sceneTex,
            linearSampler.$,
            uv,
            d.f32(0)
          )

          let color = d.vec3f(base.x, base.y, base.z)

          if (uPost0.$.x > 0.5) {
            const bloom = std.textureSampleLevel(
              compositeLayout.$.bloomTex,
              linearSampler.$,
              uv,
              d.f32(0)
            ).rgb

            color = std.add(color, std.mul(bloom, uPost0.$.z * 1.15))
          }

          if (uPost1.$.x > 0.5) {
            const gUv = std.add(
              std.mul(uv, uPost1.$.z * 200.0),
              d.vec2f(uPost1.$.w, uPost1.$.w * 1.37)
            )

            const n = (hash21(gUv) * 2.0 - 1.0) * uPost1.$.y

            color = std.add(color, d.vec3f(n, n, n))
          }

          return d.vec4f(
            std.clamp(color, d.vec3f(0.0, 0.0, 0.0), d.vec3f(1.0, 1.0, 1.0)),
            1.0
          )
        },
        targets: { format: canvasFormat },
        vertex: fullScreenVertex
      })

  const poofVecs: d.v4f[] = Array.from({ length: MAX_POOFS }, () =>
    d.vec4f(0, 0, -100, 0)
  )

  let poofCursor = 0
  let pointerNdcX = 0
  let pointerNdcY = 0
  let hasPointer = 0
  let mouseWorldX = 0
  let mouseWorldY = 0
  let currentSpacing = 0.28
  let highlightX = 0
  let highlightZ = 0
  let morphStart = -100
  let xraySmooth = 0
  let gyroTiltX = 0
  let gyroTiltY = 0

  const onOrientation = (e: DeviceOrientationEvent) => {
    if (e.gamma !== null) {
      gyroTiltX = Math.max(-1, Math.min(1, e.gamma / 35))
    }

    if (e.beta !== null) {
      gyroTiltY = Math.max(-1, Math.min(1, (e.beta - 45) / 35))
    }
  }

  window.addEventListener('deviceorientation', onOrientation, { passive: true })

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
      const off = config.gridSize % 2 === 0 ? 0.5 : 0

      highlightX = Math.round((o[0] + hitT * dir[0]) / currentSpacing - off)
      highlightZ = Math.round((o[2] + hitT * dir[2]) / currentSpacing - off)
    }
  }

  const resize = () => {
    widthCss = canvas.clientWidth || window.innerWidth
    heightCss = canvas.clientHeight || window.innerHeight
    dpr = Math.min(window.devicePixelRatio || 1, widthCss < 768 ? 1.25 : 1.5)

    const pw = Math.max(1, Math.round(widthCss * dpr))
    const ph = Math.max(1, Math.round(heightCss * dpr))

    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw
      canvas.height = ph

      if (offscreen) {
        offscreen.sceneTex.destroy()
        offscreen.bloomA.destroy()
        offscreen.bloomB.destroy()
        offscreen = makeOffscreen(pw, ph)
      }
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

    const linColor = hexToLinearVec3(config.color)
    const linFog = hexToLinearVec3(config.fog)
    const liveParams = $shaderParams.get()
    const targetXray = $xray.get() ? 1 : 0

    xraySmooth += (targetXray - xraySmooth) * Math.min(1, dt * 10)

    const morphAge = elapsed - morphStart

    uScene0.write(
      d.vec4f(
        elapsed,
        currentSpacing,
        liveParams.bevel,
        config.gridSize % 2 === 0 ? 0.5 : 0
      )
    )
    uScene1.write(d.vec4f(halfW, halfH, highlightX, highlightZ))
    uColor.write(d.vec4f(linColor.x, linColor.y, linColor.z, hasActivePoof))
    uFog.write(d.vec4f(linFog.x, linFog.y, linFog.z, config.gridSize))
    uMouse.write(d.vec4f(mouseWorldX, mouseWorldY, 0, 0))
    uPoofsA.write(
      d.mat4x4f(poofVecs[0], poofVecs[1], poofVecs[2], poofVecs[3])
    )
    uPoofsB.write(
      d.mat4x4f(poofVecs[4], poofVecs[5], poofVecs[6], poofVecs[7])
    )
    uPoofsC.write(
      d.mat4x4f(poofVecs[8], poofVecs[9], poofVecs[10], poofVecs[11])
    )
    uFx0.write(
      d.vec4f(
        liveParams.hoverRadius,
        liveParams.fogDensity,
        xraySmooth,
        morphAge
      )
    )
    uFx1.write(
      d.vec4f(
        -0.25 + gyroTiltX * 0.45,
        0.85 - gyroTiltY * 0.25,
        0.46 + gyroTiltY * 0.25,
        hasPointer
      )
    )

    const bw = Math.max(1, Math.ceil(canvas.width / 4))
    const bh = Math.max(1, Math.ceil(canvas.height / 4))

    uPost0.write(
      d.vec4f(
        config.enableBloom ? 1 : 0,
        config.bloomRadius,
        config.bloomStrength,
        config.bloomThreshold
      )
    )
    uPost1.write(
      d.vec4f(
        config.enableGrain ? 1 : 0,
        config.intensity,
        config.size,
        grainTime
      )
    )
    uTexel.write(d.vec2f(1 / bw, 1 / bh))

    if (
      offscreen &&
      bloomHPipeline &&
      bloomVPipeline &&
      compositePipeline
    ) {
      scenePipeline
        .withColorAttachment({
          clearValue: [0, 0, 0, 1],
          loadOp: 'clear',
          storeOp: 'store',
          view: offscreen.sceneRender
        })
        .draw(3)

      if (config.enableBloom) {
        bloomHPipeline
          .with(offscreen.bloomHGroup)
          .withColorAttachment({
            clearValue: [0, 0, 0, 1],
            loadOp: 'clear',
            storeOp: 'store',
            view: offscreen.bloomARender
          })
          .draw(3)

        bloomVPipeline
          .with(offscreen.bloomVGroup)
          .withColorAttachment({
            clearValue: [0, 0, 0, 1],
            loadOp: 'clear',
            storeOp: 'store',
            view: offscreen.bloomBRender
          })
          .draw(3)
      }

      compositePipeline
        .with(offscreen.compGroup)
        .withColorAttachment({
          clearValue: [0, 0, 0, 1],
          loadOp: 'clear',
          storeOp: 'store',
          view: context
        })
        .draw(3)
    } else {
      scenePipeline
        .withColorAttachment({
          clearValue: [0, 0, 0, 1],
          loadOp: 'clear',
          storeOp: 'store',
          view: context
        })
        .draw(3)
    }

    if (!document.hidden && now - lastCodeTick >= 83) {
      lastCodeTick = now
      $output.set({
        template: TYPEGPU_DISPLAY_SOURCE,
        vals: {
          bevel: liveParams.bevel.toFixed(2),
          fogDensity: liveParams.fogDensity.toFixed(3),
          hoverRadius: liveParams.hoverRadius.toFixed(3),
          mx: sgn(mouseWorldX),
          my: sgn(mouseWorldY),
          mz: sgn(0),
          sdfFn: 'sdRoundedBox3d',
          t: elapsed.toFixed(2).padStart(6, ' ')
        }
      })
    }

    rafId = requestAnimationFrame(render)
  }

  rafId = requestAnimationFrame(render)

  return {
    clickAt(clientX: number, clientY: number, allowNeighbor = false) {
      const rect = canvas.getBoundingClientRect()
      const nx = ((clientX - rect.left) / rect.width) * 2 - 1
      const ny = -(((clientY - rect.top) / rect.height) * 2 - 1)
      const halfW = widthCss / 1200
      const halfH = heightCss / 1200

      const ro = worldToGrid(nx * halfW, ny * halfH, 5)
      const rawDir = worldToGrid(0, 0, -1)
      const dirLen = Math.hypot(rawDir[0], rawDir[1], rawDir[2]) || 1

      const rd: [number, number, number] = [
        rawDir[0] / dirLen,
        rawDir[1] / dirLen,
        rawDir[2] / dirLen
      ]

      if (Math.abs(rd[1]) < 0.0001) return false

      const sp = currentSpacing
      const off = config.gridSize % 2 === 0 ? 0.5 : 0
      const tPlane = -ro[1] / rd[1]
      const planeCx = (ro[0] + tPlane * rd[0]) / sp - off
      const planeCz = (ro[2] + tPlane * rd[2]) / sp - off
      const baseX = Math.round(planeCx)
      const baseZ = Math.round(planeCz)
      const elapsed = (performance.now() - startTime) / 1000

      const candidates: [number, number][] = [
        [2, 2],
        [2, 1],
        [1, 2],
        [1, 1],
        [1, 0],
        [0, 1],
        [0, 0],
        [1, -1],
        [-1, 1],
        [-1, 0],
        [0, -1],
        [-1, -1]
      ]

      const rotLocal = (
        x: number,
        y: number,
        z: number,
        angle: number,
        seed: number
      ): [number, number, number] => {
        const c = Math.cos(angle)
        const s = Math.sin(angle)

        if (seed < 0.5) {
          return [x, c * y + s * z, c * z - s * y]
        }

        return [c * x + s * y, c * y - s * x, z]
      }

      const sdRoundedBox = (
        px: number,
        py: number,
        pz: number,
        half: number,
        rad: number
      ) => {
        const dx = Math.abs(px) - half + rad
        const dy = Math.abs(py) - half + rad
        const dz = Math.abs(pz) - half + rad
        const mx = Math.max(dx, 0)
        const my = Math.max(dy, 0)
        const mz = Math.max(dz, 0)

        return (
          Math.hypot(mx, my, mz) + Math.min(Math.max(dx, dy, dz), 0) - rad
        )
      }

      let bestT = 1e6
      let hitCx = 0
      let hitCz = 0
      let didHit = false
      let frontmostWasHidden = false

      for (const [ox, oz] of candidates) {
        const cx = baseX + ox
        const cz = baseZ + oz

        const isHidden = poofVecs.some(
          p =>
            p.w > 0.5 &&
            p.x === cx &&
            p.y === cz &&
            elapsed - p.z < HIDE_SEC
        )

        const centerX = (cx + off) * sp
        const centerZ = (cz + off) * sp
        const toCx = centerX - ro[0]
        const toCy = -ro[1]
        const toCz = centerZ - ro[2]
        const proj0 = toCx * rd[0] + toCy * rd[1] + toCz * rd[2]
        const maxR = sp * 1.2
        const perpSq0 = toCx * toCx + toCy * toCy + toCz * toCz - proj0 * proj0

        if (perpSq0 > maxR * maxR || proj0 - maxR > bestT) continue

        const id = Math.abs(cx * 17 + cz * 31 + cx * cz * 0.37)
        const seed = (id * 0.618033988749895) % 1
        const delay = seed * 1.8 + 0.2
        const dur = Math.PI / 2 + seed * Math.PI
        const period = dur + 2 + seed
        const tt = Math.max(0, elapsed - delay)
        const cycle = Math.floor(tt / period)
        const u = Math.min(1, Math.max(0, (tt - cycle * period) / dur))
        const eased = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2
        const angle = (cycle + eased) * (Math.PI / 2)

        const localT = tt - cycle * period
        const wave = Math.sin(Math.min(1, Math.max(0, localT / 4)) * Math.PI)
        const sc = 1 + wave * (seed * 0.045 - 0.045)
        const half = sp * 0.572 * sc
        const rad = half * $shaderParams.get().bevel

        const wCenterX = CY * centerX + SY * centerZ
        const wCenterY = SX * SY * centerX - SX * CY * centerZ
        const dMouse = Math.hypot(wCenterX - mouseWorldX, wCenterY - mouseWorldY)
        const pressU = Math.min(1, Math.max(0, (dMouse - 0.06) / (0.52 - 0.06)))
        const press = hasPointer > 0.5 ? 1 - pressU * pressU * (3 - 2 * pressU) : 0
        const centerY = -press * sp * 0.075

        const roL = rotLocal(
          ro[0] - centerX,
          ro[1] - centerY,
          ro[2] - centerZ,
          angle,
          seed
        )

        const rdL = rotLocal(rd[0], rd[1], rd[2], angle, seed)

        const invX = 1 / (Math.abs(rdL[0]) < 1e-5 ? 1e-5 : rdL[0])
        const invY = 1 / (Math.abs(rdL[1]) < 1e-5 ? 1e-5 : rdL[1])
        const invZ = 1 / (Math.abs(rdL[2]) < 1e-5 ? 1e-5 : rdL[2])
        const t0x = (-half - roL[0]) * invX
        const t1x = (half - roL[0]) * invX
        const t0y = (-half - roL[1]) * invY
        const t1y = (half - roL[1]) * invY
        const t0z = (-half - roL[2]) * invZ
        const t1z = (half - roL[2]) * invZ

        const tNear = Math.max(
          Math.min(t0x, t1x),
          Math.min(t0y, t1y),
          Math.min(t0z, t1z)
        )

        const tFar = Math.min(
          Math.max(t0x, t1x),
          Math.max(t0y, t1y),
          Math.max(t0z, t1z)
        )

        if (tFar <= Math.max(tNear, 0) || tNear > bestT) continue

        let t = Math.max(tNear, 0)
        const tEnd = Math.min(tFar, bestT)
        const eps = half * 0.002

        for (let i = 0; i < 24; i++) {
          const dist = sdRoundedBox(
            roL[0] + rdL[0] * t,
            roL[1] + rdL[1] * t,
            roL[2] + rdL[2] * t,
            half,
            rad
          )

          if (dist < eps) {
            bestT = t
            hitCx = cx
            hitCz = cz
            didHit = !isHidden
            frontmostWasHidden = isHidden

            break
          }

          t += dist

          if (t > tEnd) break
        }
      }

      // If cursor is still over an already-popped hole during drag, don't shoot through to pop cubes behind it!
      if (frontmostWasHidden && !allowNeighbor) return false

      if (!didHit && allowNeighbor) {
        let bestDist = 2.45

        for (let ox = -2; ox <= 2; ox++) {
          for (let oz = -2; oz <= 2; oz++) {
            const cx = baseX + ox
            const cz = baseZ + oz

            const isHidden = poofVecs.some(
              p =>
                p.w > 0.5 &&
                p.x === cx &&
                p.y === cz &&
                elapsed - p.z < HIDE_SEC
            )

            if (isHidden) continue

            const dist = Math.hypot(cx - planeCx, cz - planeCz)

            if (dist < bestDist) {
              bestDist = dist
              hitCx = cx
              hitCz = cz
              didHit = true
            }
          }
        }
      }

      if (!didHit) return false

      const isHitHighlight = hitCx === highlightX && hitCz === highlightZ

      poofVecs[poofCursor] = d.vec4f(hitCx, hitCz, elapsed, 1)
      poofCursor = (poofCursor + 1) % MAX_POOFS

      if (isHitHighlight) {
        morphStart = elapsed
      }

      if (config.enableSound) {
        playCubePlop(hitCx, hitCz, isHitHighlight)
      }

      return true
    },
    destroy() {
      destroyed = true
      cancelAnimationFrame(rafId)
      window.removeEventListener('resize', resize)
      window.removeEventListener('deviceorientation', onOrientation)

      if (offscreen) {
        offscreen.sceneTex.destroy()
        offscreen.bloomA.destroy()
        offscreen.bloomB.destroy()
      }

      tex0.destroy()
      tex1.destroy()
      root.destroy()
    },
    setPointer(clientX: number, clientY: number) {
      const rect = canvas.getBoundingClientRect()

      hasPointer = 1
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
