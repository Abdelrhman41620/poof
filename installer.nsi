Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

!define APPNAME "POOF"
!define APPVERSION "4.3.0"
!define PUBLISHER "VYRON"
!define APPEXE "POOF.exe"
!define REGKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\POOF"

Name "${APPNAME}"
OutFile "build\POOF-Setup-${APPVERSION}.exe"
InstallDir "$PROGRAMFILES64\POOF"
InstallDirRegKey HKLM "${REGKEY}" "InstallLocation"
RequestExecutionLevel admin
SetCompressor zlib
SetCompressorDictSize 32
BrandingText "POOF by VYRON"

VIProductVersion "4.3.0.0"
VIAddVersionKey "ProductName" "POOF"
VIAddVersionKey "ProductVersion" "${APPVERSION}"
VIAddVersionKey "CompanyName" "${PUBLISHER}"
VIAddVersionKey "FileDescription" "POOF by VYRON - deep uninstaller"
VIAddVersionKey "FileVersion" "${APPVERSION}"
VIAddVersionKey "LegalCopyright" "${PUBLISHER}"

!define MUI_ICON "assets\icon.ico"
!define MUI_UNICON "assets\icon.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "POOF by VYRON"
!define MUI_WELCOMEPAGE_TEXT "POOF removes programs completely: the app, its folders, its registry keys, its services and its startup entries.$\r$\n$\r$\nNothing is removed until you have seen exactly what will go."

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APPEXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Open POOF"
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Section "POOF" SecMain
  SetOutPath "$INSTDIR"
  File /r "build\win-unpacked\*.*"

  WriteUninstaller "$INSTDIR\Uninstall POOF.exe"

  CreateShortcut "$SMPROGRAMS\POOF.lnk" "$INSTDIR\${APPEXE}" "" "$INSTDIR\${APPEXE}" 0
  CreateShortcut "$DESKTOP\POOF.lnk" "$INSTDIR\${APPEXE}" "" "$INSTDIR\${APPEXE}" 0

  WriteRegStr HKLM "${REGKEY}" "DisplayName" "POOF by VYRON"
  WriteRegStr HKLM "${REGKEY}" "DisplayVersion" "${APPVERSION}"
  WriteRegStr HKLM "${REGKEY}" "Publisher" "${PUBLISHER}"
  WriteRegStr HKLM "${REGKEY}" "DisplayIcon" "$INSTDIR\${APPEXE}"
  WriteRegStr HKLM "${REGKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${REGKEY}" "UninstallString" '"$INSTDIR\Uninstall POOF.exe"'
  WriteRegStr HKLM "${REGKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall POOF.exe" /S'
  WriteRegDWORD HKLM "${REGKEY}" "NoModify" 1
  WriteRegDWORD HKLM "${REGKEY}" "NoRepair" 1

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKLM "${REGKEY}" "EstimatedSize" "$0"
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\POOF.lnk"
  Delete "$SMPROGRAMS\POOF.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKLM "${REGKEY}"
SectionEnd
