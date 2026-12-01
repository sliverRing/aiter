!macro NSIS_HOOK_POSTINSTALL
  StrCpy $R0 "$LOCALAPPDATA\Aiter\runtime\git-2.56.1.2"
  StrCpy $R1 "$LOCALAPPDATA\Aiter\runtime\git-2.56.1.2.staging"
  StrCpy $R2 "$INSTDIR\win-runtime\PortableGit-sfx.exe"

  IfFileExists "$R0\.ready" 0 +2
    Goto aiter_rt_cleanup
  IfFileExists "$R2" 0 aiter_rt_done

  RMDir /r "$R1"
  CreateDirectory "$LOCALAPPDATA\Aiter\runtime"
  CreateDirectory "$R1"
  nsExec::ExecToLog '"$R2" -o"$R1" -y'
  Pop $0
  ${If} $0 != 0
    RMDir /r "$R1"
    Goto aiter_rt_done
  ${EndIf}
  IfFileExists "$R1\bin\bash.exe" 0 aiter_rt_rollback
  IfFileExists "$R1\cmd\git.exe" 0 aiter_rt_rollback

  RMDir /r "$R0"
  Rename "$R1" "$R0"
  FileOpen $3 "$R0\.ready" w
  ${If} $3 != ""
    FileWrite $3 "2.56.1.2"
    FileClose $3
  ${EndIf}
  Goto aiter_rt_cleanup

aiter_rt_rollback:
  RMDir /r "$R1"
  Goto aiter_rt_done

aiter_rt_cleanup:
  Delete "$R2"

aiter_rt_done:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    RMDir /r "$LOCALAPPDATA\Aiter\runtime"
  ${EndIf}
!macroend
