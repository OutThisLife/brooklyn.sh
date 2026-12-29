// Zero-asset Web Audio pentatonic bubble-plop synthesizer.
// Initializes lazily on the first user click so browsers never log autoplay warnings.

const PENTATONIC_HZ = [
  523.25, // C5
  587.33, // D5
  659.25, // E5
  783.99, // G5
  880.0, // A5
  1046.5, // C6
  1174.66, // D6
  1318.51 // E6
]

let audioCtx: AudioContext | null = null
let masterFilter: BiquadFilterNode | null = null
let lastPlopAt = 0
let comboStep = 0

const getCtx = (): AudioContext | null => {
  if (typeof window === 'undefined') return null

  if (!audioCtx) {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext

    if (!Ctor) return null

    audioCtx = new Ctor()
    masterFilter = audioCtx.createBiquadFilter()
    masterFilter.type = 'lowpass'
    masterFilter.frequency.value = 2100
    masterFilter.connect(audioCtx.destination)
  }

  return audioCtx
}

const triggerTone = (
  ctx: AudioContext,
  dest: AudioNode,
  freq: number,
  startAt: number,
  gainPeak: number,
  glideRatio: number,
  decay: number
) => {
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()

  osc.type = 'sine'
  osc.frequency.setValueAtTime(freq * 0.86, startAt)
  osc.frequency.exponentialRampToValueAtTime(
    freq * glideRatio,
    startAt + 0.045
  )

  gain.gain.setValueAtTime(0.0001, startAt)
  gain.gain.linearRampToValueAtTime(gainPeak, startAt + 0.008)
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + decay)

  osc.connect(gain)
  gain.connect(dest)

  osc.start(startAt)
  osc.stop(startAt + decay + 0.02)
}

export function playCubePlop(
  cx: number,
  cz: number,
  isHighlight: boolean
): void {
  const nowMs = performance.now()

  if (!isHighlight && nowMs - lastPlopAt < 45) return

  // Smooth ascending pentatonic arpeggio when chaining drag-pops; resets after a short pause
  if (nowMs - lastPlopAt < 340) {
    comboStep = (comboStep + 1) % PENTATONIC_HZ.length
  } else {
    comboStep = Math.abs(Math.round(cx * 3 + cz * 5)) % 4
  }

  lastPlopAt = nowMs

  const ctx = getCtx()

  if (!ctx || !masterFilter) return

  if (ctx.state === 'suspended') {
    void ctx.resume()
  }

  const now = ctx.currentTime
  const baseFreq = PENTATONIC_HZ[comboStep]

  if (isHighlight) {
    // Soft shimmering fifth chime for the white highlight cube
    triggerTone(ctx, masterFilter, baseFreq, now, 0.075, 1.04, 0.32)
    triggerTone(ctx, masterFilter, baseFreq * 1.5, now + 0.045, 0.055, 1.02, 0.36)

    return
  }

  // Glossy silicone bubble-plop with gentle upward pitch bend
  triggerTone(ctx, masterFilter, baseFreq, now, 0.065, 1.12, 0.19)
}
