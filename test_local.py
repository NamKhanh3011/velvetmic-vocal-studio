"""Local zero-token verification suite for VelvetMic (Port 8081).

Verifies:
1. Frontend static serving (index.html, CSS, ES6 JS modules) and Content-Type headers.
2. DOM ID integrity (every document.getElementById('...') in JS exists in index.html).
3. ES6 module import/export integrity across frontend/js/*.js.
4. Full backend API flow: /api/health, /api/samples, 3 WAV samples, /api/denoise (16-bit mono),
   402 VIP gating on /api/vip-master, /api/checkout ($1 24h pass), /api/verify-pass,
   /api/vip-master across all 5 studio presets (24-bit stereo WAV), and /api/stats.

Run:
    python test_local.py
"""

from __future__ import annotations

import io
import json
import re
import sys
import time
import urllib.error
import urllib.request
import wave
from pathlib import Path

BASE_URL = "http://127.0.0.1:8081"
ROOT = Path(__file__).resolve().parent
FRONTEND = ROOT / "frontend"
PRESETS = ("studio_u87", "tiny_desk", "dream_pop", "radio_voice", "arena_live")


def http_get(path: str) -> tuple[int, dict[str, str], bytes]:
    with urllib.request.urlopen(BASE_URL + path, timeout=15) as resp:
        return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()


def http_post(path: str, data: bytes, headers: dict[str, str] | None = None) -> tuple[int, dict[str, str], bytes]:
    req = urllib.request.Request(BASE_URL + path, data=data, headers=headers or {}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, {k.lower(): v for k, v in exc.headers.items()}, exc.read()


def check_frontend_static_and_integrity() -> None:
    print("[1/3] Checking frontend static files, DOM IDs, and ES6 imports...")
    status, headers, body = http_get("/")
    assert status == 200, f"GET / returned {status}"
    assert "text/html" in headers.get("content-type", ""), f"Unexpected HTML content-type: {headers}"
    html = body.decode("utf-8")

    html_ids = set(re.findall(r'\bid=["\']([^"\']+)["\']', html))
    assets = re.findall(r'(?:href|src)="(\.?/(?:css|js)/[^"?]+)(?:\?[^"]*)?"', html)
    assert assets, "No /css/ or /js/ assets found in index.html"
    for raw_asset in assets:
        asset = raw_asset.lstrip(".")
        st, hdr, _ = http_get(asset)
        assert st == 200, f"Asset {asset} returned {st}"
        if asset.endswith(".js"):
            assert "javascript" in hdr.get("content-type", ""), f"Bad MIME for {asset}: {hdr}"
        if asset.endswith(".css"):
            assert "text/css" in hdr.get("content-type", ""), f"Bad MIME for {asset}: {hdr}"

    js_files = sorted((FRONTEND / "js").glob("*.js"))
    assert js_files, "No JS files in frontend/js/"

    exports_by_file: dict[str, set[str]] = {}
    for jf in js_files:
        st, hdr, raw = http_get(f"/js/{jf.name}")
        assert st == 200, f"/js/{jf.name} returned {st}"
        assert "javascript" in hdr.get("content-type", ""), f"Bad JS content-type for {jf.name}"
        src = raw.decode("utf-8")

        exported: set[str] = set()
        exported.update(re.findall(r"\bexport\s+(?:async\s+)?function\s+([A-Za-z0-9_]+)", src))
        exported.update(re.findall(r"\bexport\s+class\s+([A-Za-z0-9_]+)", src))
        exported.update(re.findall(r"\bexport\s+(?:const|let|var)\s+([A-Za-z0-9_]+)", src))
        for block in re.findall(r"\bexport\s*\{([^}]+)\}", src):
            for item in block.split(","):
                name = item.strip().split(" as ")[-1].strip()
                if name:
                    exported.add(name)
        exports_by_file[jf.name] = exported

        missing_ids = sorted(set(re.findall(r"getElementById\(\s*['\"]([^'\"]+)['\"]\s*\)", src)) - html_ids)
        assert not missing_ids, f"{jf.name} references missing DOM ID(s): {missing_ids}"

    for jf in js_files:
        src = jf.read_text(encoding="utf-8")
        for spec, target in re.findall(r"import\s*\{([^}]+)\}\s*from\s*['\"]\./([^'\"?]+)(?:\?[^'\"]*)?['\"]", src):
            assert target in exports_by_file, f"{jf.name} imports missing module ./{target}"
            for item in spec.split(","):
                name = item.strip().split(" as ")[0].strip()
                if name:
                    assert name in exports_by_file[target], f"{jf.name} imports '{name}' missing from {target}"

    print(f"      OK — {len(html_ids)} DOM IDs, {len(js_files)} ES6 modules, all imports/exports matched.")


def check_samples_and_free_denoise() -> bytes:
    print("[2/3] Checking /api/health, /api/samples, WAV demos, and Free /api/denoise...")
    st, _, raw = http_get("/api/health")
    assert st == 200 and json.loads(raw).get("ok") is True, "Health check failed"

    st, _, raw = http_get("/api/samples")
    assert st == 200
    samples = json.loads(raw)["samples"]
    assert len(samples) == 3, f"Expected 3 samples, got {len(samples)}"

    first_wav = b""
    for idx, sample in enumerate(samples):
        ws, wh, wbytes = http_get(sample["url"])
        assert ws == 200 and len(wbytes) > 50_000, f"Sample {sample['url']} failed ({ws}, {len(wbytes)} bytes)"
        with wave.open(io.BytesIO(wbytes), "rb") as wf:
            assert wf.getnframes() > 0 and wf.getframerate() == 44100
        if idx == 0:
            first_wav = wbytes

    t0 = time.perf_counter()
    st, hdr, clean_wav = http_post(
        "/api/denoise?noise_clean=0.85&warmth=0.55&clarity=0.6",
        first_wav,
        {"Content-Type": "audio/wav"},
    )
    elapsed = time.perf_counter() - t0
    assert st == 200, f"/api/denoise failed: {st}"
    assert hdr.get("x-audio-format") == "16bit-mono"
    with wave.open(io.BytesIO(clean_wav), "rb") as wf:
        assert wf.getnchannels() == 1 and wf.getsampwidth() == 2 and wf.getframerate() == 44100
    print(f"      OK — 3 WAV samples valid, Free 16-bit mono denoise done in {elapsed:.2f}s ({len(clean_wav):,} bytes).")
    return first_wav


def check_vip_billing_and_presets(sample_wav: bytes) -> None:
    print("[3/3] Checking 402 paywall, $1 checkout, 24-bit Stereo presets, and /api/stats...")
    st_before, _, stats_before_raw = http_get("/api/stats")
    assert st_before == 200
    stats_before = json.loads(stats_before_raw)

    st, _, raw = http_post("/api/vip-master?preset=studio_u87", sample_wav, {"Content-Type": "audio/wav"})
    assert st == 402, f"Expected 402 without token, got {st}"
    assert json.loads(raw).get("error") == "vip_required"

    st, _, raw = http_post(
        "/api/checkout",
        json.dumps({"email": "local-test@velvetmic.app", "mode": "sandbox"}).encode("utf-8"),
        {"Content-Type": "application/json"},
    )
    assert st == 200
    token = json.loads(raw)["pass_token"]

    st, _, raw = http_get(f"/api/verify-pass?token={token}")
    assert st == 200 and json.loads(raw).get("valid") is True

    for preset in PRESETS:
        t0 = time.perf_counter()
        st, hdr, vip_wav = http_post(
            f"/api/vip-master?preset={preset}&pitch_polish=0.75&room=0.45&tube=1&doubler=1",
            sample_wav,
            {"Content-Type": "audio/wav", "X-VIP-Token": token},
        )
        elapsed = time.perf_counter() - t0
        assert st == 200, f"VIP preset {preset} failed: {st}"
        assert hdr.get("x-audio-format") == "24bit-stereo"
        with wave.open(io.BytesIO(vip_wav), "rb") as wf:
            assert wf.getnchannels() == 2 and wf.getsampwidth() == 3 and wf.getframerate() == 44100
        print(f"      Preset {preset:<12}: 2ch 24-bit 44.1kHz ({len(vip_wav):,} bytes, {elapsed:.2f}s)")

    st, _, stats_after_raw = http_get("/api/stats")
    assert st == 200
    stats_after = json.loads(stats_after_raw)
    assert stats_after["total_passes"] >= stats_before["total_passes"] + 1
    assert stats_after["total_vip_exports"] >= stats_before["total_vip_exports"] + len(PRESETS)
    assert stats_after["revenue_usd"] >= stats_before["revenue_usd"] + 1.0
    print(f"      OK — Stats updated: passes={stats_after['total_passes']}, revenue=${stats_after['revenue_usd']:.2f}, exports={stats_after['total_vip_exports']}")


def main() -> int:
    print(f"=== VelvetMic Local Test Suite ({BASE_URL}) ===")
    try:
        check_frontend_static_and_integrity()
        sample_wav = check_samples_and_free_denoise()
        check_vip_billing_and_presets(sample_wav)
    except Exception as exc:
        print(f"FAILED: {exc}", file=sys.stderr)
        return 1
    print("ALL VELVETMIC LOCAL CHECKS PASSED!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
