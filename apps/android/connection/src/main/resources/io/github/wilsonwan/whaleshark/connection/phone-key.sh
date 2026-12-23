set -uf
umask 077
LC_ALL=C
export LC_ALL

say() {
    echo "WHALESHARK-KEY 1 $1"
    exit 0
}

facts() {
    set -- $(ls -ldni "$1" 2>/dev/null)
    [ $# -ge 6 ] || return 1
    inode=$1 mode=$2 links=$3 owner=$4 group=$5 size=$6
}

check_folder() {
    [ ! -L "$folder" ] || say folder-link
    if [ ! -e "$folder" ]; then
        [ "$action" = add ] || say missing
        mkdir "$folder" && chmod 700 "$folder" || say failed
    fi
    [ -d "$folder" ] || say folder-other
    facts "$folder" || say failed
    [ "$owner" = "$(id -u)" ] || say folder-owner
    case $mode in ??w*) ;; *) say folder-read-only ;; esac
    case $mode in ?????w* | ????????w*) chmod go-w "$folder" || say failed ;; esac
}

check_file() {
    [ ! -L "$file" ] || say file-link
    [ -e "$file" ] || return 1
    [ -f "$file" ] || say file-other
    facts "$file" || return 1
    [ "$links" = 1 ] || say file-link
    [ "$owner" = "$(id -u)" ] || say file-owner
    [ "$size" -le 1048576 ] || say too-large
    case $mode in ??w*) ;; *) say file-read-only ;; esac
    [ -r "$file" ] || say unreadable
}

first() {
    [ "$1" -eq 0 ] || head -c "$1" "$2"
}

ends_line() {
    [ ! -s "$1" ] || [ "$(tail -c 1 "$1" | wc -l)" -eq 1 ]
}

edit() {
    if [ "$action" = add ]; then
        cat "$1" || return 1
        if ends_line "$1"; then printf '%s\n' "$line"; else printf '\n%s' "$line"; fi
        return
    fi
    kept=$(($(wc -c <"$1") - ${#line} - 1))
    [ "$kept" -ge 0 ] && first "$kept" "$1"
}

is_last() {
    tail -c $((${#line} + 1)) "$1" >"$work/end" || say failed
    printf '%s\n' "$line" >"$work/line"
    if cmp -s "$work/end" "$work/line"; then
        first $(($(wc -c <"$1") - ${#line} - 1)) "$1" >"$work/start" || say failed
        ends_line "$work/start"
        return
    fi
    printf '\n%s' "$line" >"$work/line"
    cmp -s "$work/end" "$work/line"
}

main() {
    folder=$HOME/.ssh
    file=$folder/authorized_keys
    work=$folder/.authorized_keys.whaleshark-phone-$id
    missed=
    attempt=0
    check_folder
    trap 'rm -rf "$work"' EXIT
    trap 'exit 1' HUP INT TERM
    rm -rf "$work"
    mkdir "$work" || say failed
    while [ "$attempt" -lt 20 ]; do
        attempt=$((attempt + 1))
        check_folder
        rm -f "$work/next"
        if check_file; then
            held="$inode $mode $group"
            command exec 3<"$file" 2>/dev/null && command exec 4<"$file" 2>/dev/null || continue
            cat <&3 >"$work/base" && cp -p "$file" "$work/next" || say failed
        else
            [ "$action" = add ] || say missing
            held=
            : >"$work/base"
            : >"$work/next"
        fi
        source=$work/base
        if [ -n "$missed" ] && cmp -s "$work/base" "$work/written"; then source=$work/late; fi
        if [ "$action" = add ]; then
            if grep -qxF -e "$line" "$source"; then say already; fi
        else
            is_last "$source" || say missing
        fi
        edit "$source" >"$work/next" && chmod go-w "$work/next" || say failed
        cp "$work/next" "$work/written" || say failed
        sync "$work/next" 2>/dev/null
        if [ -z "$held" ]; then
            ln "$work/next" "$file" 2>/dev/null && say done
            [ -e "$file" ] || [ -L "$file" ] || say failed
            continue
        fi
        facts "$work/next" && [ "$group" = "${held##* }" ] || say failed
        check_file && [ "$inode $mode $group" = "$held" ] || continue
        cmp -s "$work/base" "$file" || continue
        mv -f "$work/next" "$file" || say failed
        cat <&4 >"$work/late" || say failed
        if cmp -s "$work/base" "$work/late"; then say done; fi
        missed=yes
    done
    say busy
}

main
