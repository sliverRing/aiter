!macro NSIS_HOOK_POSTINSTALL
  StrCpy $R0 "$LOCALAPPDATA\Aiter\runtime\git-2.56.1.2"
  StrCpy $R1 "$LOCALAPPDATA\Aiter\runtime\git-2.56.1.2.staging-$HWNDPARENT"
  StrCpy $R2 "$INSTDIR\win-runtime\PortableGit-sfx.exe"

  IfFileExists "$R0\.ready" 0 aiter_rt_check_sfx
  IfFileExists "$R0\bin\bash.exe" 0 aiter_rt_check_sfx
  IfFileExists "$R0\cmd\git.exe" aiter_rt_write_manifest aiter_rt_check_sfx

aiter_rt_check_sfx:
  IfFileExists "$R2" 0 aiter_rt_done

  RMDir /r "$R1"
  CreateDirectory "$LOCALAPPDATA\Aiter\runtime"
  CreateDirectory "$R1"
  nsExec::ExecToLog '"$R2" -o"$R1" -y -gm2'
  Pop $0
  ${If} $0 != 0
    RMDir /r "$R1"
    Goto aiter_rt_done
  ${EndIf}
  IfFileExists "$R1\bin\bash.exe" 0 aiter_rt_rollback
  IfFileExists "$R1\cmd\git.exe" 0 aiter_rt_rollback

  IfFileExists "$R1\post-install.bat" 0 aiter_rt_ensure_tmp
    IfFileExists "$R1\git-bash.exe" 0 aiter_rt_rollback
    ClearErrors
    SetOutPath "$R1"
    IfErrors aiter_rt_rollback
    nsExec::ExecToLog '"$R1\git-bash.exe" --no-needs-console --hide --no-cd --command=post-install.bat'
    Pop $0
    SetOutPath "$INSTDIR"
    StrCmp $0 "0" 0 aiter_rt_rollback
aiter_rt_ensure_tmp:
  ClearErrors
  CreateDirectory "$R1\tmp"
  IfErrors aiter_rt_rollback
  nsExec::ExecToLog '"$R1\bin\bash.exe" --version'
  Pop $0
  StrCmp $0 "0" 0 aiter_rt_rollback
  nsExec::ExecToLog '"$R1\cmd\git.exe" --version'
  Pop $0
  StrCmp $0 "0" 0 aiter_rt_rollback

  ClearErrors
  FileOpen $3 "$R1\.ready" w
  IfErrors aiter_rt_rollback
  FileWrite $3 "2.56.1.2"
  FileClose $3
  IfErrors aiter_rt_rollback

  ClearErrors
  IfFileExists "$R0\*.*" 0 aiter_rt_do_rename
    RMDir /r "$R0"
    ${If} ${Errors}
      Goto aiter_rt_rollback
    ${EndIf}
aiter_rt_do_rename:
  ClearErrors
  Rename "$R1" "$R0"
  ${If} ${Errors}
    Goto aiter_rt_rollback
  ${EndIf}
  IfFileExists "$R0\bin\bash.exe" 0 aiter_rt_rollback
  IfFileExists "$R0\cmd\git.exe" 0 aiter_rt_rollback

aiter_rt_write_manifest:
  StrCpy $R3 ""
  StrLen $4 $R0
  StrCpy $5 0
aiter_json_loop:
  ${If} $5 < $4
    StrCpy $6 $R0 1 $5
    ${If} $6 == "\"
      StrCpy $R3 "$R3/"
    ${Else}
      StrCpy $R3 "$R3$6"
    ${EndIf}
    IntOp $5 $5 + 1
    Goto aiter_json_loop
  ${EndIf}

  ClearErrors
  FileOpen $3 "$LOCALAPPDATA\Aiter\runtime\active-git-runtime.json" w
  ${If} $3 != ""
    FileWrite $3 '{"version":"2.56.1.2","tag":"v2.56.1.windows.2","sha256":"61c3b2828a05e801c8b0f70abfd6df3d8af8c25dfd117d96aadb28f6f326f391","root":"$R3","bashBin":"$R3/bin/bash.exe","gitBin":"$R3/cmd/git.exe"}'
    FileClose $3
  ${EndIf}
  ${If} ${Errors}
    Goto aiter_rt_done
  ${EndIf}
  Goto aiter_rt_cleanup

aiter_rt_rollback:
  RMDir /r "$R1"
  Goto aiter_rt_done

aiter_rt_cleanup:
  ; Keep $INSTDIR\win-runtime\PortableGit-sfx.exe so standard users after cross-account
  ; UAC admin installation or runtime self-healing can extract into their own %LOCALAPPDATA%.

aiter_rt_done:
  ; Restrict replacement to this copy. A fresh install has no rule to remove.
  nsExec::ExecToLog /TIMEOUT=15000 '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="Aiter Peer Link" program="$INSTDIR\aiter.exe" dir=in protocol=UDP'
  Pop $0
  ${If} $0 != "0"
    DetailPrint "Peer Link: no prior rule removed (netsh $0)"
  ${EndIf}
  nsExec::ExecToLog /TIMEOUT=15000 '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="Aiter Peer Link" dir=in action=allow program="$INSTDIR\aiter.exe" protocol=UDP profile=private,domain,public enable=yes'
  Pop $0
  StrCmp $0 "0" aiter_fw_configured
  DetailPrint "Peer Link: Windows Firewall rule could not be installed (netsh $0)"
  ClearErrors
  FileOpen $3 "$INSTDIR\peer-link-firewall.failed" w
  IfErrors aiter_fw_status_error
  FileWrite $3 "$0"
  FileClose $3
  IfErrors aiter_fw_status_error aiter_fw_done
aiter_fw_configured:
  IfFileExists "$INSTDIR\peer-link-firewall.failed" 0 aiter_fw_done
  ClearErrors
  Delete "$INSTDIR\peer-link-firewall.failed"
  IfErrors aiter_fw_status_error aiter_fw_done
aiter_fw_status_error:
  DetailPrint "Peer Link: failed to update the firewall setup status"
aiter_fw_done:
  ClearErrors
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    nsExec::ExecToLog /TIMEOUT=15000 '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="Aiter Peer Link" program="$INSTDIR\aiter.exe" dir=in protocol=UDP'
    Pop $0
    ${If} $0 != "0"
      DetailPrint "Peer Link: no firewall rule removed (netsh $0)"
    ${EndIf}
    Delete "$INSTDIR\peer-link-firewall.failed"
    ClearErrors
    RMDir "$INSTDIR"
    ClearErrors
    RMDir /r "$LOCALAPPDATA\Aiter\runtime"
  ${EndIf}
!macroend
