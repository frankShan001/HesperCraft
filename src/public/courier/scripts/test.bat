@echo off
setlocal
cd /d "%~dp0.."
if "%~1"=="--emulator" (
  py -B tests\tls_emulator_smoke.py
  if errorlevel 1 exit /b 1
  exit /b 0
)
if "%~1"=="--emulator-bad-pin" (
  py -B tests\tls_emulator_smoke.py --bad-pin
  if errorlevel 1 exit /b 1
  exit /b 0
)
if "%~1"=="--emulator-bad-key-id" (
  py -B tests\tls_emulator_smoke.py --bad-key-id
  if errorlevel 1 exit /b 1
  exit /b 0
)
if "%~1"=="--emulator-native-bootstrap" (
  py -B tests\native_bootstrap_emulator.py
  if errorlevel 1 exit /b 1
  exit /b 0
)
if "%~1"=="--emulator-incomplete-key" (
  py -B tests\native_bootstrap_emulator.py --incomplete-key
  if errorlevel 1 exit /b 1
  exit /b 0
)
if "%~1"=="--emulator-ticket" (
  py -B tests\ticket_emulator_smoke.py
  if errorlevel 1 exit /b 1
  exit /b 0
)
if "%~1"=="--emulator-ticket-bad-pin" (
  py -B tests\ticket_emulator_smoke.py --bad-pin
  if errorlevel 1 exit /b 1
  exit /b 0
)
if "%~1"=="--emulator-ticket-wrong-scope" (
  py -B tests\ticket_emulator_smoke.py --wrong-scope
  if errorlevel 1 exit /b 1
  exit /b 0
)
if "%~1"=="--emulator-ticket-delayed-listener" (
  py -B tests\ticket_emulator_smoke.py --delayed-listener
  if errorlevel 1 exit /b 1
  exit /b 0
)
if "%~1"=="--emulator-ticket-bad-ca" (
  py -B tests\ticket_emulator_smoke.py --bad-ca
  if errorlevel 1 exit /b 1
  exit /b 0
)
if "%~1"=="--emulator-native-delayed-listener" (
  py -B tests\native_bootstrap_emulator.py --delayed-listener
  if errorlevel 1 exit /b 1
  exit /b 0
)
if "%~1"=="--emulator-recovery" (
  py -B tests\recovery_emulator_smoke.py
  if errorlevel 1 exit /b 1
  exit /b 0
)
if "%~1"=="--emulator-outbox" (
  py -B tests\reliable_outbox_emulator.py
  if errorlevel 1 exit /b 1
  exit /b 0
)
if "%~1"=="--emulator-resume-loss" (
  py -B tests\resume_loss_emulator.py --target-index 1 --device-port 19147 --output ..\..\local\soak\native-resume-loss\result.json
  if errorlevel 1 exit /b 1
  exit /b 0
)
node --import ./tests/ts-module-loader.mjs --test
if errorlevel 1 exit /b 1
py -3 -m unittest discover -s tests -p test_package_gate.py
if errorlevel 1 exit /b 1
exit /b 0
