#ifndef AppVersion
  #error AppVersion is required. Pass /DAppVersion=1.2.3 to ISCC.exe.
#endif

#ifndef VersionInfoVersion
  #error VersionInfoVersion is required. Pass /DVersionInfoVersion=1.2.3.0 to ISCC.exe.
#endif

#ifndef PublishDir
  #error PublishDir is required. Pass /DPublishDir=<publish-output> to ISCC.exe.
#endif

#ifndef WebView2BootstrapperPath
  #error WebView2BootstrapperPath is required. Pass /DWebView2BootstrapperPath=<MicrosoftEdgeWebview2Setup.exe> to ISCC.exe.
#endif

#ifndef OutputDir
  #define OutputDir "."
#endif

#ifndef LegacyMsiProductCodes
  #define LegacyMsiProductCodes ""
#endif

#define AppName "HB POS"
#define AppExeName "Hbpos.Client.Wpf.exe"

[Setup]
AppId={{58FBA7FB-3CCD-411F-B6EB-9F3B8B97AD68}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher=Hot Bargain
DefaultDirName={autopf}\HB POS
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
OutputDir={#OutputDir}
OutputBaseFilename=Hbpos.Client.Wpf-{#AppVersion}-x64
SetupIconFile=..\..\src\Hbpos.Client.Wpf\Resources\AppIcon.ico
UninstallDisplayIcon={app}\{#AppExeName}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin
CloseApplications=yes
RestartApplications=no
VersionInfoVersion={#VersionInfoVersion}
VersionInfoCompany=Hot Bargain
VersionInfoDescription=HB POS installer
VersionInfoProductName={#AppName}
VersionInfoProductVersion={#AppVersion}

[Files]
Source: "{#PublishDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\..\src\Hbpos.Client.Wpf\Resources\AppIcon.ico"; DestDir: "{app}"; DestName: "AppIcon-{#AppVersion}.ico"; Flags: ignoreversion
; Zeller 刷卡机 SDK 的配对窗口要用 WebView2 运行时；Windows 11 自带，部分 Windows 10 没有。
; 只在本机没装时才解出微软的 Evergreen 安装器（构建脚本下载并校验过微软签名），放在安装临时目录，安装结束自动删除。
Source: "{#WebView2BootstrapperPath}"; DestDir: "{tmp}"; DestName: "MicrosoftEdgeWebview2Setup.exe"; Flags: ignoreversion; Check: not IsWebView2RuntimeInstalled

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\AppIcon-{#AppVersion}.ico"
Name: "{commondesktop}\{#AppName}"; Filename: "{app}\{#AppExeName}"; WorkingDir: "{app}"; IconFilename: "{app}\AppIcon-{#AppVersion}.ico"

[Run]
; 注册“HB POS Update Agent”计划任务（SYSTEM 运行、动作固定为 {app}\updater 里的更新程序）：之后更新窗口可请它免 UAC 静默安装。
; 注册失败只影响免 UAC 安装，不影响本次安装；不在 Program Files 下的安装目录，更新程序会自己拒绝注册。
Filename: "{app}\updater\Hbpos.Updater.exe"; Parameters: "--register-agent-task"; Flags: runhidden waituntilterminated
; 注册“HB POS Remote Maintenance Agent”计划任务（SYSTEM 运行、动作固定为 {app} 里的远程维护 helper）：之后收银端对账 RustDesk 服务器不再弹 UAC。
; 同样只在 Program Files 下注册，失败不影响本次安装，收银端会退回原来的 UAC 方式。
Filename: "{app}\Hbpos.RemoteMaintenance.Setup.exe"; Parameters: "--register-agent-task"; Flags: runhidden waituntilterminated
; 远程维护状态服务的程序副本在 Program Files\HBPOS\RemoteStatus，不随本安装目录更新；已装状态服务的机器在这里同步成随包的新程序（配置不动）。
; 没装远程维护的机器什么也不做；失败只影响状态上报，不影响本次安装。
Filename: "{app}\Hbpos.RemoteMaintenance.Setup.exe"; Parameters: "--sync-status-agent"; Flags: runhidden waituntilterminated
; 凌晨自动休眠、早上自动唤醒需要的电源设置（安装包本身以管理员运行，收银端运行时没有权限改这些）：
;   1) 开启休眠；2) 当前电源计划插电时允许唤醒定时器（RTCWAKE=1，应用设的定时器不算「重要」，必须是「启用」）；
;   3) 插电时唤醒后不要求登录（CONSOLELOCK=0），否则早上醒来停在 Windows 锁屏；4) 重新应用当前电源计划。
; 只是让本机「具备」休眠与定时唤醒的能力：收银端只有在总部开了 maintenance.autoHibernate 时才会真的休眠。
; 不带 Check：SYSTEM 更新代理静默安装时也要执行；任何一条失败都不影响安装，收银端自检会把能力写进日志、不满足就不休眠。
Filename: "{sys}\powercfg.exe"; Parameters: "/hibernate on"; Flags: runhidden waituntilterminated
Filename: "{sys}\powercfg.exe"; Parameters: "/setacvalueindex SCHEME_CURRENT SUB_SLEEP RTCWAKE 1"; Flags: runhidden waituntilterminated
Filename: "{sys}\powercfg.exe"; Parameters: "/setacvalueindex SCHEME_CURRENT SUB_NONE CONSOLELOCK 0"; Flags: runhidden waituntilterminated
Filename: "{sys}\powercfg.exe"; Parameters: "/setactive SCHEME_CURRENT"; Flags: runhidden waituntilterminated
; 本机没有 WebView2 运行时就按机器装上（安装器联网下载约 150MB）。等它装完再启动收银端，Zeller 一打开就能用。
; 不区分安装方式：SYSTEM 更新代理静默更新时也要补装；没网或安装失败不影响本次安装，下次更新会再试。
Filename: "{tmp}\MicrosoftEdgeWebview2Setup.exe"; Parameters: "/silent /install"; StatusMsg: "Installing Microsoft Edge WebView2 Runtime (required by Zeller)..."; Flags: runhidden waituntilterminated; Check: not IsWebView2RuntimeInstalled
; 更新安装完成后始终以原登录用户启动，静默安装也不能跳过；由更新代理（SYSTEM）安装时不启动，交给登录会话里的更新窗口打开。
Filename: "{app}\{#AppExeName}"; WorkingDir: "{app}"; Flags: nowait runasoriginaluser; Check: not IsUpdateAgentInstall

[UninstallRun]
Filename: "{app}\updater\Hbpos.Updater.exe"; Parameters: "--unregister-agent-task"; Flags: runhidden waituntilterminated; RunOnceId: "UnregisterUpdateAgentTask"
Filename: "{app}\Hbpos.RemoteMaintenance.Setup.exe"; Parameters: "--unregister-agent-task"; Flags: runhidden waituntilterminated; RunOnceId: "UnregisterRemoteMaintenanceAgentTask"

[UninstallDelete]
; 更新代理运行时产生的安装包、状态和日志不在安装清单里，卸载时一并清掉。
Type: filesandordirs; Name: "{app}\UpdateAgent"
; 远程维护代理的状态文件同理。
Type: filesandordirs; Name: "{app}\RemoteMaintenanceAgent"

[Code]
const
  WebView2RuntimeClientKey = 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

var
  UpdateProgressFile: String;
  LastReportedUpdateProgress: Integer;

function HasWebView2RuntimeVersion(RootKey: Integer): Boolean;
var
  Version: String;
begin
  Result :=
    RegQueryStringValue(RootKey, WebView2RuntimeClientKey, 'pv', Version) and
    (Trim(Version) <> '') and
    (Trim(Version) <> '0.0.0.0');
end;

function IsWebView2RuntimeInstalled: Boolean;
begin
  // 中文注释：按微软文档检测 WebView2 运行时：按机器安装在 HKLM 的 32 位视图（64 位系统即 WOW6432Node），
  // 按用户安装在 HKCU；pv 非空且不是 0.0.0.0 才算装了。
  Result := HasWebView2RuntimeVersion(HKLM32) or HasWebView2RuntimeVersion(HKCU);
end;

function IsUpdateAgentInstall: Boolean;
begin
  // 中文注释：管理员更新代理安装时固定传 /HBPOSAGENT=1；SYSTEM 会话里直接打开收银端会开到看不见的服务会话。
  Result := ExpandConstant('{param:HBPOSAGENT|}') = '1';
end;

procedure ReportUpdateProgress(Stage: String; Percent: Integer);
begin
  if UpdateProgressFile = '' then
  begin
    exit;
  end;

  // 中文注释：进度文件只供独立更新窗口显示进度，写入失败不能影响安装本身。
  if not SaveStringToFile(UpdateProgressFile, Stage + ' ' + IntToStr(Percent), False) then
  begin
    Log('Failed to write update progress file: ' + UpdateProgressFile);
  end;
end;

function InitializeSetup(): Boolean;
begin
  // 中文注释：更新窗口通过 /HBPOSPROGRESS="<文件>" 传入进度文件；手动安装不带该参数时不写进度。
  UpdateProgressFile := ExpandConstant('{param:HBPOSPROGRESS|}');
  LastReportedUpdateProgress := -1;
  Result := True;
end;

procedure CurInstallProgressChanged(CurProgress, MaxProgress: Integer);
var
  Ratio: Extended;
  Percent: Integer;
begin
  if MaxProgress <= 0 then
  begin
    exit;
  end;

  // 中文注释：先转成浮点再算百分比，避免大安装包的进度值乘 100 后整型溢出；100% 留给安装收尾。
  Ratio := CurProgress;
  Ratio := Ratio / MaxProgress;
  Percent := Trunc(Ratio * 100);
  if Percent > 99 then
  begin
    Percent := 99;
  end;

  if Percent <> LastReportedUpdateProgress then
  begin
    LastReportedUpdateProgress := Percent;
    ReportUpdateProgress('install', Percent);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    ReportUpdateProgress('finish', 100);
  end;
end;

function NormalizeGuid(Value: String): String;
begin
  Result := Trim(Value);
  if (Length(Result) = 36) then
  begin
    Result := '{' + Result + '}';
  end;
end;

function IsGuid(Value: String): Boolean;
begin
  Result :=
    (Length(Value) = 38) and
    (Copy(Value, 1, 1) = '{') and
    (Copy(Value, 38, 1) = '}') and
    (Copy(Value, 10, 1) = '-') and
    (Copy(Value, 15, 1) = '-') and
    (Copy(Value, 20, 1) = '-') and
    (Copy(Value, 25, 1) = '-');
end;

function SameInstallDir(Value: String; Expected: String): Boolean;
begin
  Result :=
    (Trim(Value) <> '') and
    (CompareText(AddBackslash(Value), AddBackslash(Expected)) = 0);
end;

function IsLegacyHbPosMsiEntry(RootKey: Integer; UninstallKey: String; ProductCode: String): Boolean;
var
  DisplayName: String;
  Publisher: String;
  InstallLocation: String;
  NormalizedName: String;
begin
  Result := False;
  if not IsGuid(ProductCode) then
  begin
    exit;
  end;

  if not RegQueryStringValue(RootKey, UninstallKey + '\' + ProductCode, 'DisplayName', DisplayName) then
  begin
    exit;
  end;

  RegQueryStringValue(RootKey, UninstallKey + '\' + ProductCode, 'Publisher', Publisher);
  RegQueryStringValue(RootKey, UninstallKey + '\' + ProductCode, 'InstallLocation', InstallLocation);

  NormalizedName := Lowercase(Trim(DisplayName));
  Result :=
    ((NormalizedName = Lowercase('{#AppName}')) or
     (Pos('hb pos', NormalizedName) > 0) or
     (Pos('hbpos', NormalizedName) > 0)) and
    (Pos('hot bargain', Lowercase(Publisher)) > 0) and
    (SameInstallDir(InstallLocation, ExpandConstant('{app}')) or
     SameInstallDir(InstallLocation, ExpandConstant('{autopf}\HB POS')) or
     SameInstallDir(InstallLocation, ExpandConstant('{autopf32}\HB POS')));
end;

function UninstallLegacyMsiProductCode(ProductCode: String; var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  ProductCode := NormalizeGuid(ProductCode);
  Result := '';

  if not IsGuid(ProductCode) then
  begin
    Result := 'Legacy MSI ProductCode is invalid: ' + ProductCode;
    exit;
  end;

  Log('Uninstalling legacy MSI before installing HB POS: ' + ProductCode);
  if not Exec('msiexec.exe', '/x ' + ProductCode + ' /qn /norestart', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
  begin
    Result := 'Failed to start Windows Installer for legacy HB POS uninstall.';
    exit;
  end;

  if ResultCode = 3010 then
  begin
    NeedsRestart := True;
    exit;
  end;

  if (ResultCode <> 0) and (ResultCode <> 1605) then
  begin
    Result := 'Legacy HB POS MSI uninstall failed. Exit code: ' + IntToStr(ResultCode);
  end;
end;

function UninstallConfiguredLegacyMsiProductCodes(var NeedsRestart: Boolean): String;
var
  ProductCodes: String;
  Separator: Integer;
  ProductCode: String;
begin
  Result := '';
  ProductCodes := '{#LegacyMsiProductCodes}';

  while Trim(ProductCodes) <> '' do
  begin
    Separator := Pos(';', ProductCodes);
    if Separator = 0 then
    begin
      ProductCode := Trim(ProductCodes);
      ProductCodes := '';
    end
    else
    begin
      ProductCode := Trim(Copy(ProductCodes, 1, Separator - 1));
      Delete(ProductCodes, 1, Separator);
    end;

    if ProductCode <> '' then
    begin
      Result := UninstallLegacyMsiProductCode(ProductCode, NeedsRestart);
      if Result <> '' then
      begin
        exit;
      end;
    end;
  end;
end;

function FindAndUninstallLegacyMsiEntriesInRoot(RootKey: Integer; var NeedsRestart: Boolean): String;
var
  UninstallKey: String;
  ProductCodes: TArrayOfString;
  I: Integer;
  ProductCode: String;
begin
  Result := '';
  UninstallKey := 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall';

  if not RegGetSubkeyNames(RootKey, UninstallKey, ProductCodes) then
  begin
    exit;
  end;

  for I := 0 to GetArrayLength(ProductCodes) - 1 do
  begin
    ProductCode := ProductCodes[I];
    if IsLegacyHbPosMsiEntry(RootKey, UninstallKey, ProductCode) then
    begin
      // 中文注释：兜底迁移只接受 MSI GUID 子键，并同时匹配名称、发布商和安装目录，避免误卸载其它程序。
      Result := UninstallLegacyMsiProductCode(ProductCode, NeedsRestart);
      if Result <> '' then
      begin
        exit;
      end;
    end;
  end;
end;

function FindAndUninstallLegacyMsiEntries(var NeedsRestart: Boolean): String;
begin
  Result := FindAndUninstallLegacyMsiEntriesInRoot(HKLM64, NeedsRestart);
  if Result <> '' then
  begin
    exit;
  end;

  Result := FindAndUninstallLegacyMsiEntriesInRoot(HKLM32, NeedsRestart);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  ReportUpdateProgress('prepare', 0);

  // 中文注释：先按配置的旧 MSI ProductCode 精确迁移；未覆盖的门店再走严格注册表兜底。
  Result := UninstallConfiguredLegacyMsiProductCodes(NeedsRestart);
  if Result <> '' then
  begin
    exit;
  end;

  Result := FindAndUninstallLegacyMsiEntries(NeedsRestart);
end;
