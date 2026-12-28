# Cross-platform installer wrapper for Windows (calls scripts/install_tts.py).
# Usage examples:
#   powershell -ExecutionPolicy Bypass -File .\install.ps1
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 --project C:\work\Assistant
$ErrorActionPreference = "Stop"
$Dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$script = Join-Path $Dir "scripts\install_tts.py"
if (Get-Command py -ErrorAction SilentlyContinue) {
  & py -3 $script @args
} elseif (Get-Command python -ErrorAction SilentlyContinue) {
  & python $script @args
} else {
  Write-Error "Python 3 not found. Install it from https://www.python.org/downloads/ (check 'Add python.exe to PATH') and retry."
  exit 1
}
exit $LASTEXITCODE
