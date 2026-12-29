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

const getCtx = (): AudioContext | null => {
  if (typeof window === 'undefined') return null

  if (!audioCtx) {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext

    if (!Ctor) return null

    audioCtx = new Ctor()
  }

  if (audioCtx.state === 'suspended') {
    void audioCtx.resume()
  }

  return audioCtx
}

const triggerTone = (
  ctx: AudioContext,
  freq: number,
  startAt: number,
  gainPeak: number,
  glideRatio: number,
  decay: number
) => {
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  const filter = ctx.createBiquadFilter()

  osc.type = 'sine'
  osc.frequency.setValueAtTime(freq * 0.86, startAt)
  osc.frequency.exponentialRampToValueAtTime(
    freq * glideRatio,
    startAt + 0.045
  )

  filter.type = 'lowpass'
  filter.frequency.setValueAtTime(2600, startAt)
  filter.frequency.exponentialRampToValueAtTime(900, startAt + decay)

  gain.gain.setValueAtTime(0.0001, startAt)
  gain.gain.linearRampToValueAtTime(gainPeak, startAt + 0.008)
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + decay)

  osc.connect(filter)
  filter.connect(gain)
  gain.connect(ctx.destination)

  osc.start(startAt)
  osc.stop(startAt + decay + 0.02)
}

export function playCubePlop(
  cx: number,
  cz: number,
  isHighlight: boolean
): void {
  const ctx = getCtx()

  if (!ctx) return

  const now = ctx.currentTime
  const idx = Math.abs(Math.round(cx * 3 + cz * 5)) % PENTATONIC_HZ.length
  const baseFreq = PENTATONIC_HZ[idx]

  if (isHighlight) {
    // Soft shimmering fifth chime for the white highlight cube
    triggerTone(ctx, baseFreq, now, 0.075, 1.04, 0.32)
    triggerTone(ctx, baseFreq * 1.5, now + 0.045, 0.055, 1.02, 0.36)

    return
  }

  // Glossy silicone bubble-plop with gentle upward pitch bend
  triggerTone(ctx, baseFreq, now, 0.065, 1.12, 0.19)
}
