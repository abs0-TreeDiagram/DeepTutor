@echo off
setlocal
chcp 65001 >nul
set "PYTHONUTF8=1"
set "PYTHONNOUSERSITE=1"
set "DT_PYTHON=%~dp0..\..\..\.venv\Scripts\python.exe"
if not exist "%DT_PYTHON%" (
    echo 当前仓库没有 .venv 环境。请先安装电脑版 DeepTutor 的 Python 依赖。
    pause
    exit /b 1
)
"%DT_PYTHON%" -B "%~dp0desktop.py"
if errorlevel 1 (
    echo 资料交换工具未正常退出。请核对 Python 环境和上面的错误信息。
    pause
    exit /b 1
)
endlocal
