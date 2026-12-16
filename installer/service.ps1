# The Windows service step of the installer, run as administrator (docs/install.md).
#
# It is never run from a file. scripts/service-command.ts builds it into the installer when the
# installer is built (filling in WinSW's pinned SHA-256 and the service definition), and the
# installer passes it whole on PowerShell's command line, with the details of this install (as hex)
# after it. So nothing that runs as administrator comes from, or is read from, a folder the person
# (or a program running as them) can change: WinSW is copied from the installer's temporary folder
# into an administrators-only folder in Program Files and checked against its pin THERE, after the
# copy; the service definition is written there from this script's own template; and the service is
# started, stopped and deleted with Windows' own sc.exe.
#
# Only cmdlet-free .NET calls are used: modules found through PSModulePath (which the person can
# set) are never loaded.
#
# Details, one per line: action, account, app folder, settings file, state folder, WinSW to copy.
# Actions: install, start, stop, uninstall, and check (prints the details back, for the tests).
param([string]$Hex)
$ErrorActionPreference = 'Stop'
if ($Hex -notmatch '^([0-9A-Fa-f]{4})+$') { exit 90 }
$text = -join (($Hex -split '(....)' -ne '') | ForEach-Object { [char][Convert]::ToInt32($_, 16) })
$f = $text.Split([char]10)
if ($f.Length -ne 6) { exit 91 }
$action = $f[0]; $account = $f[1]; $appDir = $f[2]; $configFile = $f[3]; $stateDir = $f[4]; $winswFrom = $f[5]
if ($action -eq 'check') { [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text))); exit 0 }

function Say([string]$t) { [Console]::WriteLine($t) }
function Fail([string]$t, [int]$code) {
  Say ''; Say $t; Say ''; Say 'Press Enter to close this window.'
  [void][Console]::ReadLine(); exit $code
}
function SidOf([string]$name) {
  if ($name.StartsWith('.\')) { $name = [Environment]::MachineName + $name.Substring(1) }
  try { return ([Security.Principal.NTAccount]::new($name)).Translate([Security.Principal.SecurityIdentifier]).Value } catch { return $null }
}
# WinSW and sc.exe run without the .NET settings a person can set in their environment (which the
# elevated process inherits), and WinSW unpacks its runtime into the administrators-only folder,
# not the person's temporary folder.
function Run([string]$file, [string]$arguments) {
  $info = [Diagnostics.ProcessStartInfo]@{ FileName = $file; Arguments = $arguments; UseShellExecute = $false }
  foreach ($name in @($info.EnvironmentVariables.Keys)) {
    if ($name -match '^(DOTNET_|COMPLUS_|CORECLR_|COR_)') { $info.EnvironmentVariables.Remove($name) }
  }
  $info.EnvironmentVariables['DOTNET_BUNDLE_EXTRACT_BASE_DIR'] = $dir
  $p = [Diagnostics.Process]::Start($info)
  $p.WaitForExit(); return $p.ExitCode
}

$id = 'MarkdownNotebook'
$sc = [IO.Path]::Combine([Environment]::GetFolderPath('System'), 'sc.exe')
$dir = [IO.Path]::Combine([Environment]::GetFolderPath('ProgramFiles'), 'Markdown Notebook Service')
$exe = [IO.Path]::Combine($dir, 'MarkdownNotebookService.exe')
$xml = [IO.Path]::Combine($dir, 'MarkdownNotebookService.xml')
$image = '"' + $exe + '"'
foreach ($p in @($appDir, $configFile, $stateDir)) {
  if ($p -notmatch '^[A-Za-z]:\\' -or $p -match '["%\x00-\x1f]') { Fail "Not a usable path: $p" 6 }
}
$node = $appDir.TrimEnd('\') + '\node\node.exe'

# The service only ever runs as this person's own account: as any other (LocalSystem, LocalService,
# someone else's), the files it runs from (in this person's own folder) would let them act as it.
$sid = SidOf $account
if (-not $sid -or $sid -notmatch '^S-1-5-21-\d+-\d+-\d+-\d+$') { Fail "The service runs only as a person's own Windows account, and $account is not one." 2 }

function Registered {
  $k = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey("SYSTEM\CurrentControlSet\Services\$id")
  if (-not $k) { return $null }
  try { return @{ Account = [string]$k.GetValue('ObjectName'); Image = [string]$k.GetValue('ImagePath', '', 'DoNotExpandEnvironmentNames') } } finally { $k.Close() }
}
# Ours: it runs as this person, from the administrators-only folder, the app in this install.
function Ours($s) {
  if (-not $s -or (SidOf $s.Account) -ne $sid -or $s.Image -ne $image -or -not [IO.File]::Exists($xml)) { return $false }
  try { return ([xml][IO.File]::ReadAllText($xml)).service.executable -eq $node } catch { return $false }
}
function Wait([string]$state) {
  [void][Reflection.Assembly]::Load('System.ServiceProcess, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')
  $c = [ServiceProcess.ServiceController]::new($id)
  try { $c.WaitForStatus($state, [TimeSpan]::FromSeconds(30)) } catch { } finally { $c.Dispose() }
}

$s = Registered
switch ($action) {
  'stop' {
    if (-not $s) { exit 0 }
    if (-not (Ours $s)) { Fail 'The Markdown Notebook service on this computer is not this install''s: it was left as it is.' 3 }
    [void](Run $sc "stop $id"); Wait 'Stopped'; exit 0
  }
  'start' {
    if (-not (Ours $s)) { Fail 'The Markdown Notebook service on this computer is not this install''s: it was left as it is.' 3 }
    if ((Run $sc "start $id") -ne 0) { Fail 'The service did not start. Its log is in the service-logs folder of Markdown Notebook''s state folder.' 4 }
    exit 0
  }
  'uninstall' {
    if (-not $s) { exit 0 }
    if (-not (Ours $s)) { Fail 'The Markdown Notebook service on this computer is not this install''s: it was left as it is.' 3 }
    [void](Run $sc "stop $id"); Wait 'Stopped'
    if ((Run $sc "delete $id") -ne 0) { Fail 'The service could not be removed.' 5 }
    foreach ($file in [IO.Directory]::GetFiles($dir)) { [IO.File]::Delete($file) }
    [IO.Directory]::Delete($dir)
    exit 0
  }
  'install' {
    if ($s -and -not (Ours $s)) { Fail 'Another Markdown Notebook service is already on this computer (another person''s, or set up by hand). It was left as it is; only one can run.' 3 }
    if (-not [IO.File]::Exists($node)) { Fail 'Markdown Notebook''s files are not where the installer put them.' 6 }
    if ($s) { [void](Run $sc "stop $id"); Wait 'Stopped' }
    [void][IO.Directory]::CreateDirectory($dir)
    [IO.File]::Copy($winswFrom, $exe, $true)
    $hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([IO.File]::ReadAllBytes($exe))).Replace('-', '').ToLowerInvariant()
    if ($hash -ne '__WINSW_SHA256__') { [IO.File]::Delete($exe); Fail 'WinSW does not match the copy the installer was built with: the service was not installed.' 7 }
    $e = [Security.SecurityElement]
    $definition = @'
__XML_TEMPLATE__
'@
    $definition = $definition.Replace('__APP__', $e::Escape($appDir)).Replace('__CONFIG__', $e::Escape($configFile)).Replace('__STATE__', $e::Escape($stateDir))
    [IO.File]::WriteAllText($xml, $definition, [Text.UTF8Encoding]::new($false))
    if (-not $s) {
      Say 'Markdown Notebook will run as a Windows service, under your own Windows account,'
      Say "so it reaches your notes and settings. When asked, type this account: $account"
      Say 'and its password, then Y to let it run as a service. Windows keeps the password;'
      Say 'it is not written to any file.'
      Say ''
      if ((Run $exe 'install /p') -ne 0) { Fail 'The service was not installed. Markdown Notebook still works from its icon in the notification area.' 8 }
      $s = Registered
      if (-not $s -or (SidOf $s.Account) -ne $sid) {
        [void](Run $sc "delete $id")
        Fail "The service must run as $account, the account installing it. It was removed; try again with that account." 2
      }
      # Quoted, so Windows never reads the path in pieces at its spaces.
      if ($s.Image -ne $image) {
        $k = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey("SYSTEM\CurrentControlSet\Services\$id", $true)
        try { $k.SetValue('ImagePath', $image, [Microsoft.Win32.RegistryValueKind]::ExpandString) } finally { $k.Close() }
      }
    }
    if ((Run $sc "start $id") -ne 0) { Fail 'The service was installed but did not start. Its log is in the service-logs folder of Markdown Notebook''s state folder.' 4 }
    exit 0
  }
}
exit 92
