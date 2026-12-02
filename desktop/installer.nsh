; Electron-builder normally removes the whole installation directory, including
; EXE-sibling profiles. Walk program files instead and always preserve root data.
; Reparse points are left untouched, so cleanup never follows a junction/link.
!include "LogicLib.nsh"

!macro customRemoveFiles
  SetOutPath $TEMP
  Push "$INSTDIR"
  Call un.RemoveHistoricalMapProgram
  Pop $R0
  ${If} $R0 != 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "程序文件仍被占用，无法完成卸载或升级。请关闭程序后重试。data 文件夹已保留。" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
!macroend

!ifdef BUILD_UNINSTALLER
Function un.RemoveHistoricalMapProgram
  Exch $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  StrCpy $R4 0
  System::Call 'kernel32::GetFileAttributesW(w "$R0") i .s'
  Pop $R3
  IntOp $R5 $R3 & 0x400
  ${If} $R5 != 0
    DetailPrint "保留链接目录：$R0"
    Goto history_remove_done
  ${EndIf}
  FindFirst $R1 $R2 "$R0\*.*"
  history_remove_loop:
    StrCmp $R2 "" history_remove_close
    StrCmp $R2 "." history_remove_next
    StrCmp $R2 ".." history_remove_next
    ${If} $R0 == $INSTDIR
      ; StrCmp is case-insensitive, matching Windows folder-name semantics.
      StrCmp $R2 "data" history_remove_next
      StrCmp $R2 ".data.instance-lock" history_remove_next
      ; Full-restore jobs may contain an earlier user profile for rollback.
      StrCpy $R5 $R2 14
      StrCmp $R5 ".history-full-" history_remove_next
      StrCpy $R5 $R2 11
      StrCmp $R5 ".data.full-" history_remove_next
    ${EndIf}
    System::Call 'kernel32::GetFileAttributesW(w "$R0\$R2") i .s'
    Pop $R3
    IntOp $R5 $R3 & 0x400
    ${If} $R5 != 0
      DetailPrint "保留链接：$R0\$R2"
      Goto history_remove_next
    ${EndIf}
    IntOp $R5 $R3 & 0x10
    ${If} $R5 != 0
      Push "$R0\$R2"
      Call un.RemoveHistoricalMapProgram
      Pop $R3
      ${If} $R3 != 0
        StrCpy $R4 1
        Goto history_remove_close
      ${EndIf}
    ${Else}
      ClearErrors
      Delete "$R0\$R2"
      ${If} ${Errors}
        ; An uninstaller launched with _?= runs in place. Windows can retain
        ; that executable until it exits; all profile data still stays intact.
        StrCmp "$R0\$R2" "$EXEPATH" history_remove_next
        StrCpy $R4 1
        Goto history_remove_close
      ${EndIf}
    ${EndIf}
  history_remove_next:
    FindNext $R1 $R2
    Goto history_remove_loop
  history_remove_close:
    FindClose $R1
    ; Nonrecursive only: data and preserved links keep their parents alive.
    RMDir "$R0"
  history_remove_done:
    StrCpy $R0 $R4
    Pop $R5
    Pop $R4
    Pop $R3
    Pop $R2
    Pop $R1
    Exch $R0
FunctionEnd
!endif
