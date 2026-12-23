import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inventoryName } from "../apps/desktop/src/update/inventory.ts";

// NSIS shares identical uncompressed File blocks with the ordinary installer.
// preInit runs before electron-builder's single-installer and multi-user setup.
const include = `!ifndef BUILD_UNINSTALLER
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
!else
!macro customUnInstall
  \${ifNot} \${isUpdated}
    DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "Whaleshark"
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
