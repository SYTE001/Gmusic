Unicode true
!include "x64.nsh"
!include "WordFunc.nsh"
!define Product "GMusic Native Preview"
!define Version "2.0.0"
!define RegKey "Software\Microsoft\Windows\CurrentVersion\Uninstall\GMusicNativePreviewUser"
Name "${Product}"
OutFile "..\target\preview\GMusic-Native-Preview-2.0.0-x64-setup.exe"
Icon "..\..\src-tauri\icons\icon.ico"
UninstallIcon "..\..\src-tauri\icons\icon.ico"
InstallDir "$LOCALAPPDATA\Programs\GMusic Native Preview"
RequestExecutionLevel user
SetCompressor /SOLID lzma
VIProductVersion "2.0.0.0"
VIAddVersionKey "ProductName" "${Product}"
VIAddVersionKey "FileDescription" "GMusic Native Preview per-user setup"
VIAddVersionKey "FileVersion" "${Version}"
VIAddVersionKey "LegalCopyright" "Local Music contributors"
Page license
LicenseData "..\..\LICENSE"
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles
Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_OK "Windows x64 required." /SD IDOK
    Abort
  ${EndIf}
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\GMusic Native Preview"
  SetRegView 64
  ReadRegStr $0 HKCU "${RegKey}" "DisplayVersion"
  ${VersionCompare} "$0" "${Version}" $1
  ${If} $1 == 1
    MessageBox MB_OK "A newer preview is already installed." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd
Section
  SetShellVarContext current
  SetRegView 64
  SetOutPath "$INSTDIR"
  File "..\target\preview\GMusicNative.exe"
  File "..\target\preview\NOTICE.txt"
  File "..\MIGRATION.md"
  File "..\PREVIEW.md"
  File "..\..\src-tauri\icons\icon.ico"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\GMusic Native Preview (User).lnk" "$INSTDIR\GMusicNative.exe" "" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${RegKey}" "DisplayName" "GMusic Native Preview (User)"
  WriteRegStr HKCU "${RegKey}" "DisplayVersion" "${Version}"
  WriteRegStr HKCU "${RegKey}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${RegKey}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd
Section "Uninstall"
  SetShellVarContext current
  SetRegView 64
  Delete "$SMPROGRAMS\GMusic Native Preview (User).lnk"
  Delete "$INSTDIR\GMusicNative.exe"
  Delete "$INSTDIR\NOTICE.txt"
  Delete "$INSTDIR\MIGRATION.md"
  Delete "$INSTDIR\PREVIEW.md"
  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${RegKey}"
SectionEnd
