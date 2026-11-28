!include "getProcessInfo.nsh"
Var pid
!define MUI_FINISHPAGE_NOAUTOCLOSE

!macro EmulsionStage EN ZH
  SetDetailsPrint both
  ${If} $LANGUAGE == 2052
    DetailPrint "${ZH}"
  ${ElseIf} $LANGUAGE == 1028
    DetailPrint "${ZH}"
  ${Else}
    DetailPrint "${EN}"
  ${EndIf}
  SetDetailsPrint listonly
!macroend

!macro customHeader
  ShowInstDetails show
  !ifdef BUILD_UNINSTALLER
    ShowUninstDetails show
  !endif
!macroend

!macro customPageAfterChangeDir
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW EmulsionInstallPageShow
  Function EmulsionInstallPageShow
    SetDetailsView show
    !insertmacro EmulsionStage "Preparing installation, please wait..." "正在准备安装，请稍候…"
  FunctionEnd
!macroend

!macro customCheckAppRunning
  SetDetailsView show
  !insertmacro EmulsionStage "Checking whether Emulsion is running..." "正在检查 Emulsion 是否已退出..."
  !insertmacro _CHECK_APP_RUNNING
  !ifndef BUILD_UNINSTALLER
    ${If} $hasPerUserInstallation == "1"
    ${OrIf} $hasPerMachineInstallation == "1"
      !insertmacro EmulsionStage "Updating program files: removing the previous version and installing the new version. Please wait..." "正在更新程序文件：移除旧版并安装新版，请稍候..."
    ${Else}
      !insertmacro EmulsionStage "Extracting and writing program files..." "正在解压并写入程序文件..."
    ${EndIf}
  !endif
!macroend

!macro customFiles_x64
  !insertmacro EmulsionStage "Saving installation information and creating shortcuts..." "正在保存安装信息并创建快捷方式..."
!macroend

!macro customInstall
  !insertmacro EmulsionStage "Installation completed. Click Next to continue." "安装完成。点击“下一步”继续。"
!macroend
