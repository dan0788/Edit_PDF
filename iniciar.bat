@echo off
setlocal
cd /d "%~dp0"

if not exist ".venv\Scripts\python.exe" (
    echo Creando entorno virtual de Python...
    python -m venv .venv
    if errorlevel 1 (
        echo Error: No se pudo crear el entorno virtual. Verifica que Python este instalado.
        pause
        exit /b 1
    )
    echo Instalando dependencias...
    .venv\Scripts\python.exe -m pip install -r requirements.txt
    if errorlevel 1 (
        echo Error al instalar dependencias.
        pause
        exit /b 1
    )
)

echo Iniciando PDF Text Studio...
.venv\Scripts\python.exe app.py
pause
