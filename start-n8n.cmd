@echo off
setlocal
set "BASE_DIR=%~dp0.local-n8n"
set "NODE_DIR=%BASE_DIR%\node-v22.14.0-win-x64"
set "N8N_APP_DIR=%BASE_DIR%\n8n-app"
set "N8N_USER_FOLDER=%BASE_DIR%\n8n-data"
set "N8N_SECURE_COOKIE=false"
set "PATH=%NODE_DIR%;%N8N_APP_DIR%\node_modules\.bin;%PATH%"

echo Starting local self-hosted n8n using Node 22.14.0 LTS...
echo Backend API expected at: http://localhost:3000
echo n8n Editor will open at: http://localhost:5678
echo.
"%NODE_DIR%\node.exe" "%N8N_APP_DIR%\node_modules\n8n\bin\n8n" start
