package io.github.wilsonwan.whaleshark.connection

/** The remote command the desktop app runs too. Nothing from a connection is part of it. */
const val ATTACH_COMMAND =
    "sh -c 'p=\"\${XDG_DATA_HOME:-}\"; case \"\$p\" in /*) ;; *) p=\"\$HOME/.local/share\";; esac; " +
        "d=\"\$p/whaleshark/server/current\"; if [ -x \"\$d/node\" ]; then " +
        "exec \"\$d/node\" \"\$d/lib/main.js\" attach; " +
        "else echo \"WHALESHARK-ATTACH 1 not-installed\"; fi'"
