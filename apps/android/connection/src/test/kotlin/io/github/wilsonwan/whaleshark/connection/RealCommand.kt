package io.github.wilsonwan.whaleshark.connection

import java.io.File

fun realCommand(
    home: File,
    xdgDataHome: String? = null,
    workFolder: File = home,
    line: String = ATTACH_COMMAND,
): CommandBehaviour = { command ->
    val builder = ProcessBuilder("/bin/sh", "-c", line).directory(workFolder)
    builder.environment().clear()
    builder.environment()["HOME"] = home.path
    if (xdgDataHome != null) builder.environment()["XDG_DATA_HOME"] = xdgDataHome
    val process = builder.start()
    try {
        val input =
            Thread(
                    {
                        quietly {
                            process.outputStream.use { copyFlushing(command.stdin, it) }
                        }
                    },
                    "test-real-stdin",
                )
                .apply { start() }
        val errors =
            Thread(
                    {
                        quietly { copyFlushing(process.errorStream, command.stderr) }
                    },
                    "test-real-stderr",
                )
                .apply { start() }
        copyFlushing(process.inputStream, command.stdout)
        errors.join()
        val status = process.waitFor()
        input.interrupt()
        status
    } finally {
        process.destroyForcibly()
    }
}
