; Installer hooks (bundle.windows.nsis.installerHooks).
;
; The product name changed twice, and each name is its own installation (folder and uninstall key):
; - up to 0.5.1 "TOME": winget matched that entry, case-insensitively, to an unrelated app ("Tome",
;   Runebook.Tome) and `winget upgrade --all` installed that app over TOME;
; - 0.5.2 to 0.6.x "TOME VCS";
; - from 0.7 "TOME for Lore".
; After installing, each older installation is removed with its own uninstaller, but only when its
; publisher is ours, so another app named "Tome" is never touched. The uninstaller runs silently,
; which keeps the settings in %APPDATA%\dev.ldnjin.tome (they follow the identifier, not the name).

!macro TOME_REMOVE_LEGACY NAME
  ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${NAME}" "Publisher"
  ${If} $R0 == "${MANUFACTURER}"
    ReadRegStr $R1 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${NAME}" "InstallLocation"
    ; The installer stores the location in quotes.
    StrCpy $R2 $R1 1
    ${If} $R2 == '"'
      StrCpy $R1 $R1 "" 1
      StrCpy $R1 $R1 -1
    ${EndIf}
    ${If} $R1 != ""
    ${AndIf} $R1 != $INSTDIR
    ${AndIf} ${FileExists} "$R1\uninstall.exe"
      ; _?= runs the uninstaller in place and waits for it; it then cannot delete itself.
      ExecWait '"$R1\uninstall.exe" /S _?=$R1'
      Delete "$R1\uninstall.exe"
      RMDir "$R1"
    ${EndIf}
    ; If the old uninstaller is missing or failed, still drop the old registration.
    ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${NAME}" "Publisher"
    ${If} $R0 == "${MANUFACTURER}"
      DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\${NAME}"
    ${EndIf}
    DeleteRegKey HKCU "Software\${MANUFACTURER}\${NAME}"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Push $R0
  Push $R1
  Push $R2
  !insertmacro TOME_REMOVE_LEGACY "TOME"
  !insertmacro TOME_REMOVE_LEGACY "TOME VCS"
  Pop $R2
  Pop $R1
  Pop $R0
!macroend
