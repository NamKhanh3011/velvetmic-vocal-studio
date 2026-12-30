"""HTTP API and static file handler for VelvetMic using stdlib http.server."""

from __future__ import annotations

import hmac
import json
import os
import re
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

from . import billing_db, dsp_engine, sample_generator

PROJECT_ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = (PROJECT_ROOT / "frontend").resolve()
MAX_UPLOAD_BYTES = 50 * 1024 * 1024  # 50 MB safety cap
LIFETIME_SECONDS = 100 * 365 * 86400  # 3153600000s (permanent lifetime unlock)

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
}


def _parse_float(params: dict[str, list[str]], key: str, default: float, lo: float = 0.0, hi: float = 1.0) -> float:
    raw = params.get(key, [None])[0]
    if raw is None or raw == "":
        return default
    try:
        val = float(raw)
    except ValueError:
        return default
    return max(lo, min(hi, val))


def _parse_bool(params: dict[str, list[str]], key: str, default: bool = True) -> bool:
    raw = params.get(key, [None])[0]
    if raw is None or raw == "":
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def _parse_str(params: dict[str, list[str]], key: str, default: str) -> str:
    raw = params.get(key, [None])[0]
    if raw is None:
        return default
    val = raw.strip()
    return val if val else default


class VelvetMicHandler(BaseHTTPRequestHandler):
    """Serves VelvetMic REST API endpoints and static frontend assets."""

    server_version = "VelvetMic/1.0"

    def log_message(self, format: str, *args: Any) -> None:
        message = format % args
        print(f"[VelvetMic] {self.address_string()} - {message}", flush=True)

    # ------------------------------------------------------------------
    # Response helpers
    # ------------------------------------------------------------------

    def _send_cors_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header(
            "Access-Control-Allow-Headers",
            "Content-Type, X-VIP-Token, X-Signature, X-Webhook-Signature, X-Hub-Signature-256",
        )
        self.send_header(
            "Access-Control-Expose-Headers",
            "X-Audio-Format, Content-Disposition, Accept-Ranges, Content-Range",
        )

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(status)
            self._send_cors_headers()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _send_audio(self, wav_bytes: bytes, filename: str, audio_format: str) -> None:
        try:
            self.send_response(200)
            self._send_cors_headers()
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
            self.send_header("X-Audio-Format", audio_format)
            self.send_header("Content-Length", str(len(wav_bytes)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(wav_bytes)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _read_body(self, max_bytes: int = MAX_UPLOAD_BYTES) -> bytes:
        raw_len = self.headers.get("Content-Length")
        if raw_len is None:
            return b""
        try:
            length = int(raw_len)
        except ValueError as exc:
            raise ValueError("Invalid Content-Length header.") from exc
        if length < 0:
            raise ValueError("Negative Content-Length header.")
        if length > max_bytes:
            raise ValueError(f"Payload exceeds maximum allowed size ({max_bytes // (1024 * 1024)} MB).")
        if length == 0:
            return b""
        return self.rfile.read(length)

    # ------------------------------------------------------------------
    # HTTP method dispatch
    # ------------------------------------------------------------------

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._send_cors_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        route = parsed.path
        params = parse_qs(parsed.query, keep_blank_values=True)

        if route == "/api/health":
            port = int(self.server.server_address[1])
            self._send_json(200, {"ok": True, "app": "VelvetMic", "port": port})
            return

        if route == "/api/samples":
            samples = sample_generator.ensure_samples(force=False)
            self._send_json(200, {"samples": samples})
            return

        if route == "/api/verify-pass":
            token = _parse_str(params, "token", "") or self.headers.get("X-VIP-Token", "").strip()
            status = billing_db.verify_pass(token)
            self._send_json(200, status)
            return

        if route == "/api/stats":
            self._send_json(200, billing_db.get_stats())
            return

        if route.startswith("/api/"):
            self._send_json(404, {"error": "not_found", "message": f"Unknown API endpoint: {route}"})
            return

        self._serve_static(route)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        route = parsed.path
        params = parse_qs(parsed.query, keep_blank_values=True)

        if route == "/api/denoise":
            self._handle_denoise(params)
            return

        if route == "/api/vip-master":
            self._handle_vip_master(params)
            return

        if route == "/api/checkout":
            self._handle_checkout()
            return

        if route == "/api/webhooks/payment":
            self._handle_payment_webhook()
            return

        self._send_json(404, {"error": "not_found", "message": f"Unknown API endpoint: {route}"})

    # ------------------------------------------------------------------
    # API handlers
    # ------------------------------------------------------------------

    def _handle_denoise(self, params: dict[str, list[str]]) -> None:
        try:
            wav_bytes = self._read_body()
            if not wav_bytes:
                self._send_json(400, {"error": "empty_audio", "message": "Request body must contain raw WAV audio bytes."})
                return
            noise_clean = _parse_float(params, "noise_clean", 0.8)
            warmth = _parse_float(params, "warmth", 0.5)
            clarity = _parse_float(params, "clarity", 0.5)
            out_wav = dsp_engine.process_free_clean(
                wav_bytes,
                noise_clean=noise_clean,
                warmth=warmth,
                clarity=clarity,
            )
        except ValueError as exc:
            self._send_json(400, {"error": "invalid_audio", "message": str(exc)})
            return
        except Exception as exc:
            self.log_message("Denoise error: %s", exc)
            self._send_json(500, {"error": "dsp_error", "message": "Audio processing failed."})
            return

        self._send_audio(out_wav, filename="velvetmic_clean.wav", audio_format="16bit-mono")

    def _handle_vip_master(self, params: dict[str, list[str]]) -> None:
        token = self.headers.get("X-VIP-Token", "").strip()
        if not token:
            token = _parse_str(params, "token", "")
        edge_secret = os.environ.get("EDGE_TUNNEL_SECRET", "").strip()
        req_edge_secret = self.headers.get("X-Edge-Tunnel-Secret", "").strip()
        edge_trusted = bool(edge_secret and req_edge_secret and hmac.compare_digest(req_edge_secret, edge_secret))

        if not edge_trusted:
            pass_status = billing_db.verify_pass(token)
            if not pass_status.get("valid"):
                try:
                    self._read_body()
                except Exception:
                    pass
                self._send_json(
                    402,
                    {
                        "error": "vip_required",
                        "message": "Unlock Lifetime Studio VIP Pass for $1.99",
                    },
                )
                return

        try:
            wav_bytes = self._read_body()
            if not wav_bytes:
                self._send_json(400, {"error": "empty_audio", "message": "Request body must contain raw WAV audio bytes."})
                return

            noise_clean = _parse_float(params, "noise_clean", 0.85)
            warmth = _parse_float(params, "warmth", 0.75)
            clarity = _parse_float(params, "clarity", 0.70)
            room = _parse_float(params, "room", 0.45)
            pitch_polish = _parse_float(params, "pitch_polish", 0.70)
            preset = _parse_str(params, "preset", "studio_u87")
            tube_enabled = _parse_bool(params, "tube", True)
            doubler_enabled = _parse_bool(params, "doubler", True)

            out_wav = dsp_engine.process_vip_master(
                wav_bytes,
                noise_clean=noise_clean,
                warmth=warmth,
                clarity=clarity,
                room=room,
                pitch_polish=pitch_polish,
                preset=preset,
                tube_enabled=tube_enabled,
                doubler_enabled=doubler_enabled,
            )
        except ValueError as exc:
            self._send_json(400, {"error": "invalid_audio", "message": str(exc)})
            return
        except Exception as exc:
            self.log_message("VIP master error: %s", exc)
            self._send_json(500, {"error": "dsp_error", "message": "VIP mastering failed."})
            return

        if not edge_trusted:
            billing_db.increment_export(token)
        self._send_audio(out_wav, filename="velvetmic_vip_24bit.wav", audio_format="24bit-stereo")

    def _handle_checkout(self) -> None:
        try:
            raw = self._read_body(max_bytes=128 * 1024)
            data = json.loads(raw.decode("utf-8")) if raw else {}
            if not isinstance(data, dict):
                data = {}
        except (ValueError, json.JSONDecodeError):
            self._send_json(400, {"error": "invalid_json", "message": "Expected valid JSON body."})
            return

        email = str(data.get("email") or "guest@velvetmic.app").strip()
        mode = str(data.get("mode") or "sandbox").strip().lower()
        pass_info = billing_db.create_pass(
            email=email,
            amount_cents=199,
            mode=mode,
            duration_seconds=LIFETIME_SECONDS,
        )

        resp: dict[str, Any] = {
            "ok": True,
            "pass_token": pass_info["pass_token"],
            "expires_at": pass_info["expires_at"],
            "remaining_seconds": pass_info["remaining_seconds"],
            "plan": "Lifetime Unlimited Studio VIP ($1.99 — One-Time)",
            "mode": pass_info["mode"],
        }
        checkout_url = os.environ.get("CHECKOUT_URL_1USD", "").strip()
        if checkout_url and mode != "sandbox":
            resp["checkout_url"] = checkout_url

        self._send_json(200, resp)

    def _handle_payment_webhook(self) -> None:
        secret = os.environ.get("WEBHOOK_SECRET", "").strip()
        try:
            payload = self._read_body(max_bytes=512 * 1024)
        except ValueError as exc:
            self._send_json(400, {"error": "invalid_payload", "message": str(exc)})
            return

        sig = (
            self.headers.get("X-Signature")
            or self.headers.get("X-Webhook-Signature")
            or self.headers.get("X-Hub-Signature-256")
            or ""
        )
        if not secret or not billing_db.verify_webhook_signature(payload, sig, secret):
            self._send_json(
                401,
                {"error": "invalid_signature", "message": "Webhook HMAC signature verification failed."},
            )
            return

        email = "customer@velvetmic.app"
        amount_cents = 100
        try:
            event = json.loads(payload.decode("utf-8")) if payload else {}
            if isinstance(event, dict):
                data_obj = event.get("data") if isinstance(event.get("data"), dict) else {}
                attrs = data_obj.get("attributes") if isinstance(data_obj.get("attributes"), dict) else {}
                email = str(
                    event.get("email")
                    or attrs.get("user_email")
                    or attrs.get("customer_email")
                    or email
                ).strip()
                if isinstance(event.get("amount_cents"), (int, float)):
                    amount_cents = int(event["amount_cents"])
                elif isinstance(attrs.get("total"), (int, float)):
                    amount_cents = int(attrs["total"])
        except (ValueError, json.JSONDecodeError):
            self._send_json(400, {"error": "invalid_json", "message": "Invalid webhook JSON body."})
            return

        pass_info = billing_db.create_pass(
            email=email,
            amount_cents=max(1, amount_cents),
            mode="webhook",
            duration_seconds=LIFETIME_SECONDS,
        )
        self._send_json(
            200,
            {
                "ok": True,
                "pass_token": pass_info["pass_token"],
                "expires_at": pass_info["expires_at"],
                "email": pass_info["email"],
            },
        )

    # ------------------------------------------------------------------
    # Safe static file serving (with Range support for <audio> scrubbing)
    # ------------------------------------------------------------------

    def _serve_static(self, route: str) -> None:
        rel = unquote(route).lstrip("/")
        if not rel or rel.endswith("/"):
            rel = f"{rel}index.html" if rel else "index.html"

        try:
            candidate = (FRONTEND_DIR / rel).resolve()
            candidate.relative_to(FRONTEND_DIR)
        except ValueError:
            self._send_json(403, {"error": "forbidden", "message": "Access denied."})
            return

        if not candidate.is_file():
            self._send_json(404, {"error": "not_found", "message": "Resource not found."})
            return

        ext = candidate.suffix.lower()
        mime = MIME_TYPES.get(ext, "application/octet-stream")
        file_size = candidate.stat().st_size
        range_header = self.headers.get("Range")

        try:
            if range_header and ext in (".wav", ".mp3", ".ogg"):
                match = re.match(r"^bytes=(\d*)-(\d*)$", range_header.strip())
                if match:
                    start_s, end_s = match.groups()
                    start = int(start_s) if start_s else 0
                    end = int(end_s) if end_s else file_size - 1
                    if start >= file_size or end < start:
                        self.send_response(416)
                        self._send_cors_headers()
                        self.send_header("Content-Range", f"bytes */{file_size}")
                        self.end_headers()
                        return
                    end = min(end, file_size - 1)
                    length = end - start + 1
                    with candidate.open("rb") as fh:
                        fh.seek(start)
                        chunk = fh.read(length)
                    self.send_response(206)
                    self._send_cors_headers()
                    self.send_header("Content-Type", mime)
                    self.send_header("Accept-Ranges", "bytes")
                    self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
                    self.send_header("Content-Length", str(len(chunk)))
                    self.end_headers()
                    self.wfile.write(chunk)
                    return

            data = candidate.read_bytes()
            self.send_response(200)
            self._send_cors_headers()
            self.send_header("Content-Type", mime)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-cache" if ext in (".html", ".js", ".css") else "public, max-age=3600")
            self.end_headers()
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass


# Alias for external imports expecting `ApiHandler`
ApiHandler = VelvetMicHandler
