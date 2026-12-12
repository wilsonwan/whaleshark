package io.github.wilsonwan.whaleshark.connection

const val ATTACH_COMMAND =
    "sh -c 'p=\"\${XDG_DATA_HOME:-}\"; case \"\$p\" in /*) ;; *) p=\"\$HOME/.local/share\";; esac; " +
        "d=\"\$p/whaleshark/server/current\"; if [ -x \"\$d/node\" ]; then " +
        "exec \"\$d/node\" \"\$d/lib/main.js\" attach; " +
        "else echo \"WHALESHARK-ATTACH 1 not-installed\"; fi'"
