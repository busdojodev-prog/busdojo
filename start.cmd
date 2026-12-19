@echo off
chcp 65001 >nul
rem BusDojo の Node-RED を起動する（初回は npm install してから）
cd /d "%~dp0"
rem package.json の依存が node_modules に 1 つでも無ければ npm install（新しい自作パッケージを足したときも）
node -e "const d=require('./package.json').dependencies;process.exit(Object.keys(d).every(k=>require('fs').existsSync('node_modules/'+k))?0:1)"
if errorlevel 1 (
  echo 準備: npm install を実行します...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo npm install に失敗しました
    pause
    exit /b 1
  )
)
if not exist "data" mkdir data
node node_modules\node-red\red.js --userDir . --settings settings.js
