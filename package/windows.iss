; Makes dist\Anonymously-<version>-setup.exe with Inno Setup 6: iscc /DVersion=0.1.0 package\windows.iss
; Installs for one user, so nobody needs to be an administrator.
[Setup]
AppId={{6E0B7C55-3F7C-4C0B-9E1B-0B7B6A5C2D41}
AppName=Anonymously
AppVersion={#Version}
AppPublisher=The Anonymously project
AppPublisherURL=https://github.com/Foxxed909/Anonymously
DefaultDirName={localappdata}\Programs\Anonymously
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
ChangesEnvironment=yes
CloseApplications=no
LicenseFile=..\LICENSE
OutputDir=..\dist
OutputBaseFilename=Anonymously-{#Version}-setup
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\anonymously.exe
WizardStyle=modern
Compression=lzma2
SolidCompression=yes

[Tasks]
Name: desktop; Description: "Put an icon on the desktop"; Flags: unchecked
Name: path; Description: "Let me type ""anonymously"" in a terminal"

[Files]
Source: "..\target\release\anonymously.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\target\release\anonymously-window.exe"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\Anonymously"; Filename: "{app}\anonymously.exe"
Name: "{autodesktop}\Anonymously"; Filename: "{app}\anonymously.exe"; Tasks: desktop

[Registry]
; So that notifications carry the app's name.
Root: HKCU; Subkey: "Software\Classes\AppUserModelId\Anonymously"; ValueType: string; ValueName: "DisplayName"; ValueData: "Anonymously"; Flags: uninsdeletekey

[Run]
Filename: "{app}\anonymously.exe"; Description: "Open Anonymously"; Flags: postinstall nowait skipifsilent

[Code]
const
  Environment = 'Environment';
  WebView = 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

// Agents would keep the old programs open, so they are stopped before the files are replaced.
procedure QuitCore();
var
  Code: Integer;
begin
  if FileExists(ExpandConstant('{app}\anonymously.exe')) then
    Exec(ExpandConstant('{app}\anonymously.exe'), 'quit', '', SW_HIDE, ewWaitUntilTerminated, Code);
  // The window notices within three seconds and closes.
  if FileExists(ExpandConstant('{app}\anonymously.exe')) then
    Sleep(4000);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  QuitCore();
  Result := '';
end;

function HasWebView(): Boolean;
var
  Found: String;
begin
  Result := (RegQueryStringValue(HKLM, 'SOFTWARE\WOW6432Node\' + WebView, 'pv', Found)
    or RegQueryStringValue(HKCU, 'Software\' + WebView, 'pv', Found)) and (Found <> '') and (Found <> '0.0.0.0');
end;

procedure SetPath(Add: Boolean);
var
  Path, Mine: String;
begin
  if not RegQueryStringValue(HKCU, Environment, 'Path', Path) then
    Path := '';
  Mine := ExpandConstant('{app}');
  if Add then
  begin
    if Pos(';' + Lowercase(Mine) + ';', ';' + Lowercase(Path) + ';') > 0 then
      exit;
    if (Path <> '') and (Path[Length(Path)] <> ';') then
      Path := Path + ';';
    Path := Path + Mine;
  end
  else
  begin
    if Pos(Lowercase(Mine), Lowercase(Path)) = 0 then
      exit;
    StringChangeEx(Path, ';' + Mine, '', True);
    StringChangeEx(Path, Mine, '', True);
  end;
  RegWriteExpandStringValue(HKCU, Environment, 'Path', Path);
end;

procedure CurStepChanged(Step: TSetupStep);
var
  Code: Integer;
begin
  if Step <> ssPostInstall then
    exit;
  if WizardIsTaskSelected('path') then
    SetPath(True);
  if not HasWebView() and not WizardSilent() then
    if MsgBox('Anonymously needs Microsoft Edge WebView2, which this computer does not have. Open its download page?', mbConfirmation, MB_YESNO) = IDYES then
      ShellExec('open', 'https://go.microsoft.com/fwlink/p/?LinkId=2124703', '', '', SW_SHOW, ewNoWait, Code);
end;

procedure CurUninstallStepChanged(Step: TUninstallStep);
begin
  if Step = usUninstall then
  begin
    QuitCore();
    SetPath(False);
  end;
end;
