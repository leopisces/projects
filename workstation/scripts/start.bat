@echo off
chcp 65001 >nul
cd /d "%~dp0.."

rem 有打包好的 exe 就直接跑 exe（C/S 桌面客户端）；否则走 npm start（Electron 开发模式）
if exist "release\Workstation.exe" (
  start "" "release\Workstation.exe"
  exit /b 0
)

if not exist node_modules (
  echo [workstation] 首次运行，安装依赖...
  call npm install || exit /b 1
)

call npm start
