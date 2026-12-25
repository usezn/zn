# Shared helpers for the Windows end-to-end scripts (dot-sourced). Every value is fake.
Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'

function Write-Utf8NoBom([string]$Path, [string]$Text) {
  [IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

# Runs a command line through cmd.exe with stdin closed, output to files and a timeout.
# Returns the exit code (124 on timeout; the whole process tree is killed).
function Invoke-Logged([string]$CommandLine, [string]$OutFile, [string]$ErrFile, [int]$TimeoutSec, [string]$WorkDir) {
  $line = "$CommandLine < NUL > `"$OutFile`" 2> `"$ErrFile`""
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'cmd.exe'
  $psi.Arguments = "/d /s /c `"$line`""
  $psi.WorkingDirectory = $WorkDir
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $p = [System.Diagnostics.Process]::Start($psi)
  if (-not $p.WaitForExit($TimeoutSec * 1000)) {
    & taskkill.exe /T /F /PID $p.Id | Out-Null
    return 124
  }
  return $p.ExitCode
}

function Start-Node([string[]]$NodeArgs, [string]$OutFile, [string]$ErrFile) {
  $q = ($NodeArgs | ForEach-Object { '"' + $_ + '"' }) -join ' '
  return Start-Process -FilePath node -ArgumentList $q -PassThru -WindowStyle Hidden -RedirectStandardOutput $OutFile -RedirectStandardError $ErrFile
}

function Wait-File([string]$Path, [int]$Seconds) {
  for ($i = 0; $i -lt ($Seconds * 5); $i++) { if (Test-Path $Path) { return $true }; Start-Sleep -Milliseconds 200 }
  return (Test-Path $Path)
}

# The scripted task runs `python3 ...` as the command the user does not approve.
# Windows has no `python3`: when a Python is installed, put a copy of python.exe
# named python3.exe in the run's bin folder so the same command is found (zn
# declines it before it would start). Returns $true when python3 now resolves.
function Ensure-Python3([string]$BinDir) {
  if (Get-Command python3.exe -ErrorAction SilentlyContinue) { return $true }
  $py = Get-Command python.exe -ErrorAction SilentlyContinue | Where-Object { $_.Source -notlike '*\WindowsApps\*' } | Select-Object -First 1
  if (-not $py) { return $false }
  Copy-Item $py.Source (Join-Path $BinDir 'python3.exe') -Force
  return $true
}

# The test vault of a run is the one of the account, in its .zn folder: the hooks and `zn run` use that one, and neither
# HOME, USERPROFILE nor ZN_HOME moves it (see account_vault.sh). An account that already has the folder is refused and
# nothing in it is touched: run this in an account made for the test, or on a throw-away machine.
$script:AccountZnMade = $null

# Makes the folder and returns its path, for ZN_HOME.
function Open-AccountVault {
  $dir = [string](& node -p "require('path').join(require('os').userInfo().homedir, '.zn')")
  if ($dir -notmatch '^[A-Za-z]:\\.+\\\.zn$') { throw "end-to-end run: no home folder for this account (got $dir)" }
  if (Test-Path -LiteralPath $dir) {
    throw "end-to-end run: $dir is already there. The run needs the vault of the account to itself, and deletes it when it ends. Run it in an account made for the test, or on a throw-away machine."
  }
  New-Item -ItemType Directory -Path $dir -ErrorAction Stop | Out-Null
  $script:AccountZnMade = $dir
  return $dir
}

# Deletes that folder, only if this run made it. The vault has just been stopped and can hold its files a moment longer.
function Close-AccountVault {
  if (-not $script:AccountZnMade) { return }
  $dir = $script:AccountZnMade
  $script:AccountZnMade = $null
  for ($i = 0; $i -lt 25 -and (Test-Path -LiteralPath $dir); $i++) {
    if ($i -gt 0) { Start-Sleep -Milliseconds 200 }
    Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $dir) { throw "end-to-end run: $dir could not be deleted" }
}

function Stop-Tree($Proc) {
  if ($Proc -and -not $Proc.HasExited) { & taskkill.exe /T /F /PID $Proc.Id | Out-Null }
}
