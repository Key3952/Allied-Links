@echo off
rem Starts the site on this computer: open http://localhost:3000. Settings are in config.txt.
cd /d "%~dp0"
if not exist node_modules call npm install --omit=dev
node src\server.js
pause
