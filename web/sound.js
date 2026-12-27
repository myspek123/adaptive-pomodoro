// Alert beeps, matching the desktop tones: frequency and beep length per tone.
const TONES = { Chime: [720, 0.40], Tap: [460, 0.18], Pop: [1020, 0.11], Knock: [240, 0.24], Bell: [910, 0.48] };
export const BEAT_SECONDS = { Quick: 0.34, Normal: 0.5, Slow: 0.75 };

let context = null;
let playing = [];

export function unlockAudio() {
  // Browsers only allow sound after the user has tapped something once.
  context ??= new AudioContext();
  if (context.state === "suspended") context.resume();
}

export function playAlert(tone, volume, beeps = 3, speed = "Quick") {
  unlockAudio();
  for (const node of playing) node.stop();
  playing = [];
  const [frequency, length] = TONES[tone] ?? TONES.Chime;
  const gap = BEAT_SECONDS[speed] ?? BEAT_SECONDS.Quick;
  const peak = Math.max(0, Math.min(100, volume)) / 100 * 0.5;
  const start = context.currentTime + 0.02;
  for (let beat = 0; beat < beeps; beat++) {
    const at = start + beat * Math.max(gap, length);
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(peak, at + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(at);
    oscillator.stop(at + length + 0.02);
    playing.push(oscillator);
  }
}
