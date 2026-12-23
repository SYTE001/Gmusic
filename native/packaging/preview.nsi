Unicode true
!include "x64.nsh"
!include "WordFunc.nsh"
!define Product "GMusic 2"
!define RegKey "Software\Microsoft\Windows\CurrentVersion\Uninstall\GMusic2User"
Name "${Product}"
OutFile "${ReleaseDir}\GMusic-${Version}-x64-setup.exe"
Icon "..\..\src-tauri\icons\icon.ico"
UninstallIcon "..\..\src-tauri\icons\icon.ico"
InstallDir "$LOCALAPPDATA\Programs\GMusic 2"
RequestExecutionLevel user
SetCompressor /SOLID lzma
VIProductVersion "${Version}.0"
VIAddVersionKey "ProductVersion" "${Version}"
VIAddVersionKey "CompanyName" "GMusic"
VIAddVersionKey "ProductName" "${Product}"
VIAddVersionKey "FileDescription" "GMusic 2 per-user setup"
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
  SetRegView 64
  ReadRegStr $2 HKCU "${RegKey}" "InstallLocation"
  ${If} $2 != ""
    StrCpy $INSTDIR "$2"
  ${EndIf}
  ReadRegStr $0 HKCU "${RegKey}" "DisplayVersion"
  ${VersionCompare} "$0" "${Version}" $1
  ${If} $1 == 1
    MessageBox MB_OK "A newer GMusic 2 version is already installed." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd
Section
  SetShellVarContext current
  SetRegView 64
  SetOutPath "$INSTDIR"
  File "/oname=GMusic.exe" "${ReleaseDir}\GMusic-${Version}-x64.exe"
  File "${ReleaseDir}\NOTICE.txt"
  File "..\MIGRATION.md"
  File "..\PREVIEW.md"
  File "..\RELEASE_NOTES.md"
  File "..\..\src-tauri\icons\icon.ico"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\GMusic 2 (User).lnk" "$INSTDIR\GMusic.exe" "" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${RegKey}" "DisplayName" "GMusic 2 (User)"
  WriteRegStr HKCU "${RegKey}" "Publisher" "GMusic"
  WriteRegStr HKCU "${RegKey}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${RegKey}" "DisplayVersion" "${Version}"
  WriteRegStr HKCU "${RegKey}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "${RegKey}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd
Section "Uninstall"
  SetShellVarContext current
  SetRegView 64
  Delete "$SMPROGRAMS\GMusic 2 (User).lnk"
  Delete "$INSTDIR\GMusic.exe"
  Delete "$INSTDIR\NOTICE.txt"
  Delete "$INSTDIR\MIGRATION.md"
  Delete "$INSTDIR\PREVIEW.md"
  Delete "$INSTDIR\RELEASE_NOTES.md"
  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${RegKey}"
SectionEnd
