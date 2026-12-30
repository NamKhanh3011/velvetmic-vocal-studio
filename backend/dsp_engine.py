"""Pure-NumPy vocal DSP engine for VelvetMic.

Supports robust 8/16/24/32-bit PCM and IEEE float WAV decoding,
16-bit mono clean WAV export, and 24-bit stereo mastered WAV export.
Zero external audio dependencies (no scipy, librosa, soundfile, or ffmpeg).
"""

from __future__ import annotations

import io
import math
import struct
import wave
from typing import Tuple

import numpy as np

DEFAULT_SR = 44100
VALID_PRESETS = ("studio_u87", "tiny_desk", "dream_pop", "radio_voice", "arena_live")


def _clamp(value: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return float(max(lo, min(hi, value)))


def _next_pow2(n: int) -> int:
    if n <= 1:
        return 1
    return 1 << (n - 1).bit_length()


def _db_to_lin(db: float) -> float:
    return float(10.0 ** (db / 20.0))


# ---------------------------------------------------------------------------
# WAV I/O (8/16/24/32-bit PCM + IEEE Float reader, 16-bit mono & 24-bit stereo writers)
# ---------------------------------------------------------------------------

def read_wav_bytes(wav_bytes: bytes) -> Tuple[np.ndarray, int]:
    """Decode WAV bytes (8/16/24/32-bit PCM or 32/64-bit IEEE float) to float64 mono."""
    if not isinstance(wav_bytes, (bytes, bytearray, memoryview)):
        raise ValueError("WAV payload must be raw bytes.")
    raw = bytes(wav_bytes)
    if len(raw) < 44:
        raise ValueError("WAV file is too short to contain a valid RIFF header.")
    if raw[0:4] != b"RIFF" or raw[8:12] != b"WAVE":
        raise ValueError("Invalid WAV header: expected RIFF/WAVE format.")

    audio_format = None
    num_channels = None
    sample_rate = None
    bits_per_sample = None
    data_chunk = None

    pos = 12
    total_len = len(raw)
    while pos + 8 <= total_len:
        chunk_id = raw[pos : pos + 4]
        chunk_size = struct.unpack_from("<I", raw, pos + 4)[0]
        pos += 8
        chunk_end = pos + chunk_size
        if chunk_end > total_len:
            # Handle truncated data chunk gracefully only if it looks like data
            if chunk_id == b"data" and total_len > pos:
                chunk_end = total_len
            else:
                break

        if chunk_id == b"fmt ":
            if chunk_size < 16:
                raise ValueError("Malformed WAV fmt chunk.")
            fmt, ch, sr, _br, _ba, bps = struct.unpack_from("<HHIIHH", raw, pos)
            if fmt == 0xFFFE and chunk_size >= 40:
                sub_fmt = struct.unpack_from("<H", raw, pos + 24)[0]
                fmt = sub_fmt
            audio_format = fmt
            num_channels = ch
            sample_rate = sr
            bits_per_sample = bps
        elif chunk_id == b"data":
            data_chunk = raw[pos:chunk_end]

        pos = chunk_end + (chunk_size & 1)

    if audio_format is None or num_channels is None or sample_rate is None or bits_per_sample is None:
        raise ValueError("WAV file is missing a valid fmt chunk.")
    if data_chunk is None or len(data_chunk) == 0:
        raise ValueError("WAV file contains no audio data.")
    if num_channels <= 0 or num_channels > 16:
        raise ValueError(f"Unsupported channel count: {num_channels}.")
    if sample_rate < 8000 or sample_rate > 192000:
        raise ValueError(f"Unsupported sample rate: {sample_rate} Hz.")

    bytes_per_sample = bits_per_sample // 8
    if bytes_per_sample <= 0:
        raise ValueError(f"Invalid bit depth: {bits_per_sample}.")
    frame_size = bytes_per_sample * num_channels
    usable_bytes = (len(data_chunk) // frame_size) * frame_size
    if usable_bytes == 0:
        raise ValueError("WAV file contains zero complete audio frames.")
    payload = data_chunk[:usable_bytes]

    if audio_format == 1:  # PCM
        if bits_per_sample == 8:
            samples = (np.frombuffer(payload, dtype=np.uint8).astype(np.float64) - 128.0) / 128.0
        elif bits_per_sample == 16:
            samples = np.frombuffer(payload, dtype="<i2").astype(np.float64) / 32768.0
        elif bits_per_sample == 24:
            raw_u8 = np.frombuffer(payload, dtype=np.uint8).reshape(-1, 3)
            vals = (
                raw_u8[:, 0].astype(np.int32)
                | (raw_u8[:, 1].astype(np.int32) << 8)
                | (raw_u8[:, 2].astype(np.int32) << 16)
            )
            vals = np.where(vals & 0x800000, vals - 0x1000000, vals)
            samples = vals.astype(np.float64) / 8388608.0
        elif bits_per_sample == 32:
            samples = np.frombuffer(payload, dtype="<i4").astype(np.float64) / 2147483648.0
        else:
            raise ValueError(f"Unsupported PCM bit depth: {bits_per_sample}-bit.")
    elif audio_format == 3:  # IEEE float
        if bits_per_sample == 32:
            samples = np.frombuffer(payload, dtype="<f4").astype(np.float64)
        elif bits_per_sample == 64:
            samples = np.frombuffer(payload, dtype="<f8").astype(np.float64)
        else:
            raise ValueError(f"Unsupported IEEE float bit depth: {bits_per_sample}-bit.")
    else:
        raise ValueError(f"Unsupported WAV encoding format code: {audio_format}.")

    if num_channels > 1:
        samples = samples.reshape(-1, num_channels).mean(axis=1)

    samples = np.nan_to_num(samples, nan=0.0, posinf=1.0, neginf=-1.0)
    return samples.astype(np.float64, copy=False), int(sample_rate)


def encode_wav_16bit_mono(samples: np.ndarray, sr: int) -> bytes:
    """Encode a mono float array into standard 16-bit PCM RIFF WAV bytes."""
    mono = np.asarray(samples, dtype=np.float64).reshape(-1)
    mono = np.nan_to_num(mono, nan=0.0, posinf=1.0, neginf=-1.0)
    mono = np.clip(mono, -1.0, 1.0)
    pcm16 = np.round(mono * 32767.0).astype("<i2")

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(int(sr))
        wf.writeframes(pcm16.tobytes())
    return buf.getvalue()


def encode_wav_24bit_stereo(left: np.ndarray, right: np.ndarray, sr: int) -> bytes:
    """Encode stereo float arrays into genuine 24-bit Stereo PCM RIFF WAV bytes."""
    l_arr = np.asarray(left, dtype=np.float64).reshape(-1)
    r_arr = np.asarray(right, dtype=np.float64).reshape(-1)
    n = min(len(l_arr), len(r_arr))
    if n == 0:
        raise ValueError("Cannot encode empty stereo audio buffer.")
    l_arr = np.clip(np.nan_to_num(l_arr[:n], nan=0.0, posinf=1.0, neginf=-1.0), -1.0, 1.0)
    r_arr = np.clip(np.nan_to_num(r_arr[:n], nan=0.0, posinf=1.0, neginf=-1.0), -1.0, 1.0)

    interleaved = np.empty(n * 2, dtype=np.float64)
    interleaved[0::2] = l_arr
    interleaved[1::2] = r_arr

    # Scale cleanly inside signed 24-bit range [-8388607, 8388607]
    pcm32 = np.round(interleaved * 8388607.0).astype("<i4")
    # Extract lowest 3 little-endian bytes from each 32-bit two's-complement integer
    pcm24_bytes = pcm32.view(np.uint8).reshape(-1, 4)[:, :3].tobytes()

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(3)
        wf.setframerate(int(sr))
        wf.writeframes(pcm24_bytes)
    return buf.getvalue()


# ---------------------------------------------------------------------------
# STFT / ISTFT helpers
# ---------------------------------------------------------------------------

def _stft(x: np.ndarray, n_fft: int = 2048, hop: int = 512) -> Tuple[np.ndarray, int]:
    orig_len = len(x)
    pad_front = n_fft // 2
    pad_back = n_fft + hop
    padded = np.pad(x, (pad_front, pad_back), mode="constant")
    n_frames = 1 + max(0, (len(padded) - n_fft) // hop)
    window = np.hanning(n_fft).astype(np.float64)

    indices = np.arange(n_fft)[None, :] + (np.arange(n_frames) * hop)[:, None]
    frames = padded[indices] * window[None, :]
    spec = np.fft.rfft(frames, n=n_fft, axis=1)
    return spec, orig_len


def _istft(spec: np.ndarray, orig_len: int, n_fft: int = 2048, hop: int = 512) -> np.ndarray:
    n_frames = spec.shape[0]
    window = np.hanning(n_fft).astype(np.float64)
    frames = np.fft.irfft(spec, n=n_fft, axis=1) * window[None, :]

    out_len = (n_frames - 1) * hop + n_fft
    y = np.zeros(out_len, dtype=np.float64)
    win_sq = np.zeros(out_len, dtype=np.float64)
    w2 = window * window
    for i in range(n_frames):
        s = i * hop
        y[s : s + n_fft] += frames[i]
        win_sq[s : s + n_fft] += w2

    mask = win_sq > 1e-8
    y[mask] /= win_sq[mask]
    start = n_fft // 2
    return y[start : start + orig_len]


# ---------------------------------------------------------------------------
# Core vocal processing stages
# ---------------------------------------------------------------------------

def _spectral_denoise_and_hum_notch(
    x: np.ndarray,
    sr: int,
    noise_clean: float,
) -> np.ndarray:
    """Wiener spectral gating + narrow 60/120/180Hz AC hum notch."""
    nc = _clamp(noise_clean)
    if nc <= 0.005 or len(x) < 256:
        return x.copy()

    n_fft = 2048 if len(x) >= 2048 else max(256, _next_pow2(len(x) // 2))
    hop = n_fft // 4
    spec, orig_len = _stft(x, n_fft=n_fft, hop=hop)
    mag = np.abs(spec)
    power = mag * mag

    # Estimate noise floor from the quietest 15% of frames
    frame_energy = power.mean(axis=1)
    n_frames = len(frame_energy)
    k_quiet = max(3, int(round(0.15 * n_frames)))
    k_quiet = min(k_quiet, n_frames)
    quiet_idx = np.argsort(frame_energy)[:k_quiet]
    noise_psd = np.median(power[quiet_idx], axis=0)

    # Guard against ultra-clean digital silence causing zero-division artifacts
    global_peak_psd = float(np.max(power)) if power.size else 0.0
    if global_peak_psd < 1e-12:
        return x.copy()
    noise_floor_ref = max(global_peak_psd * 1e-6, 1e-12)
    noise_psd = np.maximum(noise_psd, noise_floor_ref)

    # Gentle oversubtraction scaled by noise_clean
    oversub = 0.6 + 2.1 * (nc ** 1.2)
    snr = np.maximum(power / (noise_psd[None, :] * oversub + 1e-12) - 1.0, 0.0)
    gain = snr / (snr + 0.85)

    # Preserve soft room tone floor to prevent robotic/watery artifacts
    min_gain = 1.0 - 0.88 * nc
    gain = np.maximum(gain, min_gain)

    # Smooth gain along frequency (3-bin moving average) to suppress musical noise
    if gain.shape[1] >= 3:
        g_pad = np.pad(gain, ((0, 0), (1, 1)), mode="edge")
        gain = 0.25 * g_pad[:, :-2] + 0.5 * g_pad[:, 1:-1] + 0.25 * g_pad[:, 2:]

    # Smooth gain temporally (1-pole release smoothing)
    smoothed = np.empty_like(gain)
    smoothed[0] = gain[0]
    for i in range(1, n_frames):
        # Fast attack when voice rises, smooth release when voice falls
        prev = smoothed[i - 1]
        cur = gain[i]
        smoothed[i] = np.where(cur > prev, 0.65 * cur + 0.35 * prev, 0.28 * cur + 0.72 * prev)

    # Narrow notch filters at 60Hz, 120Hz, 180Hz AC hum harmonics
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / sr)
    notch = np.ones_like(freqs)
    notch_depth = 0.90 * nc
    for f_hum, bw in ((60.0, 4.0), (120.0, 4.5), (180.0, 5.0)):
        if f_hum < sr * 0.45:
            dip = np.exp(-0.5 * ((freqs - f_hum) / bw) ** 2)
            notch *= (1.0 - notch_depth * dip)

    clean_spec = spec * smoothed * notch[None, :]
    return _istft(clean_spec, orig_len=orig_len, n_fft=n_fft, hop=hop)


def _apply_smooth_eq(
    x: np.ndarray,
    sr: int,
    warmth: float,
    clarity: float,
    preset: str = "free",
) -> np.ndarray:
    """Zero-phase smooth frequency-domain EQ for vocal clarity and warmth."""
    n = len(x)
    if n < 64:
        return x.copy()

    n_fft = _next_pow2(n)
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / sr)
    f_safe = np.maximum(freqs, 1.0)

    # 85 Hz smooth 4th-order high-pass roll-off
    hp_fc = 85.0
    hp_gain = 1.0 / np.sqrt(1.0 + (hp_fc / f_safe) ** 8)
    hp_gain[0] = 0.0

    # Preset-aware EQ curves (in dB)
    eq_db = np.zeros_like(freqs)

    # 310 Hz boxy room mud dip (-4.5 dB)
    eq_db += -4.5 * np.exp(-0.5 * ((np.log2(f_safe / 310.0)) / 0.42) ** 2)

    # Low-mid warmth shelf/bell (160-240 Hz scaled by warmth)
    w = _clamp(warmth)
    warm_db = -1.5 + 6.0 * w  # -1.5 dB to +4.5 dB
    eq_db += warm_db * np.exp(-0.5 * ((np.log2(f_safe / 195.0)) / 0.58) ** 2)

    # Presence / air boost (3.5 kHz - 10 kHz scaled by clarity)
    c = _clamp(clarity)
    pres_db = -0.8 + 5.3 * c
    air_db = -0.5 + 5.8 * c
    eq_db += pres_db * np.exp(-0.5 * ((np.log2(f_safe / 4200.0)) / 0.72) ** 2)
    # Smooth high-air shelf above ~7.5 kHz
    air_shelf = 1.0 / (1.0 + (7200.0 / f_safe) ** 3)
    eq_db += air_db * 0.65 * air_shelf

    # Subtle preset voicing
    if preset == "studio_u87":
        eq_db += 1.2 * np.exp(-0.5 * ((np.log2(f_safe / 10500.0)) / 0.65) ** 2)
        eq_db += 0.8 * np.exp(-0.5 * ((np.log2(f_safe / 170.0)) / 0.55) ** 2)
    elif preset == "tiny_desk":
        eq_db += 1.1 * np.exp(-0.5 * ((np.log2(f_safe / 1600.0)) / 0.55) ** 2)
        eq_db += -0.6 * air_shelf
    elif preset == "dream_pop":
        eq_db += 1.6 * air_shelf
        eq_db += -0.8 * np.exp(-0.5 * ((np.log2(f_safe / 420.0)) / 0.45) ** 2)
    elif preset == "radio_voice":
        eq_db += 2.2 * np.exp(-0.5 * ((np.log2(f_safe / 2800.0)) / 0.52) ** 2)
        eq_db += 1.8 * np.exp(-0.5 * ((np.log2(f_safe / 135.0)) / 0.48) ** 2)
    elif preset == "arena_live":
        eq_db += 1.9 * air_shelf
        eq_db += 1.0 * np.exp(-0.5 * ((np.log2(f_safe / 3500.0)) / 0.55) ** 2)

    eq_gain = hp_gain * (10.0 ** (eq_db / 20.0))
    spec = np.fft.rfft(x, n=n_fft)
    return np.fft.irfft(spec * eq_gain, n=n_fft)[:n]


def _soft_knee_compressor(
    x: np.ndarray,
    sr: int,
    threshold_db: float = -18.0,
    ratio: float = 3.0,
    knee_db: float = 6.0,
    makeup_db: float = 2.0,
) -> np.ndarray:
    """Smooth soft-knee RMS dynamic compressor with vectorized envelope detection."""
    n = len(x)
    if n < 64:
        return x.copy()

    # RMS window ~20 ms
    win = max(32, int(round(0.020 * sr)))
    sq = x * x
    csum = np.empty(n + 1, dtype=np.float64)
    csum[0] = 0.0
    np.cumsum(sq, out=csum[1:])
    half = win // 2
    lo = np.clip(np.arange(n) - half, 0, n)
    hi = np.clip(np.arange(n) + (win - half), 0, n)
    rms = np.sqrt(np.maximum((csum[hi] - csum[lo]) / np.maximum(hi - lo, 1), 1e-12))

    level_db = 20.0 * np.log10(rms + 1e-12)
    over = level_db - threshold_db
    half_knee = knee_db * 0.5
    slope = 1.0 - (1.0 / max(1.0, ratio))

    gain_red_db = np.zeros_like(level_db)
    # In-knee region
    in_knee = (over > -half_knee) & (over < half_knee)
    gain_red_db[in_knee] = -slope * ((over[in_knee] + half_knee) ** 2) / (2.0 * max(knee_db, 1e-6))
    # Above-knee region
    above = over >= half_knee
    gain_red_db[above] = -slope * over[above]

    # Smooth gain curve (~15 ms moving average) for click-free dynamics
    s_win = max(16, int(round(0.015 * sr)))
    kernel = np.hanning(s_win)
    kernel /= np.sum(kernel)
    gain_red_db = np.convolve(gain_red_db, kernel, mode="same")

    gain_lin = 10.0 ** ((gain_red_db + makeup_db) / 20.0)
    return x * gain_lin


def _normalize_peak(x: np.ndarray, target_dbfs: float) -> np.ndarray:
    peak = float(np.max(np.abs(x))) if x.size else 0.0
    if peak < 1e-8:
        return x.copy()
    target = _db_to_lin(target_dbfs)
    return x * (target / peak)


# ---------------------------------------------------------------------------
# VIP Stage 1: Natural Pitch-Polish (FFT autocorrelation + WSOLA-aligned OLA)
# ---------------------------------------------------------------------------

def _pitch_polish(x: np.ndarray, sr: int, strength: float = 0.7) -> np.ndarray:
    """Smooth chromatic pitch-polish on voiced 40ms frames (hop 10ms)."""
    amt = _clamp(strength)
    n = len(x)
    win_len = max(512, int(round(0.040 * sr)))
    if win_len % 2 == 1:
        win_len += 1
    hop = max(128, int(round(0.010 * sr)))
    if amt <= 0.01 or n < win_len * 2:
        return x.copy()

    min_lag = max(16, int(sr / 650.0))
    max_lag = min(win_len // 2 - 2, int(sr / 85.0))
    if max_lag <= min_lag + 2:
        return x.copy()

    window = np.hanning(win_len).astype(np.float64)
    n_fft_ac = _next_pow2(win_len * 2)
    padded = np.pad(x, (win_len // 2, win_len), mode="constant")
    n_frames = 1 + max(0, (len(padded) - win_len) // hop)

    # Global RMS reference so unvoiced breaths/pauses aren't pitch-shifted
    global_rms = float(np.sqrt(np.mean(x * x) + 1e-12))
    voiced_thresh = max(global_rms * 0.18, 1e-4)

    # Step 1: Estimate raw pitch-shift ratio per frame via FFT autocorrelation
    ratios = np.ones(n_frames, dtype=np.float64)
    periods = np.zeros(n_frames, dtype=np.float64)
    for i in range(n_frames):
        s = i * hop
        frame = padded[s : s + win_len]
        rms = float(np.sqrt(np.mean(frame * frame) + 1e-12))
        if rms < voiced_thresh:
            continue

        fw = frame * window
        spec = np.fft.rfft(fw, n=n_fft_ac)
        ac = np.fft.irfft(spec * np.conj(spec), n=n_fft_ac)[: max_lag + 2]
        if ac[0] <= 1e-12:
            continue
        ac /= ac[0]

        region = ac[min_lag : max_lag + 1]
        best_rel = int(np.argmax(region))
        peak_val = float(region[best_rel])
        if peak_val < 0.45:
            continue

        lag = min_lag + best_rel
        # Parabolic interpolation for sub-sample precision
        if 0 < lag < len(ac) - 1:
            alpha = ac[lag - 1]
            beta = ac[lag]
            gamma = ac[lag + 1]
            denom = alpha - 2.0 * beta + gamma
            if abs(denom) > 1e-12:
                delta = 0.5 * (alpha - gamma) / denom
                lag_interp = lag + float(np.clip(delta, -0.5, 0.5))
            else:
                lag_interp = float(lag)
        else:
            lag_interp = float(lag)

        f0 = sr / max(lag_interp, 1.0)
        if 85.0 <= f0 <= 650.0:
            midi = round(12.0 * math.log2(f0 / 440.0))
            target_f0 = 440.0 * (2.0 ** (midi / 12.0))
            raw_ratio = target_f0 / f0
            # Blend naturally with strength while preserving subtle expression
            blended_ratio = raw_ratio ** (amt * 0.90)
            ratios[i] = float(np.clip(blended_ratio, 0.92, 1.09))
            periods[i] = lag_interp

    # Step 2: 3-frame median filter + gentle temporal smoothing to avoid pitch flutter
    if n_frames >= 3:
        r_pad = np.pad(ratios, 1, mode="edge")
        ratios = np.median(np.stack([r_pad[:-2], r_pad[1:-1], r_pad[2:]], axis=0), axis=0)
    smooth_ratios = np.empty_like(ratios)
    smooth_ratios[0] = ratios[0]
    for i in range(1, n_frames):
        smooth_ratios[i] = 0.45 * ratios[i] + 0.55 * smooth_ratios[i - 1]

    # Fast exit if pitch is already dead-on
    if float(np.max(np.abs(smooth_ratios - 1.0))) < 0.002:
        return x.copy()

    # Step 3: Phase-aligned overlap-add pitch resampling (prevents comb phasing)
    out_len = (n_frames - 1) * hop + win_len
    y = np.zeros(out_len, dtype=np.float64)
    win_sum = np.zeros(out_len, dtype=np.float64)

    center = (win_len - 1) * 0.5
    base_idx = np.arange(win_len, dtype=np.float64) - center

    # Resample wider slice so shift stays inside bounds
    margin = int(round(win_len * 0.14)) + 4
    ext_len = win_len + 2 * margin
    ext_pad = np.pad(padded, (margin, margin), mode="constant")

    for i in range(n_frames):
        s = i * hop
        r = smooth_ratios[i]

        if abs(r - 1.0) < 0.0015:
            shifted = padded[s : s + win_len]
        else:
            # Extract extended neighborhood centered at frame midpoint
            src_seg = ext_pad[s : s + ext_len]
            src_center = (ext_len - 1) * 0.5
            # Sample at rate r around center (r > 1 raises pitch, r < 1 lowers pitch)
            query = src_center + base_idx * r
            shifted = np.interp(query, np.arange(ext_len, dtype=np.float64), src_seg)

            # Local phase alignment to already-accumulated tail within +/- half pitch period
            if i > 0 and periods[i] > 0:
                ref_tail = y[s : s + hop]
                ref_norm = float(np.dot(ref_tail, ref_tail))
                if ref_norm > 1e-9:
                    max_shift = min(int(round(periods[i] * 0.5)), margin)
                    if max_shift > 1:
                        best_off = 0
                        best_score = -1e18
                        # Search a compact grid of integer offsets for max correlation
                        step = 2 if max_shift > 28 else 1
                        for off in range(-max_shift, max_shift + 1, step):
                            q_off = src_center + off + base_idx[:hop] * r
                            cand = np.interp(q_off, np.arange(ext_len, dtype=np.float64), src_seg)
                            score = float(np.dot(ref_tail, cand))
                            if score > best_score:
                                best_score = score
                                best_off = off
                        if best_off != 0:
                            q_best = src_center + best_off + base_idx * r
                            shifted = np.interp(q_best, np.arange(ext_len, dtype=np.float64), src_seg)

        y[s : s + win_len] += shifted * window
        win_sum[s : s + win_len] += window

    mask = win_sum > 1e-6
    y[mask] /= win_sum[mask]
    start = win_len // 2
    polished = y[start : start + n]
    return polished


# ---------------------------------------------------------------------------
# VIP Stage 2: Tube Condenser Waveshaper + Dynamic De-Esser
# ---------------------------------------------------------------------------

def _tube_condenser_model(x: np.ndarray, sr: int, warmth: float = 0.75) -> np.ndarray:
    """Asymmetric tube harmonic saturation (even 2nd harmonic warmth) + de-esser."""
    n = len(x)
    if n < 64:
        return x.copy()

    # Asymmetric soft-tube waveshaper
    drive = 1.25 + 1.15 * _clamp(warmth)
    peak = float(np.max(np.abs(x))) + 1e-9
    norm_x = x / peak
    asym = norm_x + 0.11 * (norm_x * norm_x)
    sat = np.tanh(drive * asym) / math.tanh(drive)
    # Remove tiny DC bias introduced by even-harmonic asymmetry
    sat -= np.mean(sat)
    # Blend analog saturation with clean core for airy detail
    wet = 0.42 + 0.28 * _clamp(warmth)
    y = ((1.0 - wet) * norm_x + wet * sat) * peak

    # Dynamic HF De-Esser targeting 5.5 kHz - 9.0 kHz sibilance spikes
    n_fft = _next_pow2(n)
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / sr)
    spec = np.fft.rfft(y, n=n_fft)

    sib_mask = (
        (1.0 / (1.0 + (5500.0 / np.maximum(freqs, 1.0)) ** 6))
        * (1.0 / (1.0 + (freqs / 9500.0) ** 6))
    )
    sib_band = np.fft.irfft(spec * sib_mask, n=n_fft)[:n]

    # Fast 6 ms RMS envelope on sibilance band vs overall vocal RMS
    win = max(16, int(round(0.006 * sr)))
    sq = sib_band * sib_band
    csum = np.empty(n + 1, dtype=np.float64)
    csum[0] = 0.0
    np.cumsum(sq, out=csum[1:])
    half = win // 2
    lo = np.clip(np.arange(n) - half, 0, n)
    hi = np.clip(np.arange(n) + (win - half), 0, n)
    sib_rms = np.sqrt(np.maximum((csum[hi] - csum[lo]) / np.maximum(hi - lo, 1), 1e-12))

    overall_rms = float(np.sqrt(np.mean(y * y) + 1e-12))
    sib_thresh = max(overall_rms * 0.26, 1e-4)
    # Compute smooth reduction factor (max ~6 dB attenuation on harsh 's'/'t' peaks)
    excess = np.maximum(sib_rms / sib_thresh - 1.0, 0.0)
    reduction = 1.0 - 0.52 * (excess / (excess + 1.2))
    return y - sib_band * (1.0 - reduction)


# ---------------------------------------------------------------------------
# VIP Stage 3: Stereo Haas Vocal Doubler
# ---------------------------------------------------------------------------

def _stereo_haas_doubler(
    x: np.ndarray,
    sr: int,
    preset: str = "studio_u87",
) -> Tuple[np.ndarray, np.ndarray]:
    """Create a wide stereo vocal image via 14ms/21ms gently filtered Haas side layers."""
    n = len(x)
    # Band-limit double layer to 260 Hz - 5.2 kHz so low end and air stay crisp
    n_fft = _next_pow2(n)
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / sr)
    f_safe = np.maximum(freqs, 1.0)
    bp = (1.0 / np.sqrt(1.0 + (260.0 / f_safe) ** 6)) * (1.0 / np.sqrt(1.0 + (f_safe / 5200.0) ** 6))
    side_src = np.fft.irfft(np.fft.rfft(x, n=n_fft) * bp, n=n_fft)[:n]

    t = np.arange(n, dtype=np.float64) / sr
    # Subtle slow micro-detune modulation (+/- 0.7 ms) for lush studio shimmer
    d_l = 0.014 * sr + 0.0007 * sr * np.sin(2.0 * math.pi * 0.52 * t)
    d_r = 0.021 * sr + 0.0007 * sr * np.sin(2.0 * math.pi * 0.43 * t + 1.3)

    idx = np.arange(n, dtype=np.float64)
    double_l = np.interp(idx - d_l, idx, side_src, left=0.0, right=0.0)
    double_r = np.interp(idx - d_r, idx, side_src, left=0.0, right=0.0)

    # Preset-tuned stereo spread depth
    spread_map = {
        "studio_u87": 0.22,
        "tiny_desk": 0.16,
        "dream_pop": 0.34,
        "radio_voice": 0.12,
        "arena_live": 0.30,
    }
    spread = spread_map.get(preset, 0.22)
    left = x + spread * (double_l - 0.18 * double_r)
    right = x + spread * (double_r - 0.18 * double_l)
    return left, right


# ---------------------------------------------------------------------------
# VIP Stage 4: Procedural Studio Convolution Reverb
# ---------------------------------------------------------------------------

def _build_stereo_ir(sr: int, preset: str) -> Tuple[np.ndarray, np.ndarray, float]:
    """Generate a deterministic, rich stereo Impulse Response tailored to preset."""
    specs = {
        "studio_u87":  {"rt60": 0.55, "pre_ms": 8.0,  "damp": 0.48, "early": 0.45, "wet_scale": 0.34, "seed": 101},
        "tiny_desk":   {"rt60": 0.85, "pre_ms": 12.0, "damp": 0.62, "early": 0.62, "wet_scale": 0.38, "seed": 202},
        "dream_pop":   {"rt60": 2.10, "pre_ms": 22.0, "damp": 0.28, "early": 0.30, "wet_scale": 0.52, "seed": 303},
        "radio_voice": {"rt60": 0.25, "pre_ms": 4.0,  "damp": 0.55, "early": 0.50, "wet_scale": 0.18, "seed": 404},
        "arena_live":  {"rt60": 2.80, "pre_ms": 30.0, "damp": 0.36, "early": 0.38, "wet_scale": 0.50, "seed": 505},
    }
    cfg = specs.get(preset, specs["studio_u87"])
    rng = np.random.default_rng(cfg["seed"])

    ir_len = max(1024, int(round(sr * min(cfg["rt60"] * 1.15, 3.2))))
    t = np.arange(ir_len, dtype=np.float64) / sr

    # Exponential decay envelope corresponding to RT60 (-60 dB at t = rt60)
    decay_rate = 6.907755 / max(cfg["rt60"], 0.1)
    env = np.exp(-decay_rate * t)
    # Soft attack fade-in after pre-delay
    pre_samples = int(round(cfg["pre_ms"] * 0.001 * sr))
    attack_len = max(32, int(round(0.012 * sr)))
    attack_env = np.ones(ir_len, dtype=np.float64)
    if pre_samples < ir_len:
        attack_env[:pre_samples] = 0.0
        end_att = min(ir_len, pre_samples + attack_len)
        attack_env[pre_samples:end_att] = np.linspace(0.0, 1.0, end_att - pre_samples)

    # Decorrelated stereo noise tails
    ir_l = rng.standard_normal(ir_len) * env * attack_env
    ir_r = rng.standard_normal(ir_len) * env * attack_env

    # Add distinct early reflections for realistic room acoustics
    reflection_times_ms = (11.0, 19.0, 29.0, 41.0, 57.0)
    for idx_r, r_ms in enumerate(reflection_times_ms):
        r_pos_l = pre_samples + int(round(r_ms * 0.001 * sr))
        r_pos_r = pre_samples + int(round((r_ms + 3.2) * 0.001 * sr))
        amp = cfg["early"] * (0.76 ** idx_r)
        if r_pos_l < ir_len:
            ir_l[r_pos_l] += amp * (1.0 if idx_r % 2 == 0 else -0.85)
        if r_pos_r < ir_len:
            ir_r[r_pos_r] += amp * (-0.9 if idx_r % 2 == 0 else 0.95)

    # High-frequency air absorption damping + gentle low-cut so reverb never muddies vocals
    n_fft = _next_pow2(ir_len)
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / sr)
    f_safe = np.maximum(freqs, 1.0)
    hp = 1.0 / np.sqrt(1.0 + (180.0 / f_safe) ** 4)
    lp_fc = 9500.0 - 5200.0 * cfg["damp"]
    lp = 1.0 / np.sqrt(1.0 + (f_safe / lp_fc) ** 3)
    filt = hp * lp

    ir_l = np.fft.irfft(np.fft.rfft(ir_l, n=n_fft) * filt, n=n_fft)[:ir_len]
    ir_r = np.fft.irfft(np.fft.rfft(ir_r, n=n_fft) * filt, n=n_fft)[:ir_len]

    # RMS-normalize IR energy for consistent mix scaling across presets
    norm = math.sqrt(max(float(np.sum(ir_l * ir_l) + np.sum(ir_r * ir_r)) * 0.5, 1e-12))
    ir_l /= norm
    ir_r /= norm
    return ir_l, ir_r, float(cfg["wet_scale"])


def _apply_stereo_reverb(
    left: np.ndarray,
    right: np.ndarray,
    sr: int,
    room: float,
    preset: str,
) -> Tuple[np.ndarray, np.ndarray]:
    """Fast FFT convolution reverb preserving exact duration for seamless A/B sync."""
    r = _clamp(room)
    if r <= 0.01:
        return left, right

    ir_l, ir_r, wet_scale = _build_stereo_ir(sr, preset)
    n = len(left)
    n_fft = _next_pow2(n + len(ir_l) - 1)

    spec_l = np.fft.rfft(left, n=n_fft)
    spec_r = np.fft.rfft(right, n=n_fft)
    ir_spec_l = np.fft.rfft(ir_l, n=n_fft)
    ir_spec_r = np.fft.rfft(ir_r, n=n_fft)

    # Slight cross-feed creates a cohesive, natural stereo space
    wet_l = np.fft.irfft(spec_l * ir_spec_l + 0.18 * spec_r * ir_spec_r, n=n_fft)[:n]
    wet_r = np.fft.irfft(spec_r * ir_spec_r + 0.18 * spec_l * ir_spec_l, n=n_fft)[:n]

    wet_mix = r * wet_scale
    dry_mix = 1.0 - 0.14 * r
    return dry_mix * left + wet_mix * wet_l, dry_mix * right + wet_mix * wet_r


def _master_limit_stereo(
    left: np.ndarray,
    right: np.ndarray,
    ceiling_dbfs: float = -0.8,
) -> Tuple[np.ndarray, np.ndarray]:
    """Analog-style tanh soft limiter followed by linked stereo peak normalization."""
    peak = max(float(np.max(np.abs(left))), float(np.max(np.abs(right))), 1e-9)
    l_n = left / peak
    r_n = right / peak

    # Gentle mastering drive adds cohesive loudness without clipping transients
    drive = 1.35
    denom = math.tanh(drive)
    l_lim = np.tanh(drive * l_n) / denom
    r_lim = np.tanh(drive * r_n) / denom

    target = _db_to_lin(ceiling_dbfs)
    post_peak = max(float(np.max(np.abs(l_lim))), float(np.max(np.abs(r_lim))), 1e-9)
    scale = target / post_peak
    return l_lim * scale, r_lim * scale


# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def process_free_clean(
    wav_bytes: bytes,
    noise_clean: float = 0.8,
    warmth: float = 0.5,
    clarity: float = 0.5,
) -> bytes:
    """Free tier vocal cleanup: spectral denoise, hum notch, EQ, compress -> 16-bit mono WAV."""
    x, sr = read_wav_bytes(wav_bytes)
    y = _spectral_denoise_and_hum_notch(x, sr, noise_clean=noise_clean)
    y = _apply_smooth_eq(y, sr, warmth=warmth, clarity=clarity, preset="free")
    y = _soft_knee_compressor(y, sr, threshold_db=-18.0, ratio=3.0, knee_db=6.0, makeup_db=2.0)
    y = _normalize_peak(y, target_dbfs=-1.0)
    return encode_wav_16bit_mono(y, sr)


def process_vip_master(
    wav_bytes: bytes,
    noise_clean: float = 0.85,
    warmth: float = 0.75,
    clarity: float = 0.7,
    room: float = 0.45,
    pitch_polish: float = 0.7,
    preset: str = "studio_u87",
    tube_enabled: bool = True,
    doubler_enabled: bool = True,
) -> bytes:
    """VIP tier mastering chain: denoise, EQ, pitch-polish, tube, doubler, IR reverb -> 24-bit stereo WAV."""
    clean_preset = preset if preset in VALID_PRESETS else "studio_u87"
    x, sr = read_wav_bytes(wav_bytes)

    y = _spectral_denoise_and_hum_notch(x, sr, noise_clean=noise_clean)
    y = _apply_smooth_eq(y, sr, warmth=warmth, clarity=clarity, preset=clean_preset)

    if pitch_polish > 0.01:
        y = _pitch_polish(y, sr, strength=pitch_polish)

    if tube_enabled:
        y = _tube_condenser_model(y, sr, warmth=warmth)

    if clean_preset == "radio_voice":
        y = _soft_knee_compressor(y, sr, threshold_db=-20.0, ratio=4.2, knee_db=5.0, makeup_db=3.2)
    else:
        y = _soft_knee_compressor(y, sr, threshold_db=-18.5, ratio=3.2, knee_db=6.5, makeup_db=2.4)

    if doubler_enabled:
        left, right = _stereo_haas_doubler(y, sr, preset=clean_preset)
    else:
        left, right = y.copy(), y.copy()

    left, right = _apply_stereo_reverb(left, right, sr, room=room, preset=clean_preset)
    left, right = _master_limit_stereo(left, right, ceiling_dbfs=-0.8)
    return encode_wav_24bit_stereo(left, right, sr)
