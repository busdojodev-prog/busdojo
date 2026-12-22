@echo off
chcp 65001 >nul
rem BusDojo の Node-RED を起動する（初回は npm install してから）
cd /d "%~dp0"
rem Node.js が無い・古いときは、npm install に進む前に止めて理由を出す
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js が見つかりません。https://nodejs.org/ から Node.js 22.9 以上を入れて、もう一度 start.cmd を開いてください
  echo AI に頼むこともできます。このフォルダを AI で開いて「BusDojo を使えるように準備して」と頼んでください
  pause
  exit /b 1
)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=9)?0:1)"
if errorlevel 1 (
  for /f %%v in ('node -v') do echo Node.js %%v は古いです。https://nodejs.org/ から Node.js 22.9 以上を入れて、もう一度 start.cmd を開いてください
  pause
  exit /b 1
)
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
