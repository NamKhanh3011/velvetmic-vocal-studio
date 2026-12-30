@echo off
title VelvetMic — Live Permanent Cloudflare VPC Connection (Port 8081)
echo ========================================================================
echo   Permanent Live URL : https://velvetmic.namkhanh3011.workers.dev
echo   Local Server       : http://127.0.0.1:8081
echo   Keep this window open for full Python STFT Pitch-Polish acceleration!
echo ========================================================================
start "VelvetMic Server" cmd /k "cd /d %~dp0 && python server.py --port 8081"
timeout /t 2 /nobreak >nul
"C:\Users\namkh\.gemini\antigravity\scratch\bin\cloudflared.exe" tunnel --no-autoupdate run --protocol quic --token-file "C:\Users\namkh\.gemini\antigravity\scratch\bin\.cf_tunnel_token"
