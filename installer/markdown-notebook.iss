; Markdown Notebook for Windows: the app, Node.js and a small tray program in one installer.
; Built by scripts/build-installer.ts, which stages the files and passes the defines below:
;   ISCC /DAppVersion=1.2.3 /DVersionInfo=1.2.3.0 /DStageDir=<stage> /DOutputDir=<output> installer\markdown-notebook.iss
;
; It installs for the current user and needs no administrator. One option, off by default, also
; runs it as a Windows service (with WinSW): that step alone asks for an administrator. It asks where the notes are kept,
; and writes the settings to %LOCALAPPDATA%\Markdown Notebook\config.json, with the version history
; beside them (outside the notes folder). Uninstalling never deletes notes, settings or history.
;
; Without questions:  markdown-notebook-setup-1.2.3.exe /SILENT /NOTESDIR="D:\Notes"

#ifndef AppVersion
  #define AppVersion "0.0.0-development"
#endif
#ifndef VersionInfo
  #define VersionInfo "0.0.0.0"
#endif
#ifndef StageDir
  #define StageDir "output\stage"
#endif
#ifndef OutputDir
  #define OutputDir "output"
#endif

[Setup]
AppId={{8E4C2F57-3B1D-4A8E-9C64-7D2A15F0B9E3}
AppName=Markdown Notebook
AppVersion={#AppVersion}
AppVerName=Markdown Notebook {#AppVersion}
AppPublisher=Markdown Notebook contributors
AppPublisherURL=https://github.com/carldavis352/MarkdownNotebook
DefaultDirName={autopf}\Markdown Notebook
DisableDirPage=no
DisableProgramGroupPage=yes
OutputDir={#OutputDir}
OutputBaseFilename=markdown-notebook-setup-{#AppVersion}
Compression=lzma2/max
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
WizardStyle=modern
LicenseFile={#StageDir}\app\LICENSE
SetupIconFile=markdown-notebook.ico
VersionInfoVersion={#VersionInfo}
UninstallDisplayName=Markdown Notebook
UninstallDisplayIcon={app}\MarkdownNotebook.exe
SetupLogging=yes

[Tasks]
Name: "startup"; Description: "Start Markdown Notebook when I sign in (it waits in the notification area)"
Name: "desktop"; Description: "Put a shortcut on the desktop"; Flags: unchecked
Name: "service"; Description: "Run it as a Windows service, from start-up even before anyone signs in (needs an administrator, and asks which Windows account runs it)"; Flags: unchecked

[InstallDelete]
; What an older version left behind: replaced whole, so no stale file is ever loaded.
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\node"

[Files]
Source: "{#StageDir}\node\*"; DestDir: "{app}\node"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#StageDir}\app\*"; DestDir: "{app}\app"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#StageDir}\MarkdownNotebook.exe"; DestDir: "{app}"; Flags: ignoreversion
; The MCP server for AI apps (docs/mcp-server.md): an AI app starts it, with the bundled Node.js.
Source: "{#StageDir}\markdown-notebook-mcp.cmd"; DestDir: "{app}"; Flags: ignoreversion
; WinSW, for the Windows service option (docs/install.md): never installed in the app's folder. The
; service step copies it from the installer's temporary folder into an administrators-only folder.
Source: "{#StageDir}\service\MarkdownNotebookService.exe"; Flags: dontcopy
Source: "{#StageDir}\service\WinSW-LICENSE.txt"; DestDir: "{app}\app\licenses"; DestName: "winsw.txt"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Markdown Notebook"; Filename: "{app}\MarkdownNotebook.exe"
Name: "{autodesktop}\Markdown Notebook"; Filename: "{app}\MarkdownNotebook.exe"; Tasks: desktop

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "Markdown Notebook"; ValueData: """{app}\MarkdownNotebook.exe"" --background"; Tasks: startup; Flags: uninsdeletevalue
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "Markdown Notebook"; Tasks: not startup; Flags: deletevalue

[Run]
Filename: "{app}\MarkdownNotebook.exe"; Description: "Open Markdown Notebook"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{app}\MarkdownNotebook.exe"; Parameters: "--quit"; Flags: runhidden waituntilterminated; RunOnceId: "QuitMarkdownNotebook"

[UninstallDelete]
; Only the server's log. Never the notes, the settings or the version history.
Type: files; Name: "{localappdata}\Markdown Notebook\server.log"
Type: filesandordirs; Name: "{localappdata}\Markdown Notebook\service-logs"

[Code]
var
  NotesPage: TInputDirWizardPage;
  { The service was there before this install (an update), and was stopped for it. }
  ServiceWasInstalled: Boolean;

const
  ServiceId = 'MarkdownNotebook';

function SettingsDir: String;
begin
  Result := ExpandConstant('{localappdata}\Markdown Notebook');
end;

function ConfigPath: String;
begin
  Result := SettingsDir + '\config.json';
end;

{ The elevated step's script, built into this installer (scripts/service-command.ts). }
#include AddBackslash(StageDir) + "service-command.iss"

{ Whether a Windows service of this name is installed. Asking needs no administrator. }
function ServiceInstalled: Boolean;
var
  Code: Integer;
begin
  Result := Exec(ExpandConstant('{sys}\sc.exe'), 'query ' + ServiceId, '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
end;

{ Text as service.ps1 writes it into the service definition ([Security.SecurityElement]::Escape):
  a folder named O'Brien is written there as O&apos;Brien. }
function XmlEscape(S: String): String;
begin
  Result := S;
  StringChangeEx(Result, '&', '&amp;', True);
  StringChangeEx(Result, '<', '&lt;', True);
  StringChangeEx(Result, '>', '&gt;', True);
  StringChangeEx(Result, '"', '&quot;', True);
  StringChangeEx(Result, '''', '&apos;', True);
end;

{ Whether the service is this install's: it runs the node.exe in this app folder. (Another person's
  install on this computer may have one; it is left alone. The elevated step checks the account too.) }
function ServiceIsOurs: Boolean;
var
  Lines: TArrayOfString;
  Wanted: String;
  I: Integer;
begin
  Result := False;
  { The definition is UTF-8, which LoadStringsFromFile reads as such (LoadStringFromFile gives bytes). }
  if not ServiceInstalled or not LoadStringsFromFile(ExpandConstant('{commonpf}\Markdown Notebook Service\MarkdownNotebookService.xml'), Lines) then
    exit;
  Wanted := '<executable>' + XmlEscape(RemoveBackslashUnlessRoot(ExpandConstant('{app}'))) + '\node\node.exe</executable>';
  for I := 0 to GetArrayLength(Lines) - 1 do
    if Pos(Wanted, Lines[I]) > 0 then
      Result := True;
end;

{ Each UTF-16 unit as four hex digits, so no character in a path can mean anything on the command line. }
function HexOf(S: String): String;
var
  I: Integer;
begin
  Result := '';
  for I := 1 to Length(S) do
    Result := Result + Format('%.4x', [Ord(S[I])]);
end;

{
  The service step, as administrator: Windows' own PowerShell, with the script built into this
  installer and this install's details as hex on its command line. Nothing it runs or reads as
  administrator comes from a folder this person can change, apart from WinSW, which it checks
  against its pin after copying it to an administrators-only folder. See installer/service.ps1.
}
function RunServiceStep(Step: String): Boolean;
var
  Code: Integer;
  WinSW: String;
begin
  WinSW := '-';
  if Step = 'install' then
  begin
    ExtractTemporaryFile('MarkdownNotebookService.exe');
    WinSW := ExpandConstant('{tmp}\MarkdownNotebookService.exe');
  end;
  Result := ShellExec('runas', ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    ServiceCommandHead + HexOf(Step + #10 + GetEnv('USERDOMAIN') + '\' + GetUserNameString + #10 + RemoveBackslashUnlessRoot(ExpandConstant('{app}')) + #10 +
      ConfigPath + #10 + SettingsDir + #10 + WinSW) + ServiceCommandTail,
    '', SW_SHOW, ewWaitUntilTerminated, Code) and (Code = 0);
end;

{ An update: a notes folder was chosen before, and stays as it is. }
function HasNotesFolder: Boolean;
var
  Lines: TArrayOfString;
  Text: String;
  I: Integer;
begin
  Result := False;
  if not LoadStringsFromFile(ConfigPath, Lines) then
    exit;
  Text := '';
  for I := 0 to GetArrayLength(Lines) - 1 do
    Text := Text + Lines[I] + ' ';
  { "notesRoot", a colon and a folder that isn't empty, however it is spaced (the file may be edited by hand). }
  I := Pos('"notesRoot"', Text);
  if I = 0 then
    exit;
  I := I + Length('"notesRoot"');
  while (I <= Length(Text)) and ((Text[I] = ' ') or (Text[I] = #9)) do
    I := I + 1;
  if (I > Length(Text)) or (Text[I] <> ':') then
    exit;
  I := I + 1;
  while (I <= Length(Text)) and ((Text[I] = ' ') or (Text[I] = #9)) do
    I := I + 1;
  Result := (I < Length(Text)) and (Text[I] = '"') and (Text[I + 1] <> '"');
end;

procedure InitializeWizard;
begin
  NotesPage := CreateInputDirPage(wpSelectDir, 'Where should your notes be kept?',
    'Choose the folder for your notes. Each note is a plain Markdown (.md) file in it.',
    'To have your notes in the cloud and on your other computers, choose a folder inside OneDrive or Dropbox: they sync it for you. ' +
    'A folder that already has Markdown notes is fine; nothing in it is changed or deleted. It is kept when Markdown Notebook is updated or uninstalled.' + #13#10#13#10 +
    'To choose another folder, click Browse.', False, 'Notes');
  NotesPage.Add('');
  NotesPage.Values[0] := ExpandConstant('{param:NOTESDIR|{userdocs}\Notes}');
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (PageID = NotesPage.ID) and HasNotesFolder;
end;

{ Why a folder can't be used, or nothing. }
function NotesFolderProblem(Folder: String): String;
var
  App: String;
begin
  Result := '';
  Folder := AddBackslash(Lowercase(Folder));
  App := AddBackslash(Lowercase(WizardDirValue));
  if (Length(Folder) < 5) or not ((Copy(Folder, 2, 2) = ':\') or (Copy(Folder, 1, 2) = '\\')) or (Pos('"', Folder) > 0) then
    Result := 'Choose a folder with a full path, like D:\Notes, and not a whole drive.'
  else if Pos(App, Folder) = 1 then
    Result := 'Choose a folder outside the program''s own folder: that one is replaced with each update.';
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Problem: String;
begin
  Result := True;
  if CurPageID = NotesPage.ID then
  begin
    Problem := NotesFolderProblem(Trim(NotesPage.Values[0]));
    if Problem <> '' then
    begin
      SuppressibleMsgBox(Problem, mbError, MB_OK, IDOK);
      Result := False;
    end;
  end;
end;

function UpdateReadyMemo(Space, NewLine, MemoUserInfoInfo, MemoDirInfo, MemoTypeInfo, MemoComponentsInfo, MemoGroupInfo, MemoTasksInfo: String): String;
begin
  Result := MemoDirInfo;
  if not HasNotesFolder then
    Result := Result + NewLine + NewLine + 'Notes folder:' + NewLine + Space + Trim(NotesPage.Values[0]);
  if MemoTasksInfo <> '' then
    Result := Result + NewLine + NewLine + MemoTasksInfo;
end;

{ A running copy is asked to quit before its files are replaced. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
begin
  Result := '';
  if not HasNotesFolder then
    Result := NotesFolderProblem(Trim(NotesPage.Values[0]));
  if (Result = '') and FileExists(ExpandConstant('{app}\MarkdownNotebook.exe')) then
    if not Exec(ExpandConstant('{app}\MarkdownNotebook.exe'), '--quit', '', SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
      Result := 'Markdown Notebook is still running. Quit it from its icon in the notification area, then try again.';
  { The service runs the files being replaced: it is stopped first, and started again afterwards. }
  ServiceWasInstalled := (Result = '') and ServiceIsOurs;
  if ServiceWasInstalled and not RunServiceStep('stop') then
    Result := 'The Markdown Notebook service could not be stopped for the update. Stop it in Services (as an administrator), then try again.';
end;

{ The Windows service option. Installing again also refreshes WinSW and the definition, and starts it. }
procedure SetUpService;
begin
  if WizardIsTaskSelected('service') then
  begin
    WizardForm.StatusLabel.Caption := 'Setting up the Windows service...';
    if not RunServiceStep('install') then
      SuppressibleMsgBox('The Windows service was not set up. Markdown Notebook still works from its icon in the notification area.', mbError, MB_OK, IDOK);
  end
  else if ServiceWasInstalled then
    RunServiceStep('uninstall');
end;

{ The settings are written by the app's own setup script, which knows the file's format. }
procedure CurStepChanged(CurStep: TSetupStep);
var
  Code: Integer;
  Folder: String;
begin
  if CurStep <> ssPostInstall then exit;
  if not HasNotesFolder then
  begin
    Folder := RemoveBackslashUnlessRoot(Trim(NotesPage.Values[0]));
    WizardForm.StatusLabel.Caption := 'Preparing your notes folder...';
    if not Exec(ExpandConstant('{app}\node\node.exe'), '"' + ExpandConstant('{app}\app\server\dist\setup.js') + '" --notes-root "' + Folder + '"',
      ExpandConstant('{app}\app'), SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
      SuppressibleMsgBox('The folder ' + Folder + ' could not be used. Set "notesRoot" in ' + ConfigPath + ' to the folder your notes are in.', mbError, MB_OK, IDOK);
  end;
  { After the settings are written: the service reads them when it starts. }
  SetUpService;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  { The service goes with the app, before its files do. }
  if (CurUninstallStep = usUninstall) and ServiceIsOurs then
    if not RunServiceStep('uninstall') then
      MsgBox('The Markdown Notebook service could not be removed. Remove it as an administrator: sc.exe delete ' + ServiceId, mbError, MB_OK);
  if (CurUninstallStep = usPostUninstall) and not UninstallSilent then
    MsgBox('Your notes were kept, and so were the settings and version history in ' + SettingsDir + '.', mbInformation, MB_OK);
end;
