@echo off
title VelvetMic Vocal Studio Server
cd /d "%~dp0"
echo Starting VelvetMic on http://127.0.0.1:8081 ...
start "" http://127.0.0.1:8081
python server.py --port 8081
pause
