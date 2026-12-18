import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const testShellScript = String.raw`#!/bin/sh
set -f
printf 'pid %s\n' "$$"
chunk=yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy
chunk="$chunk$chunk$chunk$chunk$chunk$chunk$chunk$chunk"
chunk="$chunk$chunk$chunk$chunk$chunk$chunk$chunk$chunk"
while :; do
  printf 'ws$ '
  IFS= read -r line || exit 0
  printf 'got %s\n' "$line"
  set -- $line
  case "$1" in
    lines)
      i=1
      while [ "$i" -le "$2" ]; do printf 'line %s\n' "$i"; i=$((i + 1)); done
      ;;
    split)
      printf 'frag\033[32m'
      IFS= read -r release || :
      printf 'ment\033[0m\n'
      ;;
    colors) printf '\033[31mred\033[0m   \n' ;;
    wide)
      printf 'ws$ '
      IFS= read -r release || exit 0
      i=0
      while [ "$i" -lt 200 ]; do printf 'row %s %s\n' "$i" "$2"; i=$((i + 1)); done
      ;;
    combining)
      printf 'x'
      i=0
      while [ "$i" -lt 2500 ]; do printf '\360\235\205\247'; i=$((i + 1)); done
      ;;
    held-flood)
      i=0
      while [ "$i" -lt 100 ]; do printf '%s\n' "$chunk"; i=$((i+1)); done
      printf 'waiting for release\n'
      IFS= read -r release || exit 0
      while :; do printf '%s\n' "$chunk"; done
      ;;
    flood) while :; do printf '%s\n' "$chunk"; done ;;
    exit) exit "$2" ;;
    signal) kill -s "$2" $$ ;;
    ignore-hangup)
      trap 'printf hup > "$HOME/hangup"' HUP
      printf 'ignoring hangups\n'
      ;;
    title)
      shift
      printf '\033]0;%s\007' "$*"
      ;;
    alternate) printf '\033[?1049h\033[Hon the alternate screen\n' ;;
    red) printf '\033[31mred text\033[0m\n' ;;
    stop) kill -s STOP $$ ;;
    pid) printf 'pid %s\n' "$$" ;;
    colours)
      row=
      c=0
      while [ "$c" -lt 400 ]; do row="$row\033[38;5;$((c % 200 + 16))mx"; c=$((c + 1)); done
      i=0
      while [ "$i" -lt "$2" ]; do printf "$row\n"; i=$((i + 1)); done
      printf '\033[0mcoloured\n'
      ;;
  esac
done
`;

export function writeTestShell(folder: string): string {
  mkdirSync(folder, { recursive: true });
  const path = join(folder, "test-shell");
  writeFileSync(path, testShellScript, { mode: 0o755 });
  return path;
}
