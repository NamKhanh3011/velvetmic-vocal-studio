/**
 * VelvetMic — 60fps Dual-Canvas FFT Spectrum + Oscilloscope Visualizer
 * Hardware RTA aesthetic with peak-hold caps and smooth idle grid glow.
 */

const MODE_PALETTES = {
  raw: {
    barTop: '#cbd5e1',
    barBottom: '#475569',
    peak: '#f8fafc',
    wave: '#94a3b8',
    waveGlow: 'rgba(148, 163, 184, 0.25)',
    grid: 'rgba(255, 255, 255, 0.045)',
  },
  clean: {
    barTop: '#34d399',
    barBottom: '#065f46',
    peak: '#a7f3d0',
    wave: '#10b981',
    waveGlow: 'rgba(16, 185, 129, 0.35)',
    grid: 'rgba(16, 185, 129, 0.075)',
  },
  vip: {
    barTop: '#fbbf24',
    barBottom: '#92400e',
    peak: '#fef3c7',
    wave: '#f59e0b',
    waveGlow: 'rgba(245, 158, 11, 0.38)',
    grid: 'rgba(245, 158, 11, 0.075)',
  },
};

export class StudioVisualizer {
  constructor({ spectrumCanvas, waveformCanvas, engine, onMeter }) {
    this.specCanvas = spectrumCanvas;
    this.waveCanvas = waveformCanvas;
    this.specCtx = spectrumCanvas.getContext('2d');
    this.waveCtx = waveformCanvas.getContext('2d');
    this.engine = engine;
    this.onMeter = onMeter;

    this.bandCount = 64;
    this.peaks = new Float32Array(this.bandCount);
    this.bars = new Float32Array(this.bandCount);

    this.rafId = null;
    this.phase = 0;
    this.lastMeterTs = 0;

    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this.resize();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const specRect = this.specCanvas.parentElement.getBoundingClientRect();
    this.specWidth = Math.max(100, Math.floor(specRect.width));
    this.specHeight = Math.max(60, Math.floor(specRect.height));
    this.specCanvas.width = this.specWidth * dpr;
    this.specCanvas.height = this.specHeight * dpr;
    this.specCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const waveRect = this.waveCanvas.parentElement.getBoundingClientRect();
    this.waveWidth = Math.max(100, Math.floor(waveRect.width));
    this.waveHeight = Math.max(40, Math.floor(waveRect.height));
    this.waveCanvas.width = this.waveWidth * dpr;
    this.waveCanvas.height = this.waveHeight * dpr;
    this.waveCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  start() {
    if (this.rafId !== null) return;
    const render = (ts) => {
      this._drawFrame(ts);
      this.rafId = requestAnimationFrame(render);
    };
    this.rafId = requestAnimationFrame(render);
  }

  stop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    window.removeEventListener('resize', this._onResize);
  }

  _drawFrame(ts) {
    this.phase += 0.022;
    const mode = this.engine.mode || 'vip';
    const palette = MODE_PALETTES[mode] || MODE_PALETTES.vip;
    const { fft, time, peakDb, rms } = this.engine.getAnalyserData();
    const active = this.engine.isPlaying && Boolean(fft);

    this._drawSpectrum(palette, fft, active);
    this._drawWaveform(palette, time, active);

    if (this.onMeter && ts - this.lastMeterTs > 65) {
      this.lastMeterTs = ts;
      this.onMeter({ peakDb: active ? peakDb : -Infinity, rms: active ? rms : 0 });
    }
  }

  _drawSpectrum(palette, fft, active) {
    const ctx = this.specCtx;
    const w = this.specWidth;
    const h = this.specHeight;

    ctx.clearRect(0, 0, w, h);

    // Subtle console grid lines
    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 1;
    const hLines = 4;
    for (let i = 1; i < hLines; i += 1) {
      const y = Math.round((h / hLines) * i) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    const vStep = w / 8;
    for (let i = 1; i < 8; i += 1) {
      const x = Math.round(vStep * i) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }

    const padX = 12;
    const usableW = Math.max(40, w - padX * 2);
    const slotW = usableW / this.bandCount;
    const barW = Math.max(2, slotW - 2.2);
    const baseY = h - 10;
    const maxBarH = h - 30;

    const grad = ctx.createLinearGradient(0, baseY - maxBarH, 0, baseY);
    grad.addColorStop(0, palette.barTop);
    grad.addColorStop(1, palette.barBottom);

    for (let i = 0; i < this.bandCount; i += 1) {
      let target = 0;
      if (active && fft) {
        // Log-spaced bin mapping for musical vocal spectrum (approx 55Hz - 16kHz)
        const f0 = Math.pow(i / this.bandCount, 1.85);
        const f1 = Math.pow((i + 1) / this.bandCount, 1.85);
        const binStart = Math.max(1, Math.floor(f0 * (fft.length * 0.62)));
        const binEnd = Math.max(binStart + 1, Math.floor(f1 * (fft.length * 0.62)));
        let sum = 0;
        let count = 0;
        for (let b = binStart; b < binEnd && b < fft.length; b += 1) {
          sum += fft[b];
          count += 1;
        }
        const raw = count > 0 ? sum / count / 255 : 0;
        // Slight visual tilt so upper vocal air bands read clearly
        target = Math.min(1, raw * (1 + (i / this.bandCount) * 0.35));
      } else {
        // Subtle idle studio breathing wave
        const waveA = Math.sin(this.phase + i * 0.21) * 0.5 + 0.5;
        const waveB = Math.sin(this.phase * 0.6 - i * 0.13) * 0.5 + 0.5;
        target = 0.03 + waveA * waveB * 0.055;
      }

      // Fast attack, smooth analog decay
      const prev = this.bars[i];
      this.bars[i] = target > prev ? prev + (target - prev) * 0.55 : prev * 0.86;

      // Peak-hold cap
      if (this.bars[i] >= this.peaks[i]) {
        this.peaks[i] = this.bars[i];
      } else {
        this.peaks[i] = Math.max(this.bars[i], this.peaks[i] - 0.0085);
      }

      const x = padX + i * slotW;
      const barH = Math.max(2, this.bars[i] * maxBarH);
      const y = baseY - barH;

      ctx.fillStyle = grad;
      ctx.globalAlpha = active ? 0.94 : 0.42;
      ctx.fillRect(x, y, barW, barH);

      // Peak cap LED bar
      const peakY = baseY - Math.max(2, this.peaks[i] * maxBarH) - 2;
      ctx.fillStyle = palette.peak;
      ctx.globalAlpha = active ? 0.92 : 0.28;
      ctx.fillRect(x, peakY, barW, 2);
    }

    ctx.globalAlpha = 1;
  }

  _drawWaveform(palette, time, active) {
    const ctx = this.waveCtx;
    const w = this.waveWidth;
    const h = this.waveHeight;
    const midY = h * 0.5;

    ctx.clearRect(0, 0, w, h);

    // Zero-crossing center line
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, Math.round(midY) + 0.5);
    ctx.lineTo(w, Math.round(midY) + 0.5);
    ctx.stroke();

    ctx.beginPath();
    ctx.lineWidth = active ? 2 : 1.3;
    ctx.strokeStyle = palette.wave;
    ctx.shadowColor = palette.waveGlow;
    ctx.shadowBlur = active ? 8 : 2;
    ctx.globalAlpha = active ? 0.96 : 0.5;

    if (active && time) {
      const step = Math.max(1, Math.floor(time.length / w));
      for (let x = 0; x < w; x += 1) {
        const idx = Math.min(time.length - 1, x * step);
        const sample = time[idx];
        const y = midY + sample * (h * 0.43);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    } else {
      for (let x = 0; x < w; x += 3) {
        const norm = x / w;
        const env = Math.sin(norm * Math.PI);
        const y = midY + Math.sin(norm * 20 + this.phase * 1.4) * env * 5.5;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    }

    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
  }
}
