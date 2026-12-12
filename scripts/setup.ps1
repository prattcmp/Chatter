# First-run setup for Windows. Installs what's missing (Node through fnm, and
# pnpm), asking first, then installs the dependencies and runs
# scripts/setup.mjs (.env, APP_KEY, database). Safe to run again.
#
#   powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 -Yes    (don't ask)
#
# Written for Windows PowerShell 5.1, which every Windows 10 and 11 has.
# Keep this file ASCII: 5.1 misreads other characters in files without a BOM.

param([switch]$Yes)

$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)

$MinNodeMajor = 24
$NodeVersion = (Get-Content .nvmrc -Raw).Trim()
$PnpmVersion = ((Get-Content package.json -Raw | ConvertFrom-Json).packageManager -replace '^pnpm@', '')

function Fail([string]$Message) {
  Write-Host "[x] $Message" -ForegroundColor Red
  exit 1
}

function Ok([string]$Message) {
  Write-Host "OK  $Message" -ForegroundColor Green
}

function Confirm-Step([string]$Question) {
  if ($Yes) { return $true }
  $reply = Read-Host "$Question [Y/n]"
  # End of input means no, never the default yes.
  if ($null -eq $reply) { return $false }
  return ($reply -eq '' -or $reply -match '^[Yy]')
}

function Test-Command([string]$Name) {
  return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Get-NodeMajor {
  if (-not (Test-Command node)) { return 0 }
  return [int](& node -p "process.versions.node.split('.')[0]")
}

# Pick up PATH changes from installers that ran after this window opened.
function Update-SessionPath {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  # Appended, so the Node that fnm put first in this session stays first.
  $env:Path = "$env:Path;$machine;$user"
}

# Puts a folder on the user's PATH for good, so new terminals find it without
# a PowerShell profile (profiles don't run under the default execution policy).
function Add-UserPath([string]$Dir) {
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not $user) { $user = '' }
  $parts = $user -split ';' | Where-Object { $_ -ne '' }
  if ($parts -notcontains $Dir) {
    [Environment]::SetEnvironmentVariable('Path', (@($Dir) + $parts) -join ';', 'User')
  }
}

function Assert-ExitCode([string]$What) {
  if ($LASTEXITCODE -ne 0) { Fail "$What failed (see above)." }
}

$installedNode = $false

# 1. Node
if ((Get-NodeMajor) -ge $MinNodeMajor) {
  Ok "Node $(node -v)"
} else {
  $oldNode = $null
  if (Test-Command node) {
    $oldNode = (Get-Command node).Source
    Write-Host "Chatter needs Node $MinNodeMajor or newer; this computer has $(node -v)."
  } else {
    Write-Host "Chatter needs Node.js, which isn't installed."
  }

  if (-not (Test-Command fnm)) {
    if (-not (Confirm-Step "Install fnm (a Node version manager) and Node $NodeVersion with it?")) {
      Fail "Install Node $MinNodeMajor or newer from https://nodejs.org and run this again."
    }
    if (-not (Test-Command winget)) {
      Fail "winget isn't available. Install 'App Installer' from the Microsoft Store, or Node $MinNodeMajor+ from https://nodejs.org, and run this again."
    }
    winget install --id Schniz.fnm --exact --accept-source-agreements --accept-package-agreements
    Assert-ExitCode 'Installing fnm'
    Update-SessionPath
    if (-not (Test-Command fnm)) { Fail 'fnm was installed but cannot be found. Open a new terminal and run this again.' }
  } elseif (-not (Confirm-Step "Install Node $NodeVersion with fnm?")) {
    Fail "Install Node $MinNodeMajor or newer and run this again."
  }

  fnm env --shell powershell | Out-String | Invoke-Expression
  fnm install $NodeVersion; Assert-ExitCode 'Installing Node'
  fnm use $NodeVersion; Assert-ExitCode 'Switching to Node'
  fnm default $NodeVersion; Assert-ExitCode 'Setting the default Node'

  # fnm's "default" alias folder holds node.exe, npm and global tools such as
  # pnpm. Putting it on PATH gives every new terminal Node.
  # (`fnm env` above set FNM_DIR.)
  Add-UserPath (Join-Path $env:FNM_DIR 'aliases\default')
  $installedNode = $true

  if ((Get-NodeMajor) -lt $MinNodeMajor) { Fail "Node $NodeVersion was installed but isn't active. Open a new terminal and run this again." }
  Ok "Node $(node -v)"

  # Windows searches the system PATH before the user's, so an older Node from
  # nodejs.org's installer would still win in new terminals.
  $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  if ($oldNode -and $machinePath -like "*$(Split-Path -Parent $oldNode)*") {
    Write-Host "Note: new terminals will still find the older Node at $oldNode." -ForegroundColor Yellow
    Write-Host '      Uninstall it (Settings > Apps) so they use Node from fnm.' -ForegroundColor Yellow
  }
}

# 2. pnpm (any recent pnpm switches itself to the version package.json asks for)
if (Test-Command pnpm) {
  Ok "pnpm $(pnpm -v)"
} else {
  if (-not (Confirm-Step "Install pnpm $PnpmVersion (the package manager Chatter uses)?")) {
    Fail 'Install pnpm (https://pnpm.io/installation) and run this again.'
  }
  npm install -g "pnpm@$PnpmVersion"; Assert-ExitCode 'Installing pnpm'
  Update-SessionPath
  if (-not (Test-Command pnpm)) { Fail 'pnpm was installed but cannot be found. Open a new terminal and run this again.' }
  Ok "pnpm $(pnpm -v)"
}

# 3. Dependencies, .env, APP_KEY, database
Write-Host '... Installing dependencies'
pnpm install; Assert-ExitCode 'pnpm install'
node scripts/setup.mjs; Assert-ExitCode 'Setup'

if ($installedNode) {
  Write-Host ''
  Write-Host 'Node was just installed: open a NEW terminal in this folder before running pnpm dev.' -ForegroundColor Yellow
}
