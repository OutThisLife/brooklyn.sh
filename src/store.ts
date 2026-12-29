import { atom } from 'nanostores'

export interface OutputState {
  template: string
  vals: Record<string, string>
}

export const $output = atom<OutputState>({ template: '', vals: {} })

export const $backend = atom<'initializing' | 'webgpu' | 'webgl2' | 'error'>(
  'initializing'
)
