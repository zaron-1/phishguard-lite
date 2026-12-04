@echo off
cd /d "%~dp0"
call node scripts/prepare-preview-env.mjs > env.log 2>&1
call .\node_modules\.bin\wrangler.cmd dev -c .output/server/wrangler.json --port 5501 > wrangler.log 2>&1
