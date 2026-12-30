"""Entrypoint for the VelvetMic local vocal studio server."""

from __future__ import annotations

import argparse
import os
from http.server import ThreadingHTTPServer
from pathlib import Path

from backend import billing_db, sample_generator
from backend.api_handler import ApiHandler

PROJECT_ROOT = Path(__file__).resolve().parent


def _load_dotenv(env_path: Path) -> None:
    """Minimal stdlib .env loader (does not overwrite existing environment variables)."""
    if not env_path.is_file():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


def main() -> None:
    _load_dotenv(PROJECT_ROOT / ".env")

    default_port = int(os.environ.get("PORT", "8081"))
    default_host = os.environ.get("HOST", "127.0.0.1")
    parser = argparse.ArgumentParser(description="VelvetMic — $1 Freemium Vocal Studio SaaS")
    parser.add_argument("--host", default=default_host, help="Host interface to bind (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=default_port, help="Port to listen on (default: 8081)")
    parser.add_argument("--regen-samples", action="store_true", help="Force regenerate built-in vocal demo WAVs")
    args = parser.parse_args()

    billing_db.init_db()
    samples = sample_generator.ensure_samples(force=args.regen_samples)

    server = ThreadingHTTPServer((args.host, args.port), ApiHandler)
    url = f"http://{'127.0.0.1' if args.host == '0.0.0.0' else args.host}:{args.port}"
    print("=" * 64)
    print("  VelvetMic Vocal Studio Server")
    print(f"  Studio UI : {url}")
    print(f"  Samples   : {len(samples)} ready in frontend/samples/")
    print("  Routes    :")
    print("    GET  /api/health")
    print("    GET  /api/samples")
    print("    POST /api/denoise          -> 16-bit mono WAV (Free)")
    print("    POST /api/vip-master       -> 24-bit stereo WAV (VIP $1)")
    print("    POST /api/checkout         -> Issue 24h VIP pass")
    print("    GET  /api/verify-pass      -> Check VIP pass status")
    print("    GET  /api/stats            -> Revenue & export stats")
    print("    POST /api/webhooks/payment -> HMAC-verified webhook")
    print("=" * 64, flush=True)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down VelvetMic server...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
