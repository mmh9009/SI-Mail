; Built by installer/build.mjs. Installs for the current user only, so Windows does not ask for an administrator.
#ifndef AppVersion
  #error Run "node installer/build.mjs"
#endif
[Setup]
AppId={{6E0B4C0B-7B0D-4B53-9C0F-6C2A2F6B51D7}
AppName=SI-Mail
AppVersion={#AppVersion}
AppPublisher=mmh9009
AppPublisherURL=https://github.com/mmh9009/SI-Mail
; The engine looks for its files and settings here.
DefaultDirName={localappdata}\SI-Mail
UsePreviousAppDir=no
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
MinVersion=10.0
DisableWelcomePage=yes
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableFinishedPage=yes
ShowLanguageDialog=auto
; Would offer to close the browser. PrepareToInstall stops only our own engine.
CloseApplications=no
WizardStyle=modern
SetupIconFile=..\dist\installer\payload\icon.ico
UninstallDisplayIcon={app}\icon.ico
OutputDir=..\dist\installer
OutputBaseFilename=SI-Mail-Windows
Compression=lzma2/max
SolidCompression=yes

[Languages]
Name: "ar"; MessagesFile: "compiler:Languages\Arabic.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"

[CustomMessages]
ar.RegisterFailed=لم يكتمل تسجيل SI-Mail في المتصفح. أعد تشغيل الجهاز ثم افتح ملف التثبيت مرة أخرى.
en.RegisterFailed=SI-Mail could not be registered with your browser. Restart the computer, then open the installer again.

[InstallDelete]
Type: filesandordirs; Name: "{app}\engine"
Type: filesandordirs; Name: "{app}\extension"
Type: filesandordirs; Name: "{app}\runtime"

[Files]
Source: "..\dist\installer\payload\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Run]
Filename: "{app}\runtime\node.exe"; Parameters: """{app}\register.mjs"" --open"; Flags: nowait runhidden skipifsilent

[UninstallRun]
Filename: "{app}\runtime\node.exe"; Parameters: """{app}\register.mjs"" --uninstall"; Flags: runhidden; RunOnceId: "Unregister"

[UninstallDelete]
Type: filesandordirs; Name: "{app}\engine"
Type: filesandordirs; Name: "{app}\extension"
Type: filesandordirs; Name: "{app}\runtime"
Type: files; Name: "{app}\com.si.mail.json"

[Code]
// A running engine keeps its files open. Only the node.exe inside our own folder is stopped.
procedure StopEngine;
var Code: Integer;
begin
  Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -NonInteractive -Command "Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq (Join-Path $env:LOCALAPPDATA ''SI-Mail\runtime\node.exe'') } | Stop-Process -Force; Start-Sleep -Milliseconds 500"',
    '', SW_HIDE, ewWaitUntilTerminated, Code);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  StopEngine;
  Result := '';
end;

procedure CurStepChanged(CurStep: TSetupStep);
var Code: Integer;
begin
  if CurStep = ssPostInstall then
    if not Exec(ExpandConstant('{app}\runtime\node.exe'), ExpandConstant('"{app}\register.mjs"'), '', SW_HIDE, ewWaitUntilTerminated, Code) or (Code <> 0) then
      SuppressibleMsgBox(CustomMessage('RegisterFailed'), mbError, MB_OK, IDOK);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then StopEngine;
end;
