; electron-builder 26.8.1: use the same scoped transaction for setup and removal.
; Compile from the final x64 archive; never rely on a helper in the installed tree.
!macro ompTools
  !tempfile OMP_TOOL
  !tempfile OMP_FILES
  !system 'node "${PROJECT_DIR}/scripts/windows-installer/build.mjs" "${APP_64}" "${OMP_FILES}" "${OMP_TOOL}"' = 0
  InitPluginsDir
  SetOutPath "$PLUGINSDIR\payload"
  File "/oname=.omp-installed-files.json" "${OMP_FILES}"
  File "/oname=$PLUGINSDIR\omp-install.exe" "${OMP_TOOL}"
  !delfile "${OMP_FILES}"
  !delfile "${OMP_TOOL}"
!macroend

!macro customCheckAppRunning
  ; Do not scan/kill by path prefix. Release the current directory here; the
  ; helper checks the exact image after elevation and final scope selection.
  SetOutPath "$TEMP"
!macroend

!macro ompMessage EN ZH
  ${If} $LANGUAGE == 2052
  ${OrIf} $LANGUAGE == 1028
    StrCpy $R2 "${ZH}"
  ${Else}
    StrCpy $R2 "${EN}"
  ${EndIf}
!macroend

!macro ompApply OPERATION
  SetOutPath "$TEMP"
  ReadRegStr $R0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
  StrCpy $R3 ""
  ${If} $R0 != ""
    GetFullPathName $R0 "$R0"
    ${If} $R0 != $INSTDIR
    ${AndIf} ${FileExists} "$R0\${APP_EXECUTABLE_FILENAME}"
      !insertmacro ompMessage "Use the registered OMP Desktop folder:" "请使用已注册的 OMP Desktop 安装目录："
      MessageBox MB_OK|MB_ICONSTOP "$R2$\r$\n$R0" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
    ${If} $R0 == $INSTDIR
      ReadRegStr $R3 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstalledFilesSHA256
      ${If} $R3 == ""
        StrCpy $R3 "legacy"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  !ifdef BUILD_UNINSTALLER
    ${If} $R3 == ""
      !insertmacro ompMessage "Cannot verify the registered installation folder:" "无法确认已注册的安装目录："
      MessageBox MB_OK|MB_ICONSTOP "$R2$\r$\n$INSTDIR" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
  !endif

  ompRetry:
    Delete "$PLUGINSDIR\result.txt"
    StrCpy $R0 2
    StrCpy $R1 ""
    ClearErrors
    ExecWait '"$PLUGINSDIR\omp-install.exe" ${OPERATION} "$INSTDIR\." "$R3"' $R0
    ${IfNot} ${Errors}
      FileOpen $R2 "$PLUGINSDIR\result.txt" r
      ${IfNot} ${Errors}
        FileReadUTF16LE $R2 $R1
        FileClose $R2
      ${EndIf}
    ${EndIf}
    ${If} $R0 == 0
    ${AndIf} $R1 != ""
      Goto ompDone
    ${ElseIf} $R0 == 6
      StrCpy $R0 $R1 "" 64
      StrCpy $R1 $R1 64
      !insertmacro ompMessage "Completed, but some backup files could not be removed:" "操作已完成，但部分备份文件无法移除："
      DetailPrint "$R2 $R0"
      MessageBox MB_OK|MB_ICONEXCLAMATION "$R2$\r$\n$R0" /SD IDOK
      Goto ompDone
    ${ElseIf} $R0 == 3
      !insertmacro ompMessage "Quit OMP Desktop, including the tray app, then retry:" "请退出 OMP Desktop（包括托盘程序）后重试："
    ${ElseIf} $R0 == 4
      !insertmacro ompMessage "A file is in use. Close the program using it, then retry:" "文件被占用，请关闭占用它的程序后重试："
    ${ElseIf} $R0 == 5
      !insertmacro ompMessage "A file not owned by OMP Desktop already exists. Move it aside and retry:" "存在非 OMP Desktop 安装的同名文件，请先移走该文件再重试："
    ${Else}
      !ifdef BUILD_UNINSTALLER
        !insertmacro ompMessage "Could not remove OMP Desktop files:" "无法移除 OMP Desktop 文件："
      !else
        !insertmacro ompMessage "Could not install OMP Desktop files:" "无法安装 OMP Desktop 文件："
      !endif
    ${EndIf}
    DetailPrint "$R2 $INSTDIR $R1"
    MessageBox MB_RETRYCANCEL|MB_ICONSTOP "$R2$\r$\n$INSTDIR$\r$\n$R1" /SD IDCANCEL IDRETRY ompRetry
    SetErrorLevel 2
    Quit
  ompDone:
  ClearErrors
!macroend

!ifdef BUILD_UNINSTALLER
  !macro customRemoveFiles
    !insertmacro ompTools
    !insertmacro ompApply uninstall
    ; Only remove the root if empty. Unknown files, including setup, stay put.
    RMDir "$INSTDIR"
    ClearErrors
  !macroend
!else
  Var ompInventoryHash
  !macro customInstallApplicationFiles
    !define OMP_SAFE_INSTALL
    ; Never launch a legacy uninstaller. Setup may itself be running from
    ; INSTDIR: extract and execute everything from the private NSIS temp dir.
    !insertmacro ompTools
    SetCompress off
    File "/oname=$PLUGINSDIR\app.7z" "${APP_64}"
    SetCompress auto
    Nsis7z::Extract "$PLUGINSDIR\app.7z"
    File "/oname=${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"
    CreateDirectory "$INSTDIR"
    !insertmacro ompApply install
    StrCpy $ompInventoryHash $R1

    ; Keep electron-updater's differential download baseline.
    SetShellVarContext current
    !insertmacro copyFile "$EXEPATH" "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
    SetOutPath "$INSTDIR"
  !macroend

  !macro customInstall
    !ifndef OMP_SAFE_INSTALL
      !error "Missing app-builder-lib safe install hook. Apply the project postinstall patches."
    !endif
    ClearErrors
    WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstalledFilesSHA256 "$ompInventoryHash"
    ${If} ${Errors}
      !insertmacro ompMessage "Could not register the installed file inventory." "无法在注册表中记录安装文件清单。"
      MessageBox MB_OK|MB_ICONSTOP "$R2" /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
  !macroend
!endif
