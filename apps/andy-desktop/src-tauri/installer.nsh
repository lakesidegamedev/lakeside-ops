; Closing the window leaves Andy running beside the clock, so an update always
; finds him open. He is closed here, with every process of his window, and
; opened again when the update came from the launcher.
Var AndyWasOpen

!macro CLOSE_ANDY
  StrCpy $AndyWasOpen 0
  nsis_tauri_utils::FindProcessCurrentUser "${MAINBINARYNAME}.exe"
  Pop $R0
  ${If} $R0 = 0
    StrCpy $AndyWasOpen 1
    DetailPrint "Closing Andy"
    nsExec::Exec '"$SYSDIR\taskkill.exe" /F /T /IM "${MAINBINARYNAME}.exe"'
    Pop $R0
    Sleep 800
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro CLOSE_ANDY
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} ${Silent}
  ${AndIf} $AndyWasOpen = 1
    nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro CLOSE_ANDY
  ; An update writes this again the next time it opens.
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Andy"
!macroend
