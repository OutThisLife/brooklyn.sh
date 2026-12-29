import { atom } from 'nanostores'

export const $output = atom<{
  template: string
  vals: Record<string, string>
}>({ template: '', vals: {} })

export const $backend = atom<'webgpu' | 'webgl2'>('webgpu')

export interface LiveShaderParams {
  bevel: number
  fogDensity: number
  hoverRadius: number
}

export const DEFAULT_SHADER_PARAMS: LiveShaderParams = {
  bevel: 0.46,
  fogDensity: 0.092,
  hoverRadius: 0.745
}

export const $shaderParams = atom<LiveShaderParams>({
  ...DEFAULT_SHADER_PARAMS
})

export const $xray = atom(false)
