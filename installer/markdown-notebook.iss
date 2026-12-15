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
; WinSW and its helper, for the Windows service option (docs/install.md).
Source: "{#StageDir}\service\*"; DestDir: "{app}\service"; Flags: ignoreversion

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
Type: files; Name: "{app}\service\MarkdownNotebookService.xml"
Type: files; Name: "{app}\service\*.log"

[Code]
var
  NotesPage: TInputDirWizardPage;
  { The service was there before this install (an update), and was stopped for it. }
  ServiceWasInstalled: Boolean;

const
  ServiceId = 'MarkdownNotebook';

{ Whether the Windows service is installed. Asking needs no administrator. }
function ServiceInstalled: Boolean;
var
  Code: Integer;
begin
  Result := Exec(ExpandConstant('{sys}\sc.exe'), 'query ' + ServiceId, '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0);
end;

{ service.cmd, as administrator: Windows asks for one. Its window shows what it asks and does. }
function RunServiceStep(Step: String): Boolean;
var
  Code: Integer;
begin
  Result := ShellExec('runas', ExpandConstant('{app}\service\service.cmd'), Step, ExpandConstant('{app}\service'), SW_SHOW, ewWaitUntilTerminated, Code) and (Code = 0);
end;

function SettingsDir: String;
begin
  Result := ExpandConstant('{localappdata}\Markdown Notebook');
end;

function ConfigPath: String;
begin
  Result := SettingsDir + '\config.json';
end;

{ An update: a notes folder was chosen before, and stays as it is. }
function HasNotesFolder: Boolean;
var
  Text: AnsiString;
begin
  Result := LoadStringFromFile(ConfigPath, Text) and (Pos('"notesRoot": "', String(Text)) > 0);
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
  ServiceWasInstalled := (Result = '') and ServiceInstalled and FileExists(ExpandConstant('{app}\service\service.cmd'));
  if ServiceWasInstalled and not RunServiceStep('stop') then
    Result := 'The Markdown Notebook service could not be stopped for the update. Stop it in Services (as an administrator), then try again.';
end;

{ The Windows service option: its definition is written as this person, then it is installed as administrator. }
procedure SetUpService;
var
  Code: Integer;
begin
  if WizardIsTaskSelected('service') then
  begin
    WizardForm.StatusLabel.Caption := 'Setting up the Windows service...';
    if not Exec(ExpandConstant('{app}\node\node.exe'), '"' + ExpandConstant('{app}\app\server\dist\service.js') + '" --write-xml "' +
      ExpandConstant('{app}\service\MarkdownNotebookService.xml') + '" --app-dir "' + RemoveBackslashUnlessRoot(ExpandConstant('{app}')) + '"',
      ExpandConstant('{app}\app'), SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
      SuppressibleMsgBox('The Windows service could not be set up. Markdown Notebook still works from its icon in the notification area.', mbError, MB_OK, IDOK)
    else if ServiceWasInstalled then
    begin
      if not RunServiceStep('start') then
        SuppressibleMsgBox('The Markdown Notebook service could not be started again. Start it in Services.', mbError, MB_OK, IDOK);
    end
    else if not RunServiceStep('install') then
      SuppressibleMsgBox('The Windows service was not installed. Markdown Notebook still works from its icon in the notification area.', mbError, MB_OK, IDOK);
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
  if (CurUninstallStep = usUninstall) and ServiceInstalled and FileExists(ExpandConstant('{app}\service\service.cmd')) then
    if not RunServiceStep('uninstall') then
      MsgBox('The Markdown Notebook service could not be removed. Remove it as an administrator: sc.exe delete ' + ServiceId, mbError, MB_OK);
  if (CurUninstallStep = usPostUninstall) and not UninstallSilent then
    MsgBox('Your notes were kept, and so were the settings and version history in ' + SettingsDir + '.', mbInformation, MB_OK);
end;
