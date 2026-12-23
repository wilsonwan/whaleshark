import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inventoryName } from "../apps/desktop/src/update/inventory.ts";

const lookMs = 250;
/** Windows checks an unsigned program before its first start, which took up to 30 seconds. */
const openingMs = 60_000;

// The installer keeps an older menu entry, which an update of the app pointed at a folder that is gone.
// NSIS shares identical uncompressed File blocks with the ordinary installer.
// preInit runs before electron-builder's single-installer and multi-user setup.
const include = `!macro deleteKeptInstaller
  Delete "$LOCALAPPDATA\\\${APP_INSTALLER_STORE_FILE}"
  \${GetParent} "$LOCALAPPDATA\\\${APP_INSTALLER_STORE_FILE}" $0
  RMDir "$0"
!macroend

!ifndef BUILD_UNINSTALLER
SetDatablockOptimize on
!macro preInit
  \${GetParameters} $0
  StrCmp $EXEFILE "stage.exe" stage
  StrCpy $1 $EXEDIR 7 -43
  StrCmp $1 ".stage-" stage
  ClearErrors
  \${GetOptions} $0 "/WHALESHARK" $1
  IfErrors manual

  stage:
    SetErrorLevel 1
    IfSilent 0 invalid
    StrCmpS $0 "/S /WHALESHARK-STAGE" 0 invalid
    StrCmpS $EXEFILE "stage.exe" 0 invalid
    StrCmp $LOCALAPPDATA "$PROFILE\\AppData\\Local" 0 invalid
    StrCpy $1 $EXEDIR "" -36
    StrCmp $EXEDIR "$LOCALAPPDATA\\Programs\\Whaleshark\\.stage-$1" 0 invalid
    System::Alloc 16
    Pop $2
    StrCmp $2 0 invalid
    System::Call 'rpcrt4::UuidFromStringW(w r1, p r2)i.r3'
    System::Free $2
    StrCmp $3 0 0 invalid
    StrCpy $2 $EXEDIR 3
    System::Call 'kernel32::GetDriveTypeW(w r2)i.r3'
    StrCmp $3 3 0 invalid

    StrCpy $2 $EXEPATH
  inspect:
    System::Call 'kernel32::GetFileAttributesW(w r2)i.r3'
    IntOp $3 $3 & 0x400
    StrCmp $3 0 0 invalid
    \${GetParent} "$2" $2
    StrLen $3 $2
    IntCmp $3 3 extract extract inspect

  extract:
    StrCpy $2 "$EXEDIR\\\${VERSION}"
    StrLen $3 $2
    IntOp $4 \${NSIS_MAX_STRLEN} - 64
    IntCmp $3 $4 invalid 0 invalid
    System::Call 'kernel32::CreateDirectoryW(w r2, p 0)i.r3'
    StrCmp $3 1 0 invalid
    ClearErrors
    SetOutPath "$2"
    IfErrors invalid
    InitPluginsDir
    SetCompress off
    File /oname=$PLUGINSDIR\\stage.7z "\${APP_64}"
    SetCompress auto
    IfErrors invalid
    Nsis7z::Extract "$PLUGINSDIR\\stage.7z"
    IfErrors invalid
    IfFileExists "$OUTDIR\\${inventoryName}" 0 invalid
    SetErrorLevel 0
  invalid:
    Quit
  manual:
    ClearErrors
!macroend
!macro customInstall
  !insertmacro deleteKeptInstaller
  \${if} \${FileExists} "$newStartMenuLink"
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "\${APP_DESCRIPTION}"
    ClearErrors
    WinShell::SetLnkAUMI "$newStartMenuLink" "\${APP_ID}"
  \${endIf}
  \${ifNot} \${Silent}
    FindWindow $1 "#32770" "" $hwndparent
    FindWindow $1 "#32770" "" $hwndparent $1
    GetDlgItem $1 $1 1000
    SendMessage $1 \${WM_SETTEXT} 0 "STR:Opening Whaleshark..."
    \${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" ""
    StrCpy $2 0
    \${Do}
      Sleep ${lookMs}
      IntOp $2 $2 + ${lookMs}
      StrCpy $3 0
      FindWindow $1 "Chrome_WidgetWin_1" "Whaleshark"
      \${If} $1 <> 0
        System::Call 'user32::IsWindowVisible(p r1)i.r3'
      \${EndIf}
      \${If} $3 <> 0
      \${OrIf} $2 >= ${openingMs}
        \${Break}
      \${EndIf}
    \${Loop}
    HideWindow
    \${If} $3 <> 0
      System::Call 'user32::SetForegroundWindow(p r1)'
    \${EndIf}
  \${endIf}
!macroend
!else
!macro customUnInstall
  \${ifNot} \${isUpdated}
    DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "Whaleshark"
    !insertmacro deleteKeptInstaller
  \${endIf}
!macroend
!endif
`;

export function stageInclude(projectDir: string) {
  const resources = join(projectDir, "build");
  mkdirSync(resources);
  const file = join(resources, "stage.nsh");
  writeFileSync(file, include, { flag: "wx" });
  return file;
}
