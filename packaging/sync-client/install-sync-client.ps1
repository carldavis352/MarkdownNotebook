<#
  Installs the Markdown Notebook sync client on this Windows computer.

  The client keeps a folder here (the one you edit in Obsidian or another
  editor) in step with a notebook on your Markdown Notebook server, over
  Tailscale. It talks only to the server's address; no cloud service.

  What it does:
    1. Checks that Node.js 22 or newer is installed.
    2. Copies sync-client.mjs and your sync-client.json to -InstallDir
       (default: %LOCALAPPDATA%\Markdown Notebook Sync).
    3. Runs ONE sync pass in front of you and prints what it did, so you see
       it working (or exactly why not) before anything runs in the background.
    4. Registers a scheduled task, "Markdown Notebook Sync", that starts the
       client when you sign in, as you (no administrator rights needed), with
       no window, and starts it again if it ever stops.

  Run it from a normal (not elevated) PowerShell in this folder:
      powershell -ExecutionPolicy Bypass -File .\install-sync-client.ps1

  Copy sync-client.example.json to sync-client.json and edit it first.
  To remove the task (your files and notes are left alone):
      powershell -ExecutionPolicy Bypass -File .\install-sync-client.ps1 -Uninstall

  This file is plain ASCII on purpose: Windows PowerShell 5.1 reads a file
  without a byte-order mark in the system code page.
#>
[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Markdown Notebook Sync'),
  [string]$Config = '',
  [string]$TaskName = 'Markdown Notebook Sync',
  # Install the files and run one pass, but do not register the background task.
  [switch]$NoTask,
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

function Say($msg) { Write-Host $msg }
function Fail($msg) { Write-Host ''; Write-Host "FAILED: $msg" -ForegroundColor Red; exit 1 }

if ($Uninstall) {
  $task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($task) {
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Say "Removed the '$TaskName' task. The files in $InstallDir were left in place."
  } else {
    Say "No '$TaskName' task is registered."
  }
  exit 0
}

# 1. Node.js
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Fail ("Node.js is not installed (or not on PATH). Install the LTS version, then run this again:`n" +
        "    winget install -e --id OpenJS.NodeJS.LTS")
}
$version = (& $node.Source --version).Trim()
$major = [int]($version.TrimStart('v').Split('.')[0])
if ($major -lt 22) { Fail "Node.js $version is too old; 22 or newer is needed (winget upgrade OpenJS.NodeJS.LTS)." }
Say "Node.js $version at $($node.Source)"

# 2. Files
$bundle = Join-Path $here 'sync-client.mjs'
if (-not (Test-Path $bundle)) { $bundle = Join-Path $here 'dist\sync-client.mjs' }
if (-not (Test-Path $bundle)) {
  Fail "sync-client.mjs is not next to this script. Use the sync client zip from a release, or build it in a copy of the repository with: npm run build:sync-client"
}
if (-not $Config) { $Config = Join-Path $here 'sync-client.json' }
if (-not (Test-Path $Config)) {
  Fail "No settings at $Config. Copy sync-client.example.json to sync-client.json, set the server and the folder, and run this again."
}
try { $cfg = Get-Content $Config -Raw | ConvertFrom-Json } catch { Fail "$Config is not valid JSON: $($_.Exception.Message)" }
foreach ($f in $cfg.folders) {
  if (-not (Test-Path $f.path)) {
    Say "Note: $($f.path) is not there yet. The client will make it and fill it from the server."
  }
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
Copy-Item $bundle (Join-Path $InstallDir 'sync-client.mjs') -Force
$installedConfig = Join-Path $InstallDir 'sync-client.json'
if ((Resolve-Path $Config).Path -ne $installedConfig) { Copy-Item $Config $installedConfig -Force }
Say "Installed to $InstallDir"

# 3. One pass, in front of you
Say ''
Say "Running one sync pass with $($cfg.server) ..."
& $node.Source (Join-Path $InstallDir 'sync-client.mjs') --config $installedConfig --once
if ($LASTEXITCODE -ne 0) {
  Fail ("The first pass did not finish (see above). Is Tailscale connected, and is the server's app " +
        "running? Try opening $($cfg.server)/api/health in a browser.")
}

if ($NoTask) { Say ''; Say 'Skipped the background task (-NoTask).'; exit 0 }

# 4. The background task
# conhost --headless runs node with no console window at all, so nothing flashes at sign-in and
# there is no window to close by accident.
$conhost = Join-Path $env:WINDIR 'System32\conhost.exe'
$arguments = "--headless `"$($node.Source)`" `"$(Join-Path $InstallDir 'sync-client.mjs')`" --config `"$installedConfig`""
$action = New-ScheduledTaskAction -Execute $conhost -Argument $arguments -WorkingDirectory $InstallDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
  -Description 'Keeps notebook folders in step with a Markdown Notebook server over Tailscale.' | Out-Null
Start-ScheduledTask -TaskName $TaskName
Start-Sleep -Seconds 3

$state = (Get-ScheduledTask -TaskName $TaskName).State
$log = Join-Path $InstallDir 'sync-state\sync-client.log'
Say ''
Say "The '$TaskName' task is $state. It starts whenever you sign in and runs in the background."
if (Test-Path $log) {
  Say "Log: $log"
  Get-Content $log -Tail 5 | ForEach-Object { Say "  $_" }
}
Say ''
Say 'Edit notes as usual: changes reach the server within a few seconds, and changes'
Say 'made on the server (in the app, or by another computer) arrive here the same way.'
