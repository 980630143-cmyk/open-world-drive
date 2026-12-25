// Procedural Web Audio engine: multi-harmonic V8/V12 sports car note,
// wind/road rush, tire screech on drifts, and collision thump.

export function createAudio() {
  let ctx = null, master = null, osc1 = null, osc2 = null, osc3 = null;
  let engFilter = null, engGain = null;
  let skidFilter = null, skidGain = null;
  let windFilter = null, windGain = null;
  let muted = false;

  function makeNoiseBuffer(ac) {
    const len = ac.sampleRate * 2;
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  function start() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : 0.55;
      master.connect(ctx.destination);

      // Multi-oscillator sports engine harmonics (fundamental + 1.5x V-note + 2x exhaust bark)
      engFilter = ctx.createBiquadFilter();
      engFilter.type = 'lowpass';
      engFilter.frequency.value = 420;
      engFilter.Q.value = 2.4;

      engGain = ctx.createGain();
      engGain.gain.value = 0.08;

      osc1 = ctx.createOscillator(); osc1.type = 'sawtooth';
      osc2 = ctx.createOscillator(); osc2.type = 'triangle';
      osc3 = ctx.createOscillator(); osc3.type = 'sawtooth';
      const g2 = ctx.createGain(); g2.gain.value = 0.65;
      const g3 = ctx.createGain(); g3.gain.value = 0.35;

      osc1.connect(engFilter);
      osc2.connect(g2); g2.connect(engFilter);
      osc3.connect(g3); g3.connect(engFilter);
      engFilter.connect(engGain);
      engGain.connect(master);
      osc1.start(); osc2.start(); osc3.start();

      // Shared white noise buffer for tire screech & wind rush
      const nBuf = makeNoiseBuffer(ctx);

      const skidSrc = ctx.createBufferSource(); skidSrc.buffer = nBuf; skidSrc.loop = true;
      skidFilter = ctx.createBiquadFilter(); skidFilter.type = 'bandpass'; skidFilter.frequency.value = 1450; skidFilter.Q.value = 5.5;
      skidGain = ctx.createGain(); skidGain.gain.value = 0;
      skidSrc.connect(skidFilter); skidFilter.connect(skidGain); skidGain.connect(master);
      skidSrc.start();

      const windSrc = ctx.createBufferSource(); windSrc.buffer = nBuf; windSrc.loop = true;
      windFilter = ctx.createBiquadFilter(); windFilter.type = 'lowpass'; windFilter.frequency.value = 320;
      windGain = ctx.createGain(); windGain.gain.value = 0;
      windSrc.connect(windFilter); windFilter.connect(windGain); windGain.connect(master);
      windSrc.start();
    } catch { ctx = null; }
  }

  function update(carState) {
    if (!ctx || ctx.state !== 'running') return;
    const t = ctx.currentTime;
    const rpm = carState.rpm;
    const baseHz = 44 + rpm * 155;
    osc1.frequency.setTargetAtTime(baseHz, t, 0.035);
    osc2.frequency.setTargetAtTime(baseHz * 1.5, t, 0.035);
    osc3.frequency.setTargetAtTime(baseHz * 2.02, t, 0.035);

    const load = carState.throttle;
    engFilter.frequency.setTargetAtTime(280 + rpm * 1400 + load * 700, t, 0.04);
    engGain.gain.setTargetAtTime(0.055 + rpm * 0.08 + load * 0.045, t, 0.05);

    const skid = carState.skidIntensity;
    skidFilter.frequency.setTargetAtTime(1150 + skid * 650, t, 0.04);
    skidGain.gain.setTargetAtTime(skid * 0.16, t, 0.04);

    const spNorm = Math.min(1, Math.abs(carState.speedKmh) / 240);
    windFilter.frequency.setTargetAtTime(220 + spNorm * 950, t, 0.08);
    windGain.gain.setTargetAtTime(spNorm * spNorm * 0.12, t, 0.08);
  }

  function playCrash(intensity = 0.6) {
    if (!ctx || muted) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(28, now + 0.22);
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.min(0.45, intensity * 0.4), now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(g); g.connect(master);
    osc.start(now); osc.stop(now + 0.25);
  }

  function toggleMute() {
    muted = !muted;
    if (master && ctx) master.gain.setTargetAtTime(muted ? 0 : 0.55, ctx.currentTime, 0.04);
    return muted;
  }

  return { start, update, playCrash, toggleMute };
}
