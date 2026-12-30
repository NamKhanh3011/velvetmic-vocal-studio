# VelvetMic — \$1 Freemium Vocal Studio SaaS

A local-first, zero-bloat vocal cleanup & mastering web studio powered by a **pure-NumPy DSP engine** (no `scipy`, `librosa`, `ffmpeg`, `node`, or `flask` required).

**English** | **Tiếng Việt** below

---

## Folder Structure

```text
studio-vocal-magic/
├── server.py                  # ThreadingHTTPServer entrypoint (port 8081)
├── run.bat                    # 1-click Windows launcher
├── .env.example               # Environment config template
├── data/
│   └── billing.db             # Auto-created SQLite VIP pass store
├── backend/
│   ├── __init__.py
│   ├── api_handler.py         # REST API + safe static file serving
│   ├── billing_db.py          # SQLite VIP pass ledger + HMAC-SHA256 webhook verification
│   ├── dsp_engine.py          # Pure-NumPy STFT denoise, Pitch-Polish, Tube, Haas, IR Reverb
│   └── sample_generator.py    # Synthesizes 3 musical vocal-formant demo WAVs
└── frontend/
    └── samples/               # Generated demo WAVs (bedroom_indie, voiceover_podcast, soul_hook)
```

## Quick Start

```powershell
cd C:\Users\namkh\.gemini\antigravity\scratch\studio-vocal-magic
python server.py --port 8081
```

Or double-click **`run.bat`** on Windows to launch the server and open `http://127.0.0.1:8081`.

## DSP Engine Pipeline

- **Free Tier (`POST /api/denoise` → 16-bit Mono WAV)**
  1. Robust WAV decoder supporting 8/16/24/32-bit PCM & 32/64-bit IEEE float.
  2. STFT (`n_fft=2048, hop=512`) quietest-15% noise-floor estimation + temporally/spectrally smoothed Wiener gating + 60/120/180 Hz AC hum notches.
  3. Zero-phase smooth EQ: 85 Hz HPF, 310 Hz boxy mud dip (`-4.5 dB`), low-mid warmth shelf, presence/air boost.
  4. Soft-knee RMS compressor + `-1.0 dBFS` peak normalization.

- **Studio VIP Tier (`POST /api/vip-master` → 24-bit Stereo WAV)**
  1. Full Free-tier denoise + preset-voiced EQ.
  2. **Natural Pitch-Polish**: FFT autocorrelation `f0` estimation (`85–650 Hz`) on 40 ms voiced frames with phase-aligned overlap-add chromatic tuning.
  3. **Tube Condenser Modeling**: Asymmetric `tanh` even-harmonic warmth + dynamic 5.5–9 kHz sibilance de-esser.
  4. **Stereo Haas Vocal Doubler**: Band-limited 14 ms / 21 ms micro-modulated stereo side layers.
  5. **Convolution Reverb**: Fast FFT stereo convolution with procedural Impulse Responses (`studio_u87`, `tiny_desk`, `dream_pop`, `radio_voice`, `arena_live`).
  6. Analog soft limiter + `-0.8 dBFS` stereo normalization encoded as genuine **24-bit Stereo RIFF WAV**.

## API Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/health` | Health check (`ok`, `app`, `port`) |
| `GET` | `/api/samples` | Built-in vocal demo metadata |
| `POST` | `/api/denoise?noise_clean=0.8&warmth=0.5&clarity=0.5` | Raw WAV body → 16-bit mono WAV |
| `POST` | `/api/vip-master?preset=studio_u87&tube=1&doubler=1&...` | Requires `X-VIP-Token` → 24-bit stereo WAV (`402` if missing/invalid) |
| `POST` | `/api/checkout` | JSON `{"email","mode"}` → issues 24h VIP pass |
| `GET` | `/api/verify-pass?token=...` | Live pass status & remaining seconds |
| `GET` | `/api/stats` | Total passes, active passes, revenue (USD), VIP exports |
| `POST` | `/api/webhooks/payment` | HMAC-SHA256 verified webhook endpoint |

## \$1 24-Hour VIP Pass Unit Economics

| Metric | Estimate |
|---|---|
| Ticket price | **\$1.00** (impulse-buy frictionless unlock, 24h unlimited) |
| Payment fee (Lemon Squeezy / Polar.sh ~5% + \$0.50) | ~\$0.55 |
| Net contribution per pass | ~**\$0.45** (at \$1) — higher with multi-pass bundles / \$3–\$5 upsells |
| Compute cost (CPU-only pure NumPy) | < \$0.002 per track (sub-second processing on commodity CPU) |
| Gross margin (compute-adjusted) | **> 99%** before payment rail fees |

## Production Payment Setup (Lemon Squeezy / Polar.sh)

1. Copy `.env.example` to `.env`.
2. Create a \$1.00 one-time product (**"24-Hour Unlimited Studio VIP"**) in Lemon Squeezy or Polar.sh.
3. Paste its hosted checkout link into `CHECKOUT_URL_1USD=`.
4. Set a signing secret in `WEBHOOK_SECRET=` and point your provider's `order_created` webhook to `https://<your-domain>/api/webhooks/payment`.
5. VelvetMic verifies the HMAC-SHA256 signature (`X-Signature`, `X-Webhook-Signature`, or `X-Hub-Signature-256`) using constant-time comparison before issuing VIP passes.

---

# VelvetMic — Phòng Thu Giọng Hát Freemium \$1 (Tiếng Việt)

Ứng dụng web lọc tạp âm & master giọng hát chạy cục bộ, siêu nhẹ, sử dụng **DSP thuần NumPy** (không cần `scipy`, `librosa`, `ffmpeg`, `node` hay `flask`).

## Khởi chạy nhanh

```powershell
cd C:\Users\namkh\.gemini\antigravity\scratch\studio-vocal-magic
python server.py --port 8081
```

Hoặc nhấn đúp vào **`run.bat`** trên Windows để tự động mở `http://127.0.0.1:8081`.

## Hai cấp độ xử lý âm thanh

- **Miễn phí (16-bit Mono WAV)**: Lọc nhiễu phổ STFT + khử ù điện 60/120/180 Hz + EQ sạch (cắt trầm 85 Hz, giảm um phòng 310 Hz, tăng độ ấm & độ sáng) + nén dynamic mềm + chuẩn hóa `-1.0 dBFS`.
- **VIP Studio \$1 / 24 giờ (24-bit Stereo WAV)**: Gồm toàn bộ bước lọc miễn phí, cộng thêm **Pitch-Polish** tự nhiên (dò `f0` bằng FFT autocorrelation và kéo chuẩn bán cung giữ vibrato), **Tube Condenser** (màu hài ấm & de-esser), **Stereo Haas Doubler** (tạo chiều rộng stereo 14ms/21ms), **Convolution Reverb** 5 preset không gian (`studio_u87`, `tiny_desk`, `dream_pop`, `radio_voice`, `arena_live`), limiter mềm và xuất file **24-bit Stereo RIFF WAV**.

## Kinh tế đơn vị gói \$1 / 24h & Tích hợp thanh toán

- Giá mở khóa cực thấp (\$1.00 / 24 giờ không giới hạn export) giúp giảm rào cản mua thử trên thị trường toàn cầu.
- Chi phí xử lý CPU thuần NumPy gần như bằng \$0 (< \$0.002/bài).
- Để chạy thật với **Lemon Squeezy** hoặc **Polar.sh**: sao chép `.env.example` thành `.env`, điền `CHECKOUT_URL_1USD` và `WEBHOOK_SECRET`, sau đó trỏ webhook thanh toán về `/api/webhooks/payment` (đã tích hợp xác thực chữ ký HMAC-SHA256 chống giả mạo).


---

## Cloud & Online Deployment

This repository supports **three** deployment modes out of the box:

1. **24/7 Static CDN (GitHub Pages — $0/month)**
   - Workflow: `.github/workflows/pages.yml` deploys `./frontend` automatically on push to `main`.
   - When the Python API is unreachable (static mode), the browser automatically falls back to client-side **OfflineAudioContext** mastering (16-bit mono Free / 24-bit Stereo VIP WAV) and static sample manifests (`./samples/manifest.json`).
2. **Full Python Backend on Cloud (Render / Hugging Face Spaces / Railway / Fly.io)**
   - Ready-to-run `Dockerfile`, `requirements.txt`, and `render.yaml` included.
   - Binds `--host 0.0.0.0 --port ${PORT:-7860}`.
3. **Live Full-Stack Share From Your Own PC (Cloudflare Tunnel)**
   - Run `share_online.bat` (uses `cloudflared`) to expose your local Python server on a free public `https://*.trycloudflare.com` URL.
