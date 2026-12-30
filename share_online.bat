@echo off
title VelvetMic — Live Public HTTPS Share (Port 8081)
echo ============================================================
echo   Starting VelvetMic local server + Cloudflare HTTPS Tunnel
echo   Keep this window open while sharing your public link!
echo ============================================================
start "VelvetMic Server" cmd /k "cd /d %~dp0 && python server.py --port 8081"
timeout /t 2 /nobreak >nul
"C:\Users\namkh\.gemini\antigravity\scratch\bin\cloudflared.exe" tunnel --url http://127.0.0.1:8081 --no-autoupdate
