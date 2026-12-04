@echo off
cd /d "%~dp0"
taskkill /F /IM wrangler.exe >nul 2>&1
taskkill /F /IM node.exe >nul 2>&1
timeout /t 3 >nul
echo Building...
call npm run build > build.log 2>&1
if %errorlevel% neq 0 (
    echo BUILD FAILED - see build.log
    exit /b 1
)
echo Build complete. Starting server on port 5501...
call node scripts/prepare-preview-env.mjs > env.log 2>&1
call .\node_modules\.bin\wrangler.cmd dev -c .output/server/wrangler.json --port 5501 > wrangler.log 2>&1
