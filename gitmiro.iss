; Issue #72: the Windows installer. It takes the place of the Kotlin GitMiro (2.0.5 and before): same AppId, same folder, same
; shortcuts, and the same options, since the updater of that app starts it with /SILENT /SP- as this one does (updates.rs).
; Needs Inno Setup 6.5 or later, after `npm run tauri build`.

#define MyAppName "GitMiro"
#define MyAppPublisher "Hugodehu (fork of Gitnuro by Abdelilah El Aissaoui)"
#define MyAppURL "https://github.com/Isipharm/GitMiro"
#define MyAppExeName "GitMiro.exe"
#define MyAppBuild "src-tauri\target\release\gitmiro.exe"
; That of src-tauri/Cargo.toml
#define MyAppVersion GetStringFileInfo(MyAppBuild, "ProductVersion")

[Setup]
; Never change it: Windows would keep two GitMiro
AppId={{D40B5168-4F1E-4F53-B268-D312D3D5D8F0}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
DefaultDirName={autopf}\{#MyAppName}
; Installs for the current user only (%LOCALAPPDATA%\Programs), so no administrator rights are needed.
; The setup still offers an all users install to administrators.
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
DisableProgramGroupPage=yes
Compression=lzma
OutputBaseFilename={#MyAppName}_Windows_Installer_{#MyAppVersion}
SetupIconFile=assets\icons\icon.ico
SolidCompression=yes
WizardStyle=modern
; The Kotlin GitMiro runs in two processes, and the one without a window only ends when it is forced to
CloseApplications=force

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
Source: "{#MyAppBuild}"; DestDir: "{app}"; DestName: "{#MyAppExeName}"; Flags: ignoreversion
Source: "LICENSE"; DestDir: "{app}\licenses"; DestName: "GitMiro-LICENSE.txt"; Flags: ignoreversion
Source: "assets\fonts\OFL.txt"; DestDir: "{app}\licenses"; DestName: "Geist-OFL.txt"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall

[Code]
// The Java runtime and the libraries of the Kotlin GitMiro, not the folders that a user already had there. They go once this
// one is in its place: a setup that stops before leaves that one whole. The folder that says it was there goes last.
procedure CurStepChanged(CurStep: TSetupStep);
begin
  if (CurStep = ssPostInstall) and FileExists(ExpandConstant('{app}\app\GitMiro.cfg')) then
  begin
    DelTree(ExpandConstant('{app}\runtime'), True, True, True);
    DelTree(ExpandConstant('{app}\app'), True, True, True);
  end;
end;

// https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution
function NeedsWebView2: Boolean;
var
  Key, Version: String;
begin
  Key := 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  if not RegQueryStringValue(HKLM32, Key, 'pv', Version) then
    RegQueryStringValue(HKCU, Key, 'pv', Version);
  Result := (Version = '') or (Version = '0.0.0.0');
end;

// WebView2 draws the window: Windows 11 has it, and Windows 10 once it is up to date. It comes before anything is replaced,
// since GitMiro does not start without it.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Code: Integer;
  Reason: String;
begin
  Result := '';
  if not NeedsWebView2 then
    Exit;
  try
    DownloadTemporaryFile('https://go.microsoft.com/fwlink/p/?LinkId=2124703', 'WebView2Setup.exe', '', nil);
    Exec(ExpandConstant('{tmp}\WebView2Setup.exe'), '/silent /install', '', SW_SHOWNORMAL, ewWaitUntilTerminated, Code);
    Reason := Format('its setup ended with the code %d', [Code]);
  except
    Reason := GetExceptionMessage;
  end;
  if NeedsWebView2 then
    Result := 'GitMiro needs WebView2, which could not be installed: ' + Reason;
end;
