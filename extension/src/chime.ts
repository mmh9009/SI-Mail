/** Two soft notes, made on the spot so there is no sound file to ship. Resolves with the audio state once they fade. */
export async function chime(): Promise<string> {
  const audio = new AudioContext();
  try {
    await Promise.race([audio.resume(), new Promise((r) => setTimeout(r, 1000))]);
    for (const [i, hz] of [659.25, 987.77].entries()) {
      const at = audio.currentTime + 0.03 + i * 0.13;
      const tone = new OscillatorNode(audio, { type: 'sine', frequency: hz });
      const volume = new GainNode(audio, { gain: 0 });
      volume.gain.setValueAtTime(0, at);
      volume.gain.linearRampToValueAtTime(0.16, at + 0.015);
      volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.7);
      tone.connect(volume).connect(audio.destination);
      tone.start(at); tone.stop(at + 0.75);
    }
    await new Promise((r) => setTimeout(r, 1000));
    return audio.state;
  } finally { void audio.close(); }
}
