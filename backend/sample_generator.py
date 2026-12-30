"""Pure-NumPy realistic vocal-formant demo sample generator for VelvetMic."""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any

import numpy as np

from .dsp_engine import encode_wav_16bit_mono

SR = 44100
PROJECT_ROOT = Path(__file__).resolve().parent.parent
SAMPLES_DIR = PROJECT_ROOT / "frontend" / "samples"

# Approximate sung/spoken vowel formants (F1, F2, F3) in Hz & bandwidths in Hz
VOWELS = {
    "A": ((730.0, 1090.0, 2440.0), (95.0, 120.0, 175.0)),
    "E": ((530.0, 1840.0, 2480.0), (85.0, 130.0, 180.0)),
    "I": ((310.0, 2260.0, 3000.0), (75.0, 140.0, 190.0)),
    "O": ((560.0, 860.0, 2410.0), (90.0, 115.0, 175.0)),
    "U": ((360.0, 890.0, 2250.0), (80.0, 115.0, 170.0)),
}

SAMPLE_METADATA: list[dict[str, Any]] = [
    {
        "id": "bedroom_indie",
        "title": "Bedroom Indie Vocal",
        "subtitle": "Warm acoustic take · Slightly flat notes, AC hum & room echo",
        "duration": 8.0,
        "flaw": "60/120Hz hum + hiss + 45ms slapback + ~30c flat pitch",
        "url": "/samples/bedroom_indie.wav",
        "suggested_preset": "studio_u87",
    },
    {
        "id": "voiceover_podcast",
        "title": "Coffee Shop Voiceover",
        "subtitle": "Speech cadence · Boxy room resonance & cafe chatter",
        "duration": 7.0,
        "flaw": "310Hz boxy mud + cafe chatter + broadband hiss",
        "url": "/samples/voiceover_podcast.wav",
        "suggested_preset": "radio_voice",
    },
    {
        "id": "soul_hook",
        "title": "Late-Night Soul Hook",
        "subtitle": "Dry R&B pentatonic lead · Needs pitch polish & lush space",
        "duration": 8.0,
        "flaw": "Dry untreated mic + slightly off-pitch held bends",
        "url": "/samples/soul_hook.wav",
        "suggested_preset": "dream_pop",
    },
]


def _midi_to_hz(midi: float) -> float:
    return 440.0 * (2.0 ** ((midi - 69.0) / 12.0))


def _glottal_source(f0_curve: np.ndarray, n_harmonics: int = 24, breath_rng: np.random.Generator | None = None) -> np.ndarray:
    """Band-limited rich glottal excitation via additive harmonic synthesis."""
    phase = 2.0 * math.pi * np.cumsum(f0_curve) / SR
    sig = np.zeros_like(phase)
    # Soft glottal spectral tilt (approx -7.5 dB/octave)
    for k in range(1, n_harmonics + 1):
        amp = 1.0 / (k ** 1.22)
        sig += amp * np.sin(k * phase)
    if breath_rng is not None:
        sig += 0.06 * breath_rng.standard_normal(len(phase))
    sig /= np.max(np.abs(sig)) + 1e-9
    return sig


def _apply_vowel_formants_stft(
    source: np.ndarray,
    f1_curve: np.ndarray,
    f2_curve: np.ndarray,
    f3_curve: np.ndarray,
    bw1: float = 92.0,
    bw2: float = 128.0,
    bw3: float = 185.0,
) -> np.ndarray:
    """Fast STFT-domain 3-formant vocal tract filter with smooth vowel morphing."""
    n = len(source)
    n_fft = 1024
    hop = 256
    window = np.hanning(n_fft).astype(np.float64)
    padded = np.pad(source, (n_fft // 2, n_fft), mode="constant")
    n_frames = 1 + max(0, (len(padded) - n_fft) // hop)
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / SR)

    # Sample formant trajectories at frame centers
    centers = np.clip((np.arange(n_frames) * hop), 0, n - 1)
    f1 = f1_curve[centers][:, None]
    f2 = f2_curve[centers][:, None]
    f3 = f3_curve[centers][:, None]
    f = freqs[None, :]

    # Resonant Lorentzian formant peaks
    h1 = 1.0 / (1.0 + ((f - f1) / bw1) ** 2)
    h2 = 0.72 / (1.0 + ((f - f2) / bw2) ** 2)
    h3 = 0.36 / (1.0 + ((f - f3) / bw3) ** 2)
    h_air = 0.14 * np.exp(-0.5 * ((f - 3600.0) / 1400.0) ** 2)
    resp = 0.08 + h1 + h2 + h3 + h_air

    idx = np.arange(n_fft)[None, :] + (np.arange(n_frames) * hop)[:, None]
    frames = padded[idx] * window[None, :]
    spec = np.fft.rfft(frames, n=n_fft, axis=1) * resp
    out_frames = np.fft.irfft(spec, n=n_fft, axis=1) * window[None, :]

    out_len = (n_frames - 1) * hop + n_fft
    y = np.zeros(out_len, dtype=np.float64)
    w_sum = np.zeros(out_len, dtype=np.float64)
    w2 = window * window
    for i in range(n_frames):
        s = i * hop
        y[s : s + n_fft] += out_frames[i]
        w_sum[s : s + n_fft] += w2
    mask = w_sum > 1e-8
    y[mask] /= w_sum[mask]
    return y[n_fft // 2 : n_fft // 2 + n]


def _render_vocal_events(
    duration: float,
    events: list[tuple[float, float, float, float, str, float]],
    vibrato_hz: float,
    vibrato_cents: float,
    seed: int,
) -> np.ndarray:
    """Render melody/speech events: (start, end, midi_start, midi_end, vowel, gain)."""
    n = int(round(duration * SR))
    rng = np.random.default_rng(seed)

    f0_curve = np.full(n, _midi_to_hz(events[0][2]), dtype=np.float64)
    env = np.zeros(n, dtype=np.float64)
    f1_c = np.full(n, VOWELS["A"][0][0], dtype=np.float64)
    f2_c = np.full(n, VOWELS["A"][0][1], dtype=np.float64)
    f3_c = np.full(n, VOWELS["A"][0][2], dtype=np.float64)

    for start_s, end_s, m0, m1, vowel, gain in events:
        i0 = max(0, int(round(start_s * SR)))
        i1 = min(n, int(round(end_s * SR)))
        if i1 <= i0 + 16:
            continue
        seg_n = i1 - i0
        t_local = np.linspace(0.0, 1.0, seg_n)
        t_sec = np.arange(seg_n, dtype=np.float64) / SR

        midi_seg = m0 + (m1 - m0) * t_local
        # Smooth vibrato builds up naturally after onset
        vib_ramp = np.clip((t_sec - 0.14) / 0.25, 0.0, 1.0)
        vib = (vibrato_cents / 100.0) * vib_ramp * np.sin(2.0 * math.pi * vibrato_hz * t_sec)
        f0_curve[i0:i1] = 440.0 * (2.0 ** ((midi_seg + vib - 69.0) / 12.0))

        # Natural vocal syllable envelope (gentle attack, sustained core, smooth release)
        att = min(seg_n // 3, int(0.055 * SR))
        rel = min(seg_n // 3, int(0.075 * SR))
        e = np.ones(seg_n, dtype=np.float64) * gain
        if att > 0:
            e[:att] *= np.sin(np.linspace(0.0, math.pi * 0.5, att))
        if rel > 0:
            e[-rel:] *= np.cos(np.linspace(0.0, math.pi * 0.5, rel))
        env[i0:i1] = np.maximum(env[i0:i1], e)

        (vf1, vf2, vf3), _ = VOWELS.get(vowel, VOWELS["A"])
        f1_c[i0:i1] = vf1
        f2_c[i0:i1] = vf2
        f3_c[i0:i1] = vf3

    # Smooth formant and pitch transitions across consecutive syllables
    smooth_len = int(0.045 * SR)
    k = np.hanning(smooth_len)
    k /= np.sum(k)
    f0_curve = np.convolve(np.pad(f0_curve, smooth_len // 2, mode="edge"), k, mode="valid")[:n]
    f1_c = np.convolve(np.pad(f1_c, smooth_len // 2, mode="edge"), k, mode="valid")[:n]
    f2_c = np.convolve(np.pad(f2_c, smooth_len // 2, mode="edge"), k, mode="valid")[:n]
    f3_c = np.convolve(np.pad(f3_c, smooth_len // 2, mode="edge"), k, mode="valid")[:n]

    src = _glottal_source(f0_curve, n_harmonics=22, breath_rng=rng)
    vocal = _apply_vowel_formants_stft(src, f1_c, f2_c, f3_c)
    vocal *= env
    vocal /= np.max(np.abs(vocal)) + 1e-9
    return vocal


def _acoustic_guitar_bed(duration: float, chords: list[tuple[float, list[int]]]) -> np.ndarray:
    """Soft plucked acoustic-guitar-like chord bed."""
    n = int(round(duration * SR))
    bed = np.zeros(n, dtype=np.float64)
    for start_s, midi_notes in chords:
        for idx_n, m in enumerate(midi_notes):
            t0 = int(round((start_s + idx_n * 0.032) * SR))
            if t0 >= n:
                continue
            plen = min(n - t0, int(1.9 * SR))
            t = np.arange(plen, dtype=np.float64) / SR
            f0 = _midi_to_hz(m)
            tone = (
                1.00 * np.sin(2.0 * math.pi * f0 * t) * np.exp(-2.1 * t)
                + 0.48 * np.sin(2.0 * math.pi * 2.0 * f0 * t) * np.exp(-3.4 * t)
                + 0.22 * np.sin(2.0 * math.pi * 3.0 * f0 * t) * np.exp(-4.9 * t)
                + 0.09 * np.sin(2.0 * math.pi * 4.0 * f0 * t) * np.exp(-6.6 * t)
            )
            # Soft pluck attack
            att = min(plen, int(0.008 * SR))
            tone[:att] *= np.linspace(0.0, 1.0, att)
            bed[t0 : t0 + plen] += tone * 0.22
    bed /= np.max(np.abs(bed)) + 1e-9
    return bed


def _generate_bedroom_indie() -> bytes:
    dur = 8.0
    n = int(round(dur * SR))
    t = np.arange(n, dtype=np.float64) / SR
    rng = np.random.default_rng(11)

    # Expressive Am -> F -> C -> G melody, held notes intentionally flat by ~25-35 cents
    events = [
        (0.35, 1.15, 64.0, 64.0 - 0.30, "A", 0.95),
        (1.22, 1.92, 62.0, 62.0,        "E", 0.88),
        (1.98, 2.95, 60.0 - 0.28, 60.0 - 0.32, "O", 0.96),
        (3.15, 3.92, 60.0, 60.0 - 0.26, "A", 0.90),
        (4.00, 4.72, 64.0, 64.0,        "E", 0.92),
        (4.80, 5.75, 67.0 - 0.33, 67.0 - 0.28, "O", 1.00),
        (5.90, 6.55, 64.0, 64.0 - 0.25, "E", 0.86),
        (6.62, 7.65, 62.0 - 0.30, 60.0 - 0.30, "A", 0.90),
    ]
    vocal = _render_vocal_events(dur, events, vibrato_hz=5.3, vibrato_cents=18.0, seed=101)

    chords = [
        (0.20, [45, 52, 57, 60, 64]),  # Am
        (2.15, [41, 48, 53, 57, 60]),  # F
        (4.10, [48, 52, 55, 60, 64]),  # C
        (6.00, [43, 50, 55, 59, 62]),  # G
    ]
    guitar = _acoustic_guitar_bed(dur, chords)

    dry = 0.82 * vocal + 0.19 * guitar
    # 45ms slapback bedroom echo
    d_slap = int(round(0.045 * SR))
    slap = np.zeros_like(dry)
    slap[d_slap:] = 0.32 * dry[:-d_slap]
    roomed = dry + slap

    # 60Hz/120Hz AC fan hum + broadband mic hiss
    hum = 0.048 * np.sin(2.0 * math.pi * 60.0 * t) + 0.032 * np.sin(2.0 * math.pi * 120.0 * t)
    hiss = 0.022 * rng.standard_normal(n)
    mix = roomed + hum + hiss
    mix = mix / (np.max(np.abs(mix)) + 1e-9) * 0.82
    return encode_wav_16bit_mono(mix, SR)


def _generate_voiceover_podcast() -> bytes:
    dur = 7.0
    n = int(round(dur * SR))
    rng = np.random.default_rng(22)

    # Natural speech-cadence phrases around baritone speaking pitch (118 - 175 Hz)
    events = [
        (0.25, 0.56, 48.0, 50.5, "A", 0.90),
        (0.60, 0.92, 50.2, 48.8, "E", 0.86),
        (0.96, 1.32, 48.5, 47.0, "O", 0.95),
        (1.36, 1.66, 47.2, 49.0, "I", 0.78),
        (1.70, 2.22, 49.4, 46.2, "A", 0.92),
        # Natural breath pause
        (2.68, 2.98, 49.8, 51.8, "E", 0.92),
        (3.02, 3.30, 51.5, 49.2, "O", 0.85),
        (3.34, 3.74, 49.0, 48.0, "U", 0.88),
        (3.80, 4.10, 48.4, 50.6, "A", 0.94),
        (4.15, 4.62, 50.0, 46.5, "E", 0.90),
        # Final tag line
        (5.05, 5.38, 48.8, 51.2, "O", 0.94),
        (5.42, 5.75, 51.0, 49.5, "A", 0.88),
        (5.80, 6.45, 49.2, 45.8, "U", 0.85),
    ]
    speech = _render_vocal_events(dur, events, vibrato_hz=4.0, vibrato_cents=4.0, seed=202)

    # Strong 310 Hz boxy room resonance
    n_fft = 1 << (n - 1).bit_length()
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / SR)
    boxy_db = 9.5 * np.exp(-0.5 * ((np.log2(np.maximum(freqs, 1.0) / 310.0)) / 0.28) ** 2)
    boxy_gain = 10.0 ** (boxy_db / 20.0)
    speech_boxy = np.fft.irfft(np.fft.rfft(speech, n=n_fft) * boxy_gain, n=n_fft)[:n]

    # Background cafe chatter (bandpass-filtered modulated noise) + broadband hiss
    raw_noise = rng.standard_normal(n)
    chatter_bp = np.exp(-0.5 * ((freqs - 950.0) / 620.0) ** 2)
    chatter = np.fft.irfft(np.fft.rfft(raw_noise, n=n_fft) * chatter_bp, n=n_fft)[:n]
    t = np.arange(n, dtype=np.float64) / SR
    mod = 0.55 + 0.30 * np.sin(2.0 * math.pi * 1.8 * t) + 0.15 * np.sin(2.0 * math.pi * 4.3 * t + 0.9)
    chatter = chatter / (np.max(np.abs(chatter)) + 1e-9) * mod * 0.085
    hiss = 0.024 * rng.standard_normal(n)

    mix = speech_boxy * 0.78 + chatter + hiss
    mix = mix / (np.max(np.abs(mix)) + 1e-9) * 0.82
    return encode_wav_16bit_mono(mix, SR)


def _generate_soul_hook() -> bytes:
    dur = 8.0
    n = int(round(dur * SR))
    rng = np.random.default_rng(33)

    # Dry R&B minor pentatonic vocal hook (C minor pentatonic: C4, Eb4, F4, G4, Bb4)
    # with expressive slightly off-pitch held notes begging for pitch polish & lush space
    events = [
        (0.40, 1.05, 60.0, 60.0 + 0.24, "O", 0.92),
        (1.12, 1.72, 63.0 - 0.30, 63.0 - 0.26, "A", 0.96),
        (1.80, 2.55, 65.0, 65.0 + 0.32, "E", 0.95),
        (2.70, 3.60, 67.0 - 0.29, 65.0 + 0.25, "A", 1.00),
        (3.85, 4.45, 63.0 + 0.22, 63.0, "O", 0.90),
        (4.52, 5.20, 65.0 - 0.27, 67.0 - 0.30, "E", 0.96),
        (5.28, 6.25, 70.0 - 0.34, 67.0 - 0.22, "A", 1.00),
        (6.40, 7.50, 63.0, 60.0 - 0.28, "U", 0.90),
    ]
    vocal = _render_vocal_events(dur, events, vibrato_hz=5.8, vibrato_cents=22.0, seed=303)

    # Very light dry-room noise floor so tube warmth & stereo reverb shine in VIP mode
    hiss = 0.008 * rng.standard_normal(n)
    mix = vocal + hiss
    mix = mix / (np.max(np.abs(mix)) + 1e-9) * 0.80
    return encode_wav_16bit_mono(mix, SR)


def ensure_samples(force: bool = False) -> list[dict[str, Any]]:
    """Generate the 3 vocal-formant test WAVs into frontend/samples/ if missing."""
    SAMPLES_DIR.mkdir(parents=True, exist_ok=True)
    generators = {
        "bedroom_indie": _generate_bedroom_indie,
        "voiceover_podcast": _generate_voiceover_podcast,
        "soul_hook": _generate_soul_hook,
    }
    for meta in SAMPLE_METADATA:
        sample_id = meta["id"]
        out_path = SAMPLES_DIR / f"{sample_id}.wav"
        if force or not out_path.exists() or out_path.stat().st_size < 1024:
            wav_bytes = generators[sample_id]()
            out_path.write_bytes(wav_bytes)

    return [dict(m) for m in SAMPLE_METADATA]


def get_sample_metadata() -> list[dict[str, Any]]:
    """Return metadata list for built-in VelvetMic demo samples."""
    return [dict(m) for m in SAMPLE_METADATA]
