/**
 * VelvetMic — Real-Time Web Audio DSP Engine
 * Handles audio loading, mic capture, live A/B/C routing, procedural IRs,
 * 5 studio presets, 16-bit WAV encoding, and synced video remuxing.
 */

export const STUDIO_PRESETS = {
  studio_u87: {
    id: 'studio_u87',
    name: 'Neumann U87 Tube',
    short: 'U87 Tube',
    vibe: 'Silky vocal booth',
    reverb: { duration: 1.05, decay: 2.9, preDelay: 0.012, damp: 0.38, width: 0.85, baseWet: 0.22 },
    eq: { warmthAdd: 1.6, presenceFreq: 3100, presenceGain: 2.1, airGain: 2.8 },
    tubeDrive: 1.45,
    comp: { threshold: -22, knee: 14, ratio: 3.4, attack: 0.008, release: 0.14 },
    makeup: 1.18,
  },
  tiny_desk: {
    id: 'tiny_desk',
    name: 'Tiny Desk Cafe',
    short: 'Tiny Desk',
    vibe: 'Intimate wood room',
    reverb: { duration: 0.58, decay: 3.9, preDelay: 0.006, damp: 0.52, width: 0.72, baseWet: 0.19 },
    eq: { warmthAdd: 2.2, presenceFreq: 2500, presenceGain: 1.2, airGain: 1.4 },
    tubeDrive: 1.25,
    comp: { threshold: -20, knee: 18, ratio: 2.8, attack: 0.012, release: 0.18 },
    makeup: 1.14,
  },
  dream_pop: {
    id: 'dream_pop',
    name: 'Dream Pop Wide',
    short: 'Dream Pop',
    vibe: 'Lush stereo hall',
    reverb: { duration: 2.35, decay: 1.85, preDelay: 0.028, damp: 0.26, width: 1.0, baseWet: 0.38 },
    eq: { warmthAdd: 0.4, presenceFreq: 3600, presenceGain: 1.9, airGain: 4.0 },
    tubeDrive: 1.15,
    comp: { threshold: -23, knee: 16, ratio: 3.2, attack: 0.010, release: 0.19 },
    makeup: 1.16,
  },
  radio_voice: {
    id: 'radio_voice',
    name: 'Warm Podcast Radio',
    short: 'Radio Voice',
    vibe: 'Tight broadcast',
    reverb: { duration: 0.24, decay: 6.2, preDelay: 0.002, damp: 0.72, width: 0.4, baseWet: 0.07 },
    eq: { warmthAdd: 3.4, presenceFreq: 2900, presenceGain: 2.8, airGain: 2.0 },
    tubeDrive: 1.8,
    comp: { threshold: -26, knee: 10, ratio: 5.0, attack: 0.004, release: 0.11 },
    makeup: 1.28,
  },
  arena_live: {
    id: 'arena_live',
    name: 'Arena Live Session',
    short: 'Arena Live',
    vibe: 'Big stage air',
    reverb: { duration: 2.75, decay: 1.65, preDelay: 0.036, damp: 0.34, width: 1.0, baseWet: 0.33 },
    eq: { warmthAdd: 1.0, presenceFreq: 3400, presenceGain: 2.6, airGain: 3.2 },
    tubeDrive: 1.55,
    comp: { threshold: -24, knee: 12, ratio: 4.0, attack: 0.006, release: 0.15 },
    makeup: 1.20,
  },
};

export const DEFAULT_PARAMS = {
  noise_clean: 0.80,
  warmth: 0.50,
  clarity: 0.55,
  room: 0.28,
  pitch_polish: 0.50,
  preset: 'studio_u87',
  tube: true,
  doubler: true,
};

/**
 * Encode an AudioBuffer into a standard 16-bit PCM mono WAV Blob.
 * Compatible with Python stdlib wave/struct parsers with zero multipart overhead.
 */
export function encodeWav16(audioBuffer) {
  const sampleRate = audioBuffer.sampleRate;
  const numChannels = audioBuffer.numberOfChannels;
  const length = audioBuffer.length;

  // Downmix cleanly to mono Float32
  const mono = new Float32Array(length);
  if (numChannels === 1) {
    mono.set(audioBuffer.getChannelData(0));
  } else {
    const scale = 1 / numChannels;
    for (let ch = 0; ch < numChannels; ch += 1) {
      const chData = audioBuffer.getChannelData(ch);
      for (let i = 0; i < length; i += 1) {
        mono[i] += chData[i] * scale;
      }
    }
  }

  const dataSize = length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < length; i += 1) {
    const s = Math.max(-1, Math.min(1, mono[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Encode a stereo AudioBuffer into a true 24-bit Stereo RIFF PCM WAV Blob.
 */
export function encodeWav24Stereo(audioBuffer) {
  const sampleRate = audioBuffer.sampleRate;
  const length = audioBuffer.length;
  const left = audioBuffer.getChannelData(0);
  const right = audioBuffer.numberOfChannels > 1 ? audioBuffer.getChannelData(1) : left;

  const bytesPerSample = 3;
  const channels = 2;
  const blockAlign = channels * bytesPerSample;
  const dataSize = length * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 24, true); // 24-bit
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < length; i += 1) {
    for (let ch = 0; ch < 2; ch += 1) {
      const raw = ch === 0 ? left[i] : right[i];
      const s = Math.max(-1, Math.min(1, raw));
      const v = Math.round(s < 0 ? s * 0x800000 : s * 0x7fffff);
      view.setUint8(offset, v & 0xff);
      view.setUint8(offset + 1, (v >> 8) & 0xff);
      view.setUint8(offset + 2, (v >> 16) & 0xff);
      offset += 3;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

function writeAscii(view, offset, str) {
  for (let i = 0; i < str.length; i += 1) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

/**
 * Asymmetric soft-clip tube saturation curve with subtle 2nd-order even harmonics.
 */
function buildTubeCurve(drive = 1.4, samples = 2048) {
  const curve = new Float32Array(samples);
  const k = Math.max(0.5, drive);
  const norm = Math.tanh(k);
  for (let i = 0; i < samples; i += 1) {
    const x = (i * 2) / (samples - 1) - 1;
    // Slight asymmetry introduces warm even harmonics
    const asym = x + 0.08 * x * x * (1 - Math.abs(x));
    curve[i] = Math.tanh(asym * k) / norm;
  }
  return curve;
}

/**
 * Seeded PRNG so preset impulse responses sound deterministic & lush.
 */
function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}

/**
 * Synthesize a realistic stereo room/hall impulse response for ConvolverNode.
 */
function buildImpulseResponse(ctx, opts) {
  const {
    duration = 1.0,
    decay = 2.8,
    preDelay = 0.012,
    damp = 0.4,
    width = 0.85,
    seed = 1337,
  } = opts;

  const sr = ctx.sampleRate;
  const length = Math.max(128, Math.floor(sr * duration));
  const preSamples = Math.min(Math.floor(sr * preDelay), Math.floor(length * 0.25));
  const ir = ctx.createBuffer(2, length, sr);
  const left = ir.getChannelData(0);
  const right = ir.getChannelData(1);

  const rngL = createRng(seed);
  const rngR = createRng(seed + 7919);

  // Subtle early reflections cluster for authentic studio room feel
  const reflections = [
    { ms: 4.3, gain: 0.45, pan: -0.6 },
    { ms: 7.1, gain: 0.36, pan: 0.5 },
    { ms: 11.8, gain: 0.28, pan: -0.35 },
    { ms: 16.4, gain: 0.22, pan: 0.65 },
    { ms: 23.2, gain: 0.16, pan: -0.2 },
  ];
  for (const r of reflections) {
    const idx = preSamples + Math.floor((r.ms / 1000) * sr);
    if (idx < length) {
      const lGain = r.gain * Math.sqrt((1 - r.pan) * 0.5);
      const rGain = r.gain * Math.sqrt((1 + r.pan) * 0.5);
      left[idx] += lGain;
      right[idx] += rGain;
    }
  }

  let lpL = 0;
  let lpR = 0;
  const alpha = Math.max(0.08, Math.min(0.95, 1 - damp * 0.82));

  for (let i = preSamples; i < length; i += 1) {
    const t = (i - preSamples) / Math.max(1, length - preSamples);
    // Smooth attack fade-in avoids harsh impulse slap
    const attack = Math.min(1, (i - preSamples) / Math.max(1, sr * 0.008));
    const env = attack * Math.pow(1 - t, decay);

    const nL = rngL();
    const nR = rngR();
    lpL += alpha * (nL - lpL);
    lpR += alpha * (nR - lpR);

    // Mid/side width blending
    const mid = 0.5 * (lpL + lpR);
    const sideL = (lpL - mid) * width;
    const sideR = (lpR - mid) * width;

    left[i] += (mid + sideL) * env * 0.55;
    right[i] += (mid + sideR) * env * 0.55;
  }

  return ir;
}

export class VocalAudioEngine {
  constructor() {
    this.ctx = null;
    this.graphReady = false;
    this.irCache = new Map();
    this.cleanRoomIr = null;

    this.audioBuffer = null;
    this.sourceNode = null;
    this.videoEl = null;

    this.mode = 'vip'; // 'raw' | 'clean' | 'vip'
    this.params = { ...DEFAULT_PARAMS };
    this.loop = true;

    this.isPlaying = false;
    this.pauseOffset = 0;
    this.startTime = 0;
    this.rafId = null;

    // Recording state
    this.mediaRecorder = null;
    this.micStream = null;
    this.recordChunks = [];
    this.recordStartTs = 0;
    this.recordTimerId = null;

    // Callbacks
    this.onStateChange = null;
    this.onEnded = null;

    // Analysis buffers (allocated once analyser exists)
    this.fftData = null;
    this.timeData = null;

    // Graph nodes
    this.nodes = {};
  }

  ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (!this.graphReady) {
      this._buildGraph();
      this.graphReady = true;
      this.applyParams();
      this.setMode(this.mode, { immediate: true });
    }
    return this.ctx;
  }

  async resume() {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
  }

  _buildGraph() {
    const ctx = this.ctx;

    const input = ctx.createGain();

    // --- Mode A: Raw Phone Original ---
    const rawGain = ctx.createGain();

    // --- Shared Cleanup Stage (Feeds Mode B & Mode C) ---
    const hpf = ctx.createBiquadFilter();
    hpf.type = 'highpass';
    hpf.frequency.value = 85;
    hpf.Q.value = 0.707;

    const mudCut = ctx.createBiquadFilter();
    mudCut.type = 'peaking';
    mudCut.frequency.value = 310;
    mudCut.Q.value = 1.25;
    mudCut.gain.value = -3.0;

    const warmthShelf = ctx.createBiquadFilter();
    warmthShelf.type = 'lowshelf';
    warmthShelf.frequency.value = 190;
    warmthShelf.gain.value = 1.0;

    const presencePeak = ctx.createBiquadFilter();
    presencePeak.type = 'peaking';
    presencePeak.frequency.value = 3200;
    presencePeak.Q.value = 1.0;
    presencePeak.gain.value = 1.8;

    const airShelf = ctx.createBiquadFilter();
    airShelf.type = 'highshelf';
    airShelf.frequency.value = 9500;
    airShelf.gain.value = 2.0;

    const cleanComp = ctx.createDynamicsCompressor();
    cleanComp.threshold.value = -20;
    cleanComp.knee.value = 16;
    cleanComp.ratio.value = 3.0;
    cleanComp.attack.value = 0.008;
    cleanComp.release.value = 0.14;

    const cleanMakeup = ctx.createGain();
    cleanMakeup.gain.value = 1.15;

    // Clean room send
    const cleanDryGain = ctx.createGain();
    cleanDryGain.gain.value = 1;
    const cleanRoomSend = ctx.createGain();
    const cleanConvolver = ctx.createConvolver();
    this.cleanRoomIr = buildImpulseResponse(ctx, {
      duration: 0.45,
      decay: 4.5,
      preDelay: 0.004,
      damp: 0.55,
      width: 0.75,
      seed: 404,
    });
    cleanConvolver.buffer = this.cleanRoomIr;
    const cleanRoomWet = ctx.createGain();
    const cleanGain = ctx.createGain();

    // --- Mode C: VIP Studio Magic Rack ---
    const vipInput = ctx.createGain();

    const tubeDry = ctx.createGain();
    const tubeWet = ctx.createGain();
    const tubeShaper = ctx.createWaveShaper();
    tubeShaper.oversample = '2x';
    tubeShaper.curve = buildTubeCurve(1.45);

    const vipVoicingPeak = ctx.createBiquadFilter();
    vipVoicingPeak.type = 'peaking';
    vipVoicingPeak.frequency.value = 3100;
    vipVoicingPeak.Q.value = 0.9;

    const vipVoicingLow = ctx.createBiquadFilter();
    vipVoicingLow.type = 'lowshelf';
    vipVoicingLow.frequency.value = 165;

    const vipVoicingAir = ctx.createBiquadFilter();
    vipVoicingAir.type = 'highshelf';
    vipVoicingAir.frequency.value = 10500;

    // Subtle pitch-polish focus & micro-chorus sheen for live preview
    const polishFocus = ctx.createBiquadFilter();
    polishFocus.type = 'peaking';
    polishFocus.frequency.value = 2200;
    polishFocus.Q.value = 1.6;

    const polishDelay = ctx.createDelay(0.05);
    polishDelay.delayTime.value = 0.009;
    const polishLfo = ctx.createOscillator();
    polishLfo.type = 'sine';
    polishLfo.frequency.value = 1.35;
    const polishDepth = ctx.createGain();
    polishDepth.gain.value = 0.0012;
    polishLfo.connect(polishDepth);
    polishDepth.connect(polishDelay.delayTime);
    polishLfo.start();
    const polishWet = ctx.createGain();

    // Stereo Haas delay doubler (14ms L / 21ms R)
    const doublerSend = ctx.createGain();
    const doublerL = ctx.createDelay(0.08);
    doublerL.delayTime.value = 0.014;
    const doublerR = ctx.createDelay(0.08);
    doublerR.delayTime.value = 0.021;
    const doublerTone = ctx.createBiquadFilter();
    doublerTone.type = 'highpass';
    doublerTone.frequency.value = 220;
    const panL = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
    const panR = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
    if (ctx.createStereoPanner) {
      panL.pan.value = -0.74;
      panR.pan.value = 0.74;
    }

    // Studio preset reverb
    const vipDry = ctx.createGain();
    vipDry.gain.value = 0.94;
    const vipRevSend = ctx.createGain();
    const vipConvolver = ctx.createConvolver();
    const vipRevWet = ctx.createGain();

    // VIP bus glue compressor + soft safety limiter
    const vipComp = ctx.createDynamicsCompressor();
    const vipMakeup = ctx.createGain();
    const vipGain = ctx.createGain();

    // Master output + analyzer
    const masterGain = ctx.createGain();
    masterGain.gain.value = 0.92;

    const masterLimiter = ctx.createDynamicsCompressor();
    masterLimiter.threshold.value = -1.5;
    masterLimiter.knee.value = 0;
    masterLimiter.ratio.value = 12;
    masterLimiter.attack.value = 0.002;
    masterLimiter.release.value = 0.06;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.76;
    this.fftData = new Uint8Array(analyser.frequencyBinCount);
    this.timeData = new Float32Array(analyser.fftSize);

    // Wire Mode A
    input.connect(rawGain);
    rawGain.connect(masterGain);

    // Wire Cleanup Stage
    input.connect(hpf);
    hpf.connect(mudCut);
    mudCut.connect(warmthShelf);
    warmthShelf.connect(presencePeak);
    presencePeak.connect(airShelf);
    airShelf.connect(cleanComp);
    cleanComp.connect(cleanMakeup);

    // Wire Mode B
    cleanMakeup.connect(cleanDryGain);
    cleanDryGain.connect(cleanGain);
    cleanMakeup.connect(cleanRoomSend);
    cleanRoomSend.connect(cleanConvolver);
    cleanConvolver.connect(cleanRoomWet);
    cleanRoomWet.connect(cleanGain);
    cleanGain.connect(masterGain);

    // Wire Mode C (VIP)
    cleanMakeup.connect(vipInput);
    vipInput.connect(tubeDry);
    vipInput.connect(tubeShaper);
    tubeShaper.connect(tubeWet);

    const postTube = ctx.createGain();
    tubeDry.connect(postTube);
    tubeWet.connect(postTube);

    postTube.connect(vipVoicingLow);
    vipVoicingLow.connect(vipVoicingPeak);
    vipVoicingPeak.connect(vipVoicingAir);
    vipVoicingAir.connect(polishFocus);

    const vipBusIn = ctx.createGain();
    polishFocus.connect(vipBusIn);
    polishFocus.connect(polishDelay);
    polishDelay.connect(polishWet);
    polishWet.connect(vipBusIn);

    // Dry + Doubler + Reverb into VIP compressor
    vipBusIn.connect(vipDry);
    vipDry.connect(vipComp);

    vipBusIn.connect(doublerTone);
    doublerTone.connect(doublerSend);
    doublerSend.connect(doublerL);
    doublerSend.connect(doublerR);
    doublerL.connect(panL);
    doublerR.connect(panR);
    panL.connect(vipComp);
    panR.connect(vipComp);

    vipBusIn.connect(vipRevSend);
    vipRevSend.connect(vipConvolver);
    vipConvolver.connect(vipRevWet);
    vipRevWet.connect(vipComp);

    vipComp.connect(vipMakeup);
    vipMakeup.connect(vipGain);
    vipGain.connect(masterGain);

    // Master chain
    masterGain.connect(masterLimiter);
    masterLimiter.connect(analyser);
    analyser.connect(ctx.destination);

    this.nodes = {
      input,
      rawGain,
      hpf,
      mudCut,
      warmthShelf,
      presencePeak,
      airShelf,
      cleanComp,
      cleanMakeup,
      cleanRoomSend,
      cleanConvolver,
      cleanRoomWet,
      cleanGain,
      vipInput,
      tubeDry,
      tubeWet,
      tubeShaper,
      vipVoicingLow,
      vipVoicingPeak,
      vipVoicingAir,
      polishFocus,
      polishWet,
      doublerSend,
      vipRevSend,
      vipConvolver,
      vipRevWet,
      vipComp,
      vipMakeup,
      vipGain,
      masterGain,
      masterLimiter,
      analyser,
    };

    // Build initial preset IR
    this._ensurePresetIr(this.params.preset);
    vipConvolver.buffer = this.irCache.get(this.params.preset);
  }

  _ensurePresetIr(presetId) {
    if (this.irCache.has(presetId)) return this.irCache.get(presetId);
    const preset = STUDIO_PRESETS[presetId] || STUDIO_PRESETS.studio_u87;
    const seedMap = {
      studio_u87: 101,
      tiny_desk: 202,
      dream_pop: 303,
      radio_voice: 404,
      arena_live: 505,
    };
    const ir = buildImpulseResponse(this.ctx, {
      ...preset.reverb,
      seed: seedMap[presetId] || 777,
    });
    this.irCache.set(presetId, ir);
    return ir;
  }

  setMode(mode, { immediate = false } = {}) {
    if (!['raw', 'clean', 'vip'].includes(mode)) return;
    this.mode = mode;
    if (!this.graphReady) return;

    const now = this.ctx.currentTime;
    const targetRaw = mode === 'raw' ? 1 : 0;
    const targetClean = mode === 'clean' ? 1 : 0;
    const targetVip = mode === 'vip' ? 1 : 0;

    if (immediate) {
      this.nodes.rawGain.gain.setValueAtTime(targetRaw, now);
      this.nodes.cleanGain.gain.setValueAtTime(targetClean, now);
      this.nodes.vipGain.gain.setValueAtTime(targetVip, now);
    } else {
      const tc = 0.018;
      this.nodes.rawGain.gain.setTargetAtTime(targetRaw, now, tc);
      this.nodes.cleanGain.gain.setTargetAtTime(targetClean, now, tc);
      this.nodes.vipGain.gain.setTargetAtTime(targetVip, now, tc);
    }
    this._emitState();
  }

  updateParams(partial) {
    this.params = { ...this.params, ...partial };
    if (this.graphReady) {
      this.applyParams(Boolean(partial.preset));
    }
  }

  applyParams(presetChanged = false) {
    if (!this.graphReady) return;
    const now = this.ctx.currentTime;
    const p = this.params;
    const preset = STUDIO_PRESETS[p.preset] || STUDIO_PRESETS.studio_u87;
    const tc = 0.025;

    // Free Clean stage
    this.nodes.hpf.frequency.setTargetAtTime(60 + p.noise_clean * 58, now, tc);
    this.nodes.mudCut.gain.setTargetAtTime(-(p.noise_clean * 5.2), now, tc);
    this.nodes.warmthShelf.gain.setTargetAtTime(-2.5 + p.warmth * 8.0, now, tc);
    this.nodes.presencePeak.gain.setTargetAtTime(-1.5 + p.clarity * 5.2, now, tc);
    this.nodes.airShelf.gain.setTargetAtTime(-2.0 + p.clarity * 7.2, now, tc);
    this.nodes.cleanComp.threshold.setTargetAtTime(-12 - p.noise_clean * 11, now, tc);
    this.nodes.cleanRoomSend.gain.setTargetAtTime(p.room * 0.42, now, tc);
    this.nodes.cleanRoomWet.gain.setTargetAtTime(0.65, now, tc);

    // VIP Tube Saturation
    this.nodes.tubeShaper.curve = buildTubeCurve(preset.tubeDrive + p.warmth * 0.45);
    this.nodes.tubeDry.gain.setTargetAtTime(p.tube ? 0.28 : 1.0, now, tc);
    this.nodes.tubeWet.gain.setTargetAtTime(p.tube ? 0.78 : 0.0, now, tc);

    // VIP Preset Voicing EQ
    this.nodes.vipVoicingLow.gain.setTargetAtTime(preset.eq.warmthAdd, now, tc);
    this.nodes.vipVoicingPeak.frequency.setTargetAtTime(preset.eq.presenceFreq, now, tc);
    this.nodes.vipVoicingPeak.gain.setTargetAtTime(preset.eq.presenceGain, now, tc);
    this.nodes.vipVoicingAir.gain.setTargetAtTime(preset.eq.airGain, now, tc);

    // Pitch polish preview sheen
    this.nodes.polishFocus.gain.setTargetAtTime(p.pitch_polish * 1.8, now, tc);
    this.nodes.polishWet.gain.setTargetAtTime(p.pitch_polish * 0.16, now, tc);

    // Stereo Haas Doubler
    this.nodes.doublerSend.gain.setTargetAtTime(p.doubler ? 0.24 : 0.0, now, tc);

    // Preset IR + Room Wet
    if (presetChanged) {
      const nextIr = this._ensurePresetIr(preset.id);
      if (this.nodes.vipConvolver.buffer !== nextIr) {
        this.nodes.vipConvolver.buffer = nextIr;
      }
    }
    const revWetLevel = preset.reverb.baseWet * (0.25 + p.room * 1.55);
    this.nodes.vipRevSend.gain.setTargetAtTime(1.0, now, tc);
    this.nodes.vipRevWet.gain.setTargetAtTime(Math.min(0.82, revWetLevel), now, tc);

    // VIP Bus Compressor
    this.nodes.vipComp.threshold.setTargetAtTime(preset.comp.threshold, now, tc);
    this.nodes.vipComp.knee.setTargetAtTime(preset.comp.knee, now, tc);
    this.nodes.vipComp.ratio.setTargetAtTime(preset.comp.ratio, now, tc);
    this.nodes.vipComp.attack.setTargetAtTime(preset.comp.attack, now, tc);
    this.nodes.vipComp.release.setTargetAtTime(preset.comp.release, now, tc);
    this.nodes.vipMakeup.gain.setTargetAtTime(preset.makeup, now, tc);
  }

  attachVideoElement(videoEl) {
    this.videoEl = videoEl;
  }

  async loadUrl(url) {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to fetch audio (${res.status})`);
    }
    const arr = await res.arrayBuffer();
    return this.loadArrayBuffer(arr);
  }

  async loadFile(file) {
    const arr = await file.arrayBuffer();
    return this.loadArrayBuffer(arr);
  }

  async loadBlob(blob) {
    const arr = await blob.arrayBuffer();
    return this.loadArrayBuffer(arr);
  }

  async loadArrayBuffer(arrayBuffer) {
    const ctx = this.ensureContext();
    const copy = arrayBuffer.slice(0);
    const decoded = await ctx.decodeAudioData(copy);
    this.stop();
    this.audioBuffer = decoded;
    this.pauseOffset = 0;
    this._emitState();
    return {
      duration: decoded.duration,
      sampleRate: decoded.sampleRate,
      channels: decoded.numberOfChannels,
    };
  }

  get duration() {
    return this.audioBuffer ? this.audioBuffer.duration : 0;
  }

  get currentTime() {
    if (!this.audioBuffer) return 0;
    if (!this.isPlaying) return Math.min(this.pauseOffset, this.duration);
    const elapsed = this.ctx.currentTime - this.startTime;
    if (this.loop && this.duration > 0) {
      return elapsed % this.duration;
    }
    return Math.min(elapsed, this.duration);
  }

  getWavBlob16() {
    if (!this.audioBuffer) {
      throw new Error('No audio track loaded');
    }
    return encodeWav16(this.audioBuffer);
  }

  setLoop(enabled) {
    this.loop = Boolean(enabled);
    if (this.sourceNode) {
      this.sourceNode.loop = this.loop;
    }
    if (this.videoEl) {
      this.videoEl.loop = this.loop;
    }
  }

  async play(offset = null) {
    if (!this.audioBuffer) return;
    await this.resume();

    this._stopSourceOnly();

    const startOffset =
      offset !== null
        ? Math.max(0, Math.min(offset, Math.max(0, this.duration - 0.01)))
        : this.pauseOffset >= this.duration - 0.02
          ? 0
          : this.pauseOffset;

    const src = this.ctx.createBufferSource();
    src.buffer = this.audioBuffer;
    src.loop = this.loop;
    src.connect(this.nodes.input);

    src.onended = () => {
      // Ignore stops triggered intentionally
      if (this.sourceNode !== src) return;
      if (!this.loop) {
        this.isPlaying = false;
        this.pauseOffset = 0;
        this.sourceNode = null;
        this._stopVideoSync();
        if (this.videoEl) {
          this.videoEl.pause();
          this.videoEl.currentTime = 0;
        }
        this._emitState();
        if (this.onEnded) this.onEnded();
      }
    };

    this.sourceNode = src;
    this.startTime = this.ctx.currentTime - startOffset;
    this.pauseOffset = startOffset;
    this.isPlaying = true;
    src.start(0, startOffset);

    if (this.videoEl && this.videoEl.src) {
      try {
        this.videoEl.loop = this.loop;
        if (Math.abs(this.videoEl.currentTime - startOffset) > 0.08) {
          this.videoEl.currentTime = startOffset;
        }
        await this.videoEl.play();
      } catch {
        // Ignore muted autoplay edge cases
      }
      this._startVideoSync();
    }

    this._emitState();
  }

  pause() {
    if (!this.isPlaying) return;
    this.pauseOffset = this.currentTime;
    this.isPlaying = false;
    this._stopSourceOnly();
    this._stopVideoSync();
    if (this.videoEl) {
      this.videoEl.pause();
    }
    this._emitState();
  }

  stop() {
    this.isPlaying = false;
    this.pauseOffset = 0;
    this._stopSourceOnly();
    this._stopVideoSync();
    if (this.videoEl) {
      this.videoEl.pause();
      try {
        this.videoEl.currentTime = 0;
      } catch {
        // ignore if metadata not loaded
      }
    }
    this._emitState();
  }

  seek(timeSec) {
    if (!this.audioBuffer) return;
    const clamped = Math.max(0, Math.min(timeSec, this.duration));
    this.pauseOffset = clamped;
    if (this.videoEl && this.videoEl.src) {
      try {
        this.videoEl.currentTime = clamped;
      } catch {
        // ignore
      }
    }
    if (this.isPlaying) {
      this.play(clamped);
    } else {
      this._emitState();
    }
  }

  _stopSourceOnly() {
    if (this.sourceNode) {
      const old = this.sourceNode;
      this.sourceNode = null;
      old.onended = null;
      try {
        old.stop();
      } catch {
        // already stopped
      }
      try {
        old.disconnect();
      } catch {
        // ignore
      }
    }
  }

  _startVideoSync() {
    this._stopVideoSync();
    const tick = () => {
      if (!this.isPlaying || !this.videoEl || !this.videoEl.src) return;
      const target = this.currentTime;
      const drift = Math.abs(this.videoEl.currentTime - target);
      if (drift > 0.14 && this.videoEl.readyState >= 2) {
        this.videoEl.currentTime = target;
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  _stopVideoSync() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  getAnalyserData() {
    if (!this.graphReady || !this.nodes.analyser) {
      return { fft: null, time: null, peakDb: -Infinity, rms: 0 };
    }
    this.nodes.analyser.getByteFrequencyData(this.fftData);
    this.nodes.analyser.getFloatTimeDomainData(this.timeData);

    let peak = 0;
    let sumSq = 0;
    for (let i = 0; i < this.timeData.length; i += 1) {
      const v = this.timeData[i];
      const av = Math.abs(v);
      if (av > peak) peak = av;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / this.timeData.length);
    const peakDb = peak > 1e-5 ? 20 * Math.log10(peak) : -Infinity;

    return {
      fft: this.fftData,
      time: this.timeData,
      peakDb,
      rms,
    };
  }

  // --- Live Mic Recording ---
  get isRecording() {
    return Boolean(this.mediaRecorder && this.mediaRecorder.state === 'recording');
  }

  async startMicRecording(onTick) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone recording is not supported in this browser.');
    }
    this.stop();

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    } catch {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    }

    this.micStream = stream;
    this.recordChunks = [];

    const mimeType = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg',
    ].find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t));

    this.mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    this.mediaRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.recordChunks.push(ev.data);
    };

    this.recordStartTs = Date.now();
    this.mediaRecorder.start(120);

    if (onTick) {
      onTick(0);
      this.recordTimerId = window.setInterval(() => {
        onTick((Date.now() - this.recordStartTs) / 1000);
      }, 200);
    }
  }

  stopMicRecording() {
    return new Promise((resolve, reject) => {
      if (!this.mediaRecorder) {
        reject(new Error('No active recording.'));
        return;
      }

      if (this.recordTimerId) {
        clearInterval(this.recordTimerId);
        this.recordTimerId = null;
      }

      const recorder = this.mediaRecorder;
      const mime = recorder.mimeType || 'audio/webm';

      recorder.onstop = async () => {
        try {
          if (this.micStream) {
            this.micStream.getTracks().forEach((t) => t.stop());
            this.micStream = null;
          }
          const blob = new Blob(this.recordChunks, { type: mime });
          this.mediaRecorder = null;
          if (blob.size === 0) {
            throw new Error('Captured audio was empty.');
          }
          const meta = await this.loadBlob(blob);
          resolve({ blob, ...meta });
        } catch (err) {
          this.mediaRecorder = null;
          reject(err);
        }
      };

      recorder.stop();
    });
  }

  // --- Synced Studio Video (.webm) Remux Export ---
  async exportStudioVideo({ onProgress } = {}) {
    if (!this.videoEl || !this.videoEl.src) {
      throw new Error('Load a video file (.mp4 / .webm) first.');
    }
    if (!this.audioBuffer) {
      throw new Error('No audio track loaded.');
    }
    const captureFn = this.videoEl.captureStream || this.videoEl.mozCaptureStream;
    if (typeof captureFn !== 'function' || typeof MediaRecorder === 'undefined') {
      throw new Error('Your browser does not support video stream capture (.webm export).');
    }

    await this.resume();

    const prevMode = this.mode;
    const prevLoop = this.loop;
    this.setMode('vip');
    this.setLoop(false);
    this.stop();

    const audioDest = this.ctx.createMediaStreamDestination();
    this.nodes.masterLimiter.connect(audioDest);

    const videoStream = captureFn.call(this.videoEl);
    const tracks = [
      ...videoStream.getVideoTracks(),
      ...audioDest.stream.getAudioTracks(),
    ];
    const combined = new MediaStream(tracks);

    const mimeType = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
    ].find((t) => MediaRecorder.isTypeSupported(t));

    const recorder = new MediaRecorder(combined, mimeType ? { mimeType, videoBitsPerSecond: 3_500_000 } : undefined);
    const chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    const totalDur = Math.max(0.2, this.duration);
    let progressTimer = null;

    try {
      const donePromise = new Promise((resolve, reject) => {
        recorder.onstop = () => {
          resolve(new Blob(chunks, { type: mimeType || 'video/webm' }));
        };
        recorder.onerror = (ev) => {
          reject(ev.error || new Error('Video recording failed.'));
        };
      });

      this.onEnded = () => {
        if (recorder.state === 'recording') {
          recorder.stop();
        }
      };

      recorder.start(200);
      await this.play(0);

      progressTimer = window.setInterval(() => {
        if (onProgress) {
          onProgress(Math.min(0.99, this.currentTime / totalDur));
        }
      }, 120);

      const blob = await donePromise;
      if (onProgress) onProgress(1);
      return blob;
    } finally {
      if (progressTimer) clearInterval(progressTimer);
      this.onEnded = null;
      try {
        this.nodes.masterLimiter.disconnect(audioDest);
      } catch {
        // ignore
      }
      this.setLoop(prevLoop);
      this.setMode(prevMode);
      this.stop();
    }
  }

  // --- Offline In-Browser DSP Master Fallback (for static GitHub Pages mode) ---
  async renderOfflineMaster(isVip = false) {
    if (!this.audioBuffer) {
      throw new Error('No audio track loaded.');
    }
    const sr = this.audioBuffer.sampleRate;
    const len = this.audioBuffer.length;
    const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const off = new OfflineCtx(2, len, sr);

    const src = off.createBufferSource();
    src.buffer = this.audioBuffer;

    const p = this.params;
    const preset = STUDIO_PRESETS[p.preset] || STUDIO_PRESETS.studio_u87;

    // 85 Hz HPF rumble cut
    const hpf = off.createBiquadFilter();
    hpf.type = 'highpass';
    hpf.frequency.value = 82 + p.noise_clean * 18;
    hpf.Q.value = 0.707;

    // 310 Hz boxy mud dip
    const mud = off.createBiquadFilter();
    mud.type = 'peaking';
    mud.frequency.value = 310;
    mud.Q.value = 1.6;
    mud.gain.value = -2.0 - p.noise_clean * 3.0;

    // Warmth low-shelf
    const warmth = off.createBiquadFilter();
    warmth.type = 'lowshelf';
    warmth.frequency.value = 195;
    warmth.gain.value = (p.warmth - 0.3) * 6.5 + (isVip ? preset.eq.warmthAdd : 0);

    // Presence peak (VIP)
    const presence = off.createBiquadFilter();
    presence.type = 'peaking';
    presence.frequency.value = preset.eq.presenceFreq;
    presence.Q.value = 1.1;
    presence.gain.value = isVip ? preset.eq.presenceGain * (0.65 + p.clarity * 0.6) : 0;

    // Air high-shelf
    const air = off.createBiquadFilter();
    air.type = 'highshelf';
    air.frequency.value = 6200;
    air.gain.value = (p.clarity - 0.3) * 6.0 + (isVip ? preset.eq.airGain : 0);

    // Dynamic leveling compressor
    const comp = off.createDynamicsCompressor();
    if (isVip) {
      comp.threshold.value = preset.comp.threshold;
      comp.knee.value = preset.comp.knee;
      comp.ratio.value = preset.comp.ratio;
      comp.attack.value = preset.comp.attack;
      comp.release.value = preset.comp.release;
    } else {
      comp.threshold.value = -20;
      comp.knee.value = 18;
      comp.ratio.value = 2.8;
      comp.attack.value = 0.012;
      comp.release.value = 0.16;
    }

    src.connect(hpf);
    hpf.connect(mud);
    mud.connect(warmth);
    warmth.connect(presence);
    presence.connect(air);

    let chainOut = air;
    if (isVip && p.tube) {
      const shaper = off.createWaveShaper();
      shaper.curve = buildTubeCurve(preset.tubeDrive, 2048);
      shaper.oversample = '2x';
      chainOut.connect(shaper);
      chainOut = shaper;
    }

    chainOut.connect(comp);

    const dryGain = off.createGain();
    dryGain.gain.value = isVip ? preset.makeup : 1.08;
    comp.connect(dryGain);

    const limiter = off.createDynamicsCompressor();
    limiter.threshold.value = -1.2;
    limiter.knee.value = 3;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.08;
    dryGain.connect(limiter);

    if (isVip && p.doubler) {
      const dL = off.createDelay(0.05);
      dL.delayTime.value = 0.014;
      const dR = off.createDelay(0.05);
      dR.delayTime.value = 0.021;
      const panL = off.createStereoPanner();
      panL.pan.value = -0.78;
      const panR = off.createStereoPanner();
      panR.pan.value = 0.78;
      const dblGain = off.createGain();
      dblGain.gain.value = 0.18;

      comp.connect(dL);
      dL.connect(panL);
      panL.connect(dblGain);
      comp.connect(dR);
      dR.connect(panR);
      panR.connect(dblGain);
      dblGain.connect(limiter);
    }

    if (isVip && p.room > 0.01) {
      const conv = off.createConvolver();
      conv.buffer = buildImpulseResponse(off, {
        ...preset.reverb,
        seed: 1337 + p.preset.length * 97,
      });
      const wet = off.createGain();
      wet.gain.value = Math.min(0.65, preset.reverb.baseWet * (0.4 + p.room * 1.45));
      comp.connect(conv);
      conv.connect(wet);
      wet.connect(limiter);
    } else if (!isVip && p.room > 0.05) {
      const conv = off.createConvolver();
      conv.buffer = buildImpulseResponse(off, {
        duration: 0.42,
        decay: 4.5,
        preDelay: 0.005,
        damp: 0.6,
        width: 0.4,
        seed: 909,
      });
      const wet = off.createGain();
      wet.gain.value = p.room * 0.12;
      comp.connect(conv);
      conv.connect(wet);
      wet.connect(limiter);
    }

    limiter.connect(off.destination);
    src.start(0);

    const rendered = await off.startRendering();
    return isVip ? encodeWav24Stereo(rendered) : encodeWav16(rendered);
  }

  _emitState() {
    if (this.onStateChange) {
      this.onStateChange({
        isPlaying: this.isPlaying,
        currentTime: this.currentTime,
        duration: this.duration,
        mode: this.mode,
      });
    }
  }
}
