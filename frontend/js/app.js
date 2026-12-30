/**
 * VelvetMic — Main Console Controller
 * Wires DOM controls, sample loading, drag-and-drop, mic capture,
 * live A/B/C monitoring, synced video preview/export, DSP controls & toasts.
 */

import { VocalAudioEngine, DEFAULT_PARAMS, STUDIO_PRESETS } from './audio-engine.js?v=2';
import { StudioVisualizer } from './visualizer.js?v=2';
import { CheckoutManager } from './checkout.js?v=2';

const VIDEO_EXT_RE = /\.(mp4|webm)$/i;

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const m = String(Math.floor(total / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function sanitizeBaseName(name) {
  return (name || 'velvetmic-take')
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'velvetmic-take';
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

class VelvetMicApp {
  constructor() {
    this.engine = new VocalAudioEngine();
    this.currentTitle = 'No take loaded';
    this.currentSampleId = null;
    this.currentVideoUrl = null;
    this.currentVideoName = null;
    this.samples = [];
    this.isScrubbing = false;

    this.els = {
      sampleList: document.getElementById('sampleList'),
      sampleCountTag: document.getElementById('sampleCountTag'),
      dropzone: document.getElementById('dropzone'),
      fileInput: document.getElementById('fileInput'),
      recordBtn: document.getElementById('recordBtn'),
      recordLed: document.getElementById('recordLed'),
      recordBtnLabel: document.getElementById('recordBtnLabel'),
      recordTimer: document.getElementById('recordTimer'),

      activeTrackName: document.getElementById('activeTrackName'),
      activeTrackSpec: document.getElementById('activeTrackSpec'),
      activeTrackFlaw: document.getElementById('activeTrackFlaw'),
      peakMeterReadout: document.getElementById('peakMeterReadout'),
      busStateReadout: document.getElementById('busStateReadout'),

      visualStage: document.getElementById('visualStage'),
      videoPreview: document.getElementById('videoPreview'),
      videoFileMeta: document.getElementById('videoFileMeta'),
      clearVideoBtn: document.getElementById('clearVideoBtn'),
      spectrumCanvas: document.getElementById('spectrumCanvas'),
      waveformCanvas: document.getElementById('waveformCanvas'),
      canvasModeTag: document.getElementById('canvasModeTag'),

      playPauseBtn: document.getElementById('playPauseBtn'),
      playIcon: document.getElementById('playIcon'),
      pauseIcon: document.getElementById('pauseIcon'),
      playPauseLabel: document.getElementById('playPauseLabel'),
      stopBtn: document.getElementById('stopBtn'),
      loopBtn: document.getElementById('loopBtn'),
      currentTimeLabel: document.getElementById('currentTimeLabel'),
      totalTimeLabel: document.getElementById('totalTimeLabel'),
      scrubTrack: document.getElementById('scrubTrack'),
      scrubFill: document.getElementById('scrubFill'),
      scrubThumb: document.getElementById('scrubThumb'),

      abcBtns: Array.from(document.querySelectorAll('.abc-btn')),

      noiseCleanSlider: document.getElementById('noiseCleanSlider'),
      noiseCleanVal: document.getElementById('noiseCleanVal'),
      warmthSlider: document.getElementById('warmthSlider'),
      warmthVal: document.getElementById('warmthVal'),
      claritySlider: document.getElementById('claritySlider'),
      clarityVal: document.getElementById('clarityVal'),
      roomSlider: document.getElementById('roomSlider'),
      roomVal: document.getElementById('roomVal'),
      pitchPolishSlider: document.getElementById('pitchPolishSlider'),
      pitchPolishVal: document.getElementById('pitchPolishVal'),
      resetCleanBtn: document.getElementById('resetCleanBtn'),

      presetBtns: Array.from(document.querySelectorAll('.preset-btn')),
      activePresetLabel: document.getElementById('activePresetLabel'),
      tubeToggle: document.getElementById('tubeToggle'),
      doublerToggle: document.getElementById('doublerToggle'),

      exportFreeBtn: document.getElementById('exportFreeBtn'),
      exportVipBtn: document.getElementById('exportVipBtn'),
      exportVideoBtn: document.getElementById('exportVideoBtn'),
      exportVideoBtnLabel: document.getElementById('exportVideoBtnLabel'),

      toastContainer: document.getElementById('toastContainer'),
    };

    this.checkout = new CheckoutManager({
      onToast: (msg, type) => this.showToast(msg, type),
      onPassChange: () => {},
    });

    this.engine.attachVideoElement(this.els.videoPreview);
    this.engine.onStateChange = () => this._syncTransportUi();

    this.visualizer = new StudioVisualizer({
      spectrumCanvas: this.els.spectrumCanvas,
      waveformCanvas: this.els.waveformCanvas,
      engine: this.engine,
      onMeter: ({ peakDb }) => this._updatePeakReadout(peakDb),
    });
  }

  async init() {
    this._bindControls();
    this._syncAllSliders();
    this._syncModeUi(this.engine.mode);
    this.visualizer.start();

    window.setInterval(() => this._updateScrubUi(), 60);

    await Promise.all([
      this.checkout.init(),
      this.loadSamples(),
    ]);
  }

  _bindControls() {
    // Drag & drop + file picker
    const dz = this.els.dropzone;
    dz.addEventListener('click', () => this.els.fileInput.click());
    dz.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.els.fileInput.click();
      }
    });
    this.els.fileInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) this.handleFileImport(file);
      e.target.value = '';
    });

    ['dragenter', 'dragover'].forEach((evt) => {
      dz.addEventListener(evt, (e) => {
        e.preventDefault();
        dz.classList.add('is-dragover');
      });
    });
    ['dragleave', 'drop'].forEach((evt) => {
      dz.addEventListener(evt, (e) => {
        e.preventDefault();
        dz.classList.remove('is-dragover');
      });
    });
    dz.addEventListener('drop', (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (file) this.handleFileImport(file);
    });

    // Clear video preview
    this.els.clearVideoBtn.addEventListener('click', () => this._clearVideoPreview());

    // Live Mic Recording
    this.els.recordBtn.addEventListener('click', () => this.toggleRecording());

    // Transport
    this.els.playPauseBtn.addEventListener('click', () => this.togglePlayPause());
    this.els.stopBtn.addEventListener('click', () => this.engine.stop());
    this.els.loopBtn.addEventListener('click', () => {
      const next = !this.engine.loop;
      this.engine.setLoop(next);
      this.els.loopBtn.classList.toggle('is-active', next);
      this.els.loopBtn.setAttribute('aria-pressed', String(next));
    });

    // Scrub bar pointer drag
    const scrub = this.els.scrubTrack;
    const seekFromPointer = (clientX) => {
      if (!this.engine.duration) return;
      const rect = scrub.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      this.engine.seek(ratio * this.engine.duration);
      this._updateScrubUi();
    };
    scrub.addEventListener('pointerdown', (e) => {
      if (!this.engine.duration) return;
      this.isScrubbing = true;
      scrub.setPointerCapture(e.pointerId);
      seekFromPointer(e.clientX);
    });
    scrub.addEventListener('pointermove', (e) => {
      if (this.isScrubbing) seekFromPointer(e.clientX);
    });
    scrub.addEventListener('pointerup', (e) => {
      this.isScrubbing = false;
      try { scrub.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    });
    scrub.addEventListener('keydown', (e) => {
      if (!this.engine.duration) return;
      if (e.key === 'ArrowRight') this.engine.seek(this.engine.currentTime + 2);
      if (e.key === 'ArrowLeft') this.engine.seek(this.engine.currentTime - 2);
    });

    // A/B/C Switch
    this.els.abcBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode;
        this.setListeningMode(mode);
      });
    });

    // Keyboard shortcuts (1/2/3 & Space)
    document.addEventListener('keydown', (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space' && this.engine.duration > 0) {
        e.preventDefault();
        this.togglePlayPause();
      } else if (e.key === '1') {
        this.setListeningMode('raw');
      } else if (e.key === '2') {
        this.setListeningMode('clean');
      } else if (e.key === '3') {
        this.setListeningMode('vip');
      }
    });

    // Sliders
    this._wireSlider(this.els.noiseCleanSlider, this.els.noiseCleanVal, 'noise_clean');
    this._wireSlider(this.els.warmthSlider, this.els.warmthVal, 'warmth');
    this._wireSlider(this.els.claritySlider, this.els.clarityVal, 'clarity');
    this._wireSlider(this.els.roomSlider, this.els.roomVal, 'room');
    this._wireSlider(this.els.pitchPolishSlider, this.els.pitchPolishVal, 'pitch_polish');

    this.els.resetCleanBtn.addEventListener('click', () => {
      this.engine.updateParams({
        noise_clean: DEFAULT_PARAMS.noise_clean,
        warmth: DEFAULT_PARAMS.warmth,
        clarity: DEFAULT_PARAMS.clarity,
        room: DEFAULT_PARAMS.room,
      });
      this._syncAllSliders();
      this.showToast('Clean panel reset to studio defaults.', 'info');
    });

    // Studio Presets
    this.els.presetBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.selectPreset(btn.dataset.preset, true);
      });
    });

    // Hardware Toggles
    this._wireToggle(this.els.tubeToggle, 'tube');
    this._wireToggle(this.els.doublerToggle, 'doubler');

    // Export Buttons
    this.els.exportFreeBtn.addEventListener('click', () => this.exportFreeWav());
    this.els.exportVipBtn.addEventListener('click', () => this.exportVipWav());
    this.els.exportVideoBtn.addEventListener('click', () => this.exportStudioVideo());
  }

  _wireSlider(input, readout, key) {
    const update = () => {
      const val = Number(input.value);
      const pct = Math.round(val * 100);
      input.style.setProperty('--pct', `${pct}%`);
      readout.textContent = `${pct}%`;
      this.engine.updateParams({ [key]: val });
    };
    input.addEventListener('input', update);
  }

  _syncAllSliders() {
    const p = this.engine.params;
    const pairs = [
      [this.els.noiseCleanSlider, this.els.noiseCleanVal, p.noise_clean],
      [this.els.warmthSlider, this.els.warmthVal, p.warmth],
      [this.els.claritySlider, this.els.clarityVal, p.clarity],
      [this.els.roomSlider, this.els.roomVal, p.room],
      [this.els.pitchPolishSlider, this.els.pitchPolishVal, p.pitch_polish],
    ];
    for (const [input, readout, val] of pairs) {
      input.value = String(val);
      const pct = Math.round(val * 100);
      input.style.setProperty('--pct', `${pct}%`);
      readout.textContent = `${pct}%`;
    }
  }

  _wireToggle(el, key) {
    const flip = () => {
      const next = !this.engine.params[key];
      this.engine.updateParams({ [key]: next });
      el.classList.toggle('is-on', next);
      el.setAttribute('aria-checked', String(next));
    };
    el.addEventListener('click', flip);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        flip();
      }
    });
  }

  selectPreset(presetId, switchToVip = false) {
    if (!STUDIO_PRESETS[presetId]) return;
    this.engine.updateParams({ preset: presetId });
    this.els.activePresetLabel.textContent = presetId;

    this.els.presetBtns.forEach((btn) => {
      const active = btn.dataset.preset === presetId;
      btn.classList.toggle('is-active', active);
      const led = btn.querySelector('.led');
      if (led) led.className = active ? 'led led--amber' : 'led';
    });

    if (switchToVip && this.engine.mode !== 'vip') {
      this.setListeningMode('vip');
    }
  }

  setListeningMode(mode) {
    this.engine.setMode(mode);
    this._syncModeUi(mode);
  }

  _syncModeUi(mode) {
    this.els.abcBtns.forEach((btn) => {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
    });

    const tag = this.els.canvasModeTag;
    if (mode === 'raw') {
      tag.textContent = 'A · Raw Original';
      tag.className = 'canvas-mode-tag';
    } else if (mode === 'clean') {
      tag.textContent = 'B · Free Clean ($0)';
      tag.className = 'canvas-mode-tag mode-clean';
    } else {
      tag.textContent = 'C · VIP Preview';
      tag.className = 'canvas-mode-tag mode-vip';
    }
  }

  async loadSamples() {
    try {
      let res = await fetch('./api/samples').catch(() => null);
      if (!res || !res.ok) {
        res = await fetch('./samples/manifest.json');
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const rawList = Array.isArray(data.samples) ? data.samples : [];
      const list = rawList.map((s) => ({
        ...s,
        url: typeof s.url === 'string' && s.url.startsWith('/samples/') ? `.${s.url}` : s.url,
      }));
      this.samples = list;
      this.els.sampleCountTag.textContent = `${list.length} takes ready`;

      if (!list.length) {
        this.els.sampleList.innerHTML = '<div class="sample-skeleton">No demo samples found</div>';
        return;
      }

      this.els.sampleList.innerHTML = list
        .map(
          (s, idx) => `
          <button type="button" class="sample-card" data-sample-id="${escapeHtml(s.id)}">
            <span class="sample-card-top">
              <span class="sample-index">TAKE 0${idx + 1}</span>
              <span class="sample-dur">${escapeHtml(formatTime(Number(s.duration) || 0))}</span>
            </span>
            <span class="sample-title">${escapeHtml(s.title)}</span>
            <span class="sample-sub">${escapeHtml(s.subtitle || s.flaw || '')}</span>
          </button>`
        )
        .join('');

      this.els.sampleList.querySelectorAll('.sample-card').forEach((card) => {
        card.addEventListener('click', () => {
          const sample = this.samples.find((item) => item.id === card.dataset.sampleId);
          if (sample) this.loadSampleTrack(sample, true);
        });
      });

      // Auto-load the first sample so Play works on the very first click
      await this.loadSampleTrack(list[0], false);
    } catch (err) {
      this.els.sampleCountTag.textContent = 'Offline';
      this.els.sampleList.innerHTML = '<div class="sample-skeleton">Sample API unavailable</div>';
      this.showToast(`Could not load demo takes: ${err.message}`, 'error');
    }
  }

  async loadSampleTrack(sample, autoPlay = false) {
    try {
      this._clearVideoPreview();
      this.currentSampleId = sample.id;
      this._highlightSample(sample.id);
      this.els.activeTrackName.textContent = `Loading ${sample.title}…`;

      const meta = await this.engine.loadUrl(sample.url);
      this.currentTitle = sample.title;
      this._updateTrackMeta(sample.title, meta, sample.flaw || '');

      if (sample.suggested_preset && STUDIO_PRESETS[sample.suggested_preset]) {
        this.selectPreset(sample.suggested_preset, false);
      }

      if (autoPlay) {
        await this.engine.play(0);
      } else {
        this._syncTransportUi();
      }
    } catch (err) {
      this.showToast(`Failed to load "${sample.title}": ${err.message}`, 'error');
    }
  }

  _highlightSample(id) {
    this.els.sampleList.querySelectorAll('.sample-card').forEach((card) => {
      card.classList.toggle('is-selected', card.dataset.sampleId === id);
    });
  }

  async handleFileImport(file) {
    const isVideo = file.type.startsWith('video/') || VIDEO_EXT_RE.test(file.name);
    this.showToast(`Decoding ${file.name}…`, 'info');

    try {
      const meta = await this.engine.loadFile(file);
      this.currentSampleId = null;
      this._highlightSample(null);
      this.currentTitle = file.name;

      if (isVideo) {
        this._setVideoPreview(file);
      } else {
        this._clearVideoPreview();
      }

      this._updateTrackMeta(file.name, meta, isVideo ? 'VIDEO + VOCAL' : 'UPLOADED TAKE');
      this.showToast(`Loaded "${file.name}" (${formatTime(meta.duration)})`, 'success');
      this._syncTransportUi();
    } catch (err) {
      this.showToast(`Could not decode "${file.name}": ${err.message}`, 'error');
    }
  }

  _setVideoPreview(file) {
    this._clearVideoPreview();
    const url = URL.createObjectURL(file);
    this.currentVideoUrl = url;
    this.currentVideoName = file.name;

    this.els.videoPreview.src = url;
    this.els.videoPreview.muted = true;
    this.els.videoPreview.load();
    this.els.videoFileMeta.textContent = file.name;

    this.els.visualStage.classList.add('has-video');
    this.els.exportVideoBtn.classList.remove('hidden');
    window.setTimeout(() => this.visualizer.resize(), 60);
  }

  _clearVideoPreview() {
    if (this.currentVideoUrl) {
      this.els.videoPreview.pause();
      this.els.videoPreview.removeAttribute('src');
      this.els.videoPreview.load();
      URL.revokeObjectURL(this.currentVideoUrl);
      this.currentVideoUrl = null;
      this.currentVideoName = null;
    }
    this.els.visualStage.classList.remove('has-video');
    this.els.exportVideoBtn.classList.add('hidden');
    window.setTimeout(() => this.visualizer.resize(), 60);
  }

  async toggleRecording() {
    if (this.engine.isRecording) {
      try {
        this.els.recordBtn.disabled = true;
        const meta = await this.engine.stopMicRecording();
        this._clearVideoPreview();
        this.currentSampleId = null;
        this._highlightSample(null);
        this.currentTitle = 'Live Mic Take';
        this._updateTrackMeta('Live Mic Take', meta, 'LIVE MIC');
        this.showToast(`Recorded ${formatTime(meta.duration)} from mic! Press Play to compare A/B/C.`, 'success');
      } catch (err) {
        this.showToast(`Recording error: ${err.message}`, 'error');
      } finally {
        this.els.recordBtn.disabled = false;
        this.els.recordBtn.classList.remove('is-recording');
        this.els.recordLed.className = 'led';
        this.els.recordBtnLabel.textContent = 'Record Mic';
        this.els.recordTimer.textContent = '00:00 · Ready';
        this._syncTransportUi();
      }
      return;
    }

    try {
      await this.engine.startMicRecording((elapsed) => {
        this.els.recordTimer.textContent = `${formatTime(elapsed)} · Recording`;
      });
      this.els.recordBtn.classList.add('is-recording');
      this.els.recordLed.className = 'led led--red led--pulse';
      this.els.recordBtnLabel.textContent = 'Stop Recording';
      this.showToast('Recording live microphone — sing or speak close to the mic!', 'info');
    } catch (err) {
      this.showToast(`Mic access denied or failed: ${err.message}`, 'error');
    }
  }

  async togglePlayPause() {
    if (!this.engine.duration) return;
    try {
      if (this.engine.isPlaying) {
        this.engine.pause();
      } else {
        await this.engine.play();
      }
    } catch (err) {
      this.showToast(`Playback failed: ${err.message}`, 'error');
    }
  }

  _updateTrackMeta(name, meta, flawLabel) {
    this.els.activeTrackName.textContent = name;
    const khz = (meta.sampleRate / 1000).toFixed(1);
    const ch = meta.channels === 1 ? 'MONO' : `${meta.channels}CH`;
    this.els.activeTrackSpec.textContent = `${khz} kHz · ${ch} · ${formatTime(meta.duration)}`;
    this.els.totalTimeLabel.textContent = formatTime(meta.duration);

    if (flawLabel) {
      this.els.activeTrackFlaw.textContent = flawLabel;
      this.els.activeTrackFlaw.classList.remove('hidden');
    } else {
      this.els.activeTrackFlaw.classList.add('hidden');
    }
  }

  _syncTransportUi() {
    const hasAudio = this.engine.duration > 0;
    const playing = this.engine.isPlaying;

    this.els.playPauseBtn.disabled = !hasAudio;
    this.els.stopBtn.disabled = !hasAudio;
    this.els.playPauseBtn.classList.toggle('is-playing', playing);
    this.els.playIcon.classList.toggle('hidden', playing);
    this.els.pauseIcon.classList.toggle('hidden', !playing);
    this.els.playPauseLabel.textContent = playing ? 'Pause' : 'Play';
    this.els.busStateReadout.textContent = playing ? 'PLAY' : hasAudio ? 'READY' : 'IDLE';
    this.els.totalTimeLabel.textContent = formatTime(this.engine.duration);
    this._updateScrubUi();
  }

  _updateScrubUi() {
    if (this.isScrubbing) return;
    const dur = this.engine.duration;
    const cur = this.engine.currentTime;
    const pct = dur > 0 ? Math.max(0, Math.min(100, (cur / dur) * 100)) : 0;

    this.els.currentTimeLabel.textContent = formatTime(cur);
    this.els.scrubFill.style.width = `${pct}%`;
    this.els.scrubThumb.style.left = `${pct}%`;
    this.els.scrubTrack.setAttribute('aria-valuenow', String(Math.round(pct)));
  }

  _updatePeakReadout(peakDb) {
    if (!Number.isFinite(peakDb)) {
      this.els.peakMeterReadout.textContent = '-∞ dB';
      this.els.peakMeterReadout.style.color = '';
      return;
    }
    this.els.peakMeterReadout.textContent = `${peakDb >= 0 ? '+' : ''}${peakDb.toFixed(1)} dB`;
    if (peakDb > -1.0) {
      this.els.peakMeterReadout.style.color = '#ef4444';
    } else if (peakDb > -6.0) {
      this.els.peakMeterReadout.style.color = '#fbbf24';
    } else {
      this.els.peakMeterReadout.style.color = '#34d399';
    }
  }

  _buildQueryParams(includeVip = false) {
    const p = this.engine.params;
    const qs = new URLSearchParams({
      noise_clean: p.noise_clean.toFixed(2),
      warmth: p.warmth.toFixed(2),
      clarity: p.clarity.toFixed(2),
    });
    if (includeVip) {
      qs.set('room', p.room.toFixed(2));
      qs.set('pitch_polish', p.pitch_polish.toFixed(2));
      qs.set('preset', p.preset);
      qs.set('tube', p.tube ? '1' : '0');
      qs.set('doubler', p.doubler ? '1' : '0');
    }
    return qs;
  }

  async exportFreeWav() {
    if (!this.engine.audioBuffer) {
      this.showToast('Load or record a vocal take first.', 'error');
      return;
    }

    const btn = this.els.exportFreeBtn;
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="btn-spinner"></span><span>Mastering Clean WAV…</span>';

    try {
      const wavBlob = this.engine.getWavBlob16();
      const qs = this._buildQueryParams(false);
      let res = null;
      try {
        res = await fetch(`./api/denoise?${qs.toString()}`, {
          method: 'POST',
          headers: { 'Content-Type': 'audio/wav' },
          body: wavBlob,
        });
      } catch {
        res = null;
      }

      let outBlob;
      let modeTag = '';
      if (!res || res.status === 404 || res.status === 405) {
        outBlob = await this.engine.renderOfflineMaster(false);
        modeTag = ' (in-browser DSP)';
      } else if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(errText || `Server returned ${res.status}`);
      } else {
        outBlob = await res.blob();
      }

      const outName = `${sanitizeBaseName(this.currentTitle)}-clean-16bit.wav`;
      triggerDownload(outBlob, outName);
      this.showToast(`Downloaded free clean master${modeTag}: ${outName}`, 'success');
    } catch (err) {
      this.showToast(`Clean WAV export failed: ${err.message}`, 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }

  async exportVipWav() {
    if (!this.engine.audioBuffer) {
      this.showToast('Load or record a vocal take first.', 'error');
      return;
    }

    // Check active pass status first
    const valid = this.checkout.token ? await this.checkout.verifyPass() : false;
    if (!valid) {
      this.checkout.openCheckout(() => this.exportVipWav());
      return;
    }

    const btn = this.els.exportVipBtn;
    const labelEl = document.getElementById('exportVipBtnLabel');
    const prevLabel = labelEl ? labelEl.textContent : '';
    const iconSvg = btn.querySelector('svg');
    const spinner = document.createElement('span');
    spinner.className = 'btn-spinner';
    btn.disabled = true;
    if (iconSvg) iconSvg.classList.add('hidden');
    btn.insertBefore(spinner, labelEl || btn.firstChild);
    if (labelEl) labelEl.textContent = 'Rendering 24-Bit Studio Master…';

    try {
      const wavBlob = this.engine.getWavBlob16();
      const qs = this._buildQueryParams(true);
      let res = null;
      try {
        res = await fetch(`./api/vip-master?${qs.toString()}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'audio/wav',
            'X-VIP-Token': this.checkout.token,
          },
          body: wavBlob,
        });
      } catch {
        res = null;
      }

      if (res && res.status === 402) {
        const errJson = await res.json().catch(() => ({}));
        this.checkout.clearToken();
        this.showToast(errJson.message || 'Active 24h VIP pass required for 24-bit exports.', 'vip');
        this.checkout.openCheckout(() => this.exportVipWav());
        return;
      }

      let outBlob;
      let modeTag = '';
      if (!res || res.status === 404 || res.status === 405) {
        outBlob = await this.engine.renderOfflineMaster(true);
        if (typeof this.checkout.recordLocalExport === 'function') {
          this.checkout.recordLocalExport();
        }
        modeTag = ' (24-bit browser engine)';
      } else if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(errText || `Server returned ${res.status}`);
      } else {
        outBlob = await res.blob();
      }

      const outName = `${sanitizeBaseName(this.currentTitle)}-${this.engine.params.preset}-24bit.wav`;
      triggerDownload(outBlob, outName);
      this.showToast(`Downloaded 24-bit VIP master${modeTag}: ${outName}`, 'vip');
      // Refresh export count silently
      this.checkout.verifyPass();
    } catch (err) {
      this.showToast(`VIP export failed: ${err.message}`, 'error');
    } finally {
      spinner.remove();
      if (iconSvg) iconSvg.classList.remove('hidden');
      if (labelEl) {
        labelEl.textContent = this.checkout.isActive
          ? 'Download 24-Bit Studio Master WAV'
          : prevLabel || 'Unlock $1 Pass & Export 24-Bit WAV';
      }
      btn.disabled = false;
    }
  }

  async exportStudioVideo() {
    if (!this.currentVideoUrl) {
      this.showToast('Import an .mp4 or .webm video file first.', 'error');
      return;
    }

    const valid = this.checkout.token ? await this.checkout.verifyPass() : false;
    if (!valid) {
      this.checkout.openCheckout(() => this.exportStudioVideo());
      return;
    }

    const btn = this.els.exportVideoBtn;
    const labelEl = this.els.exportVideoBtnLabel;
    const iconSvg = btn.querySelector('svg');
    const spinner = document.createElement('span');
    spinner.className = 'btn-spinner';
    btn.disabled = true;
    if (iconSvg) iconSvg.classList.add('hidden');
    btn.insertBefore(spinner, labelEl || btn.firstChild);
    labelEl.textContent = 'Muxing Studio Video… 0%';

    try {
      this.showToast('Recording synced studio video in real time… please keep tab focused.', 'info');
      const webmBlob = await this.engine.exportStudioVideo({
        onProgress: (p) => {
          labelEl.textContent = `Muxing Studio Video… ${Math.round(p * 100)}%`;
        },
      });
      const outName = `${sanitizeBaseName(this.currentVideoName || this.currentTitle)}-velvetmic-studio.webm`;
      triggerDownload(webmBlob, outName);
      this.showToast(`Downloaded Studio Video: ${outName}`, 'vip');
    } catch (err) {
      this.showToast(`Video export failed: ${err.message}`, 'error');
    } finally {
      spinner.remove();
      if (iconSvg) iconSvg.classList.remove('hidden');
      labelEl.textContent = 'Download Studio Video (.webm)';
      btn.disabled = false;
    }
  }

  showToast(message, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast toast--${type}`;
    el.setAttribute('role', 'status');
    el.textContent = message;
    this.els.toastContainer.appendChild(el);

    window.setTimeout(() => {
      el.classList.add('is-leaving');
      window.setTimeout(() => el.remove(), 220);
    }, 3800);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  const app = new VelvetMicApp();
  app.init().catch((err) => {
    console.error('VelvetMic initialization error:', err);
  });
});
