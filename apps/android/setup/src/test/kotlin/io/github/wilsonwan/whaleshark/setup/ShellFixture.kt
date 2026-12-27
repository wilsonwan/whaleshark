package io.github.wilsonwan.whaleshark.setup

import io.github.wilsonwan.whaleshark.connection.RemoteCommand
import io.github.wilsonwan.whaleshark.connection.TestSshServer
import io.github.wilsonwan.whaleshark.connection.WAIT_SECONDS
import java.io.File
import java.nio.file.Files
import java.util.concurrent.TimeUnit

private val runLine = Regex("""\nrun='([a-f0-9]{12})'\n""")
private const val ZERO = "000000000000"

internal class ShellFixture(private val root: File, private val server: TestSshServer) {
    val now = System.currentTimeMillis() / 1000
    val home = root.resolve("home ' $(oops)").apply { mkdir() }
    val bin = root.resolve("bin").apply { mkdir() }
    val program = home.resolve("data/whaleshark/server")
    private val archive = root.resolve("archive")
    val env =
        mutableMapOf(
            "HOME" to home.path,
            "TMPDIR" to root.path,
            "PATH" to bin.path,
            "PROGRAM" to program.path,
            "VERSION" to fixtureRelease.version,
            "FILE" to archive.path,
            "PREVIEW" to PREVIEW,
            "RESULT" to ROLLED,
            "WHALESHARK_TERMINAL_HOST" to "detached",
        )
    val calls
        get() = home.resolve("calls").takeIf(File::exists)?.readLines().orEmpty()

    fun folder(stage: Stage) = program.resolve(".stage-${stage.run}")

    private fun stub(name: String, body: String) {
        bin.resolve(name).apply {
            writeText(
                "#!/bin/sh\n" +
                    "echo \"$name \$*\" >> \"\$HOME/calls\"\n" +
                    body.trimIndent() +
                    "\n"
            )
            check(setExecutable(true, true))
        }
    }

    init {
        for (key in listOf("DATA", "CONFIG", "RUNTIME", "CACHE", "STATE")) {
            val dir = home.resolve(key.lowercase()).apply { mkdir() }
            env["XDG_" + key + if (key == "RUNTIME") "_DIR" else "_HOME"] = dir.path
        }
        check(File("/bin/sh").canExecute()) { "Setup tests need /bin/sh" }
        for (tool in
            "id stat dirname tail cat ln cp mkdir mv rmdir rm head tar gzip sha256sum readlink"
                .split(" ")) {
            val file = File("/usr/bin/$tool")
            check(file.canExecute()) { "Setup tests need $file" }
            Files.createSymbolicLink(bin.resolve(tool).toPath(), file.toPath())
        }
        stub("date", "echo $now")
        stub("uname", $$"""case "$1" in -s) echo Linux;; -m) echo "$CPU";; *) exit 91;; esac""")
        stub("getconf", $$"""[ "$*" = GNU_LIBC_VERSION ] && echo 'glibc 2.28'""")
        stub("ldd", "echo musl >&2")
        stub("df", $$"""[ "$1" = -Pk ] && [ -d "$2" ] && echo "fs 999999 1 ${FREE:-716800} 2% /"""")
        stub(
            "systemctl",
            $$"""
            case "$*" in
                "--user show --property=Version") exit 0 ;;
                "--user show --property=ActiveState,Job whaleshark-update.service") echo ActiveState=inactive ;;
                "--user is-active whaleshark-server.service") echo "$STATE"; exit "$STATUS" ;;
                *) exit 91 ;;
            esac
        """,
        )
        stub(
            "loginctl",
            $$"""
            case "$*" in
                "--no-ask-password show-user $(id -u) --property=Linger --value") echo no ;;
                "--no-ask-password enable-linger $(id -u)") exit "${ENABLE:-0}" ;;
                *) exit 91 ;;
            esac
        """,
        )
        val download =
            $$"""
            cat "$FILE"
            exit "${DOWNLOAD:-0}"
        """
        stub(
            "curl",
            $$"""[ "$*" = "-fsSL --max-time 600 --proto-redir =https $URL" ] || exit 91
            $$download""",
        )
        stub(
            "wget",
            $$"""
            [ "$*" = "-q -T 60 -O - --https-only --max-redirect=0 --server-response -i -" ] || exit 91
            read -r url
            [ "$url" = "$URL" ] || exit 92
            if [ -n "$REDIRECT" ]; then
                if [ -n "$HEADER" ]; then printf '%*s\n' "$HEADER" x >&2; fi
                echo "Location: $REDIRECT" >&2
                exit 8
            fi
            $$download
        """,
        )
    }

    fun expect(
        action: String,
        cpu: Cpu = Cpu.X64,
        key: String = "fixture",
        bytes: ByteArray? = null,
    ) {
        val arch = cpu.name.lowercase()
        val file = fixtureRelease[cpu]
        env["CPU"] = if (cpu == Cpu.X64) "x86_64" else "aarch64"
        env["URL"] = file.url
        if (action == "stage") archive.writeBytes(bytes ?: resource("$arch.tar.gz"))
        val dynamic = action in listOf("stage", "install", "installIfStopped")
        val expected = resource(if (dynamic) "$key-$arch-$action-$ZERO" else action)
        val environment = env.toMap()
        server.setup = { remote ->
            val input = remote.input()
            val checked =
                if (dynamic) {
                    val run = checkNotNull(runLine.find(input.decodeToString())).groupValues[1]
                    expected
                        .decodeToString()
                        .replace("\nrun='$ZERO'\n", "\nrun='$run'\n")
                        .encodeToByteArray()
                } else expected
            if (!checked.contentEquals(input)) {
                remote.write(MARKER)
                93
            } else runShell(remote, input, environment)
        }
    }

    private fun runShell(remote: RemoteCommand, input: ByteArray, env: Map<String, String>): Int {
        val out = root.resolve("stdout")
        val err = root.resolve("stderr")
        val shell =
            ProcessBuilder("/bin/sh", "-s").directory(home).redirectOutput(out).redirectError(err)
        shell.environment().apply {
            clear()
            putAll(env)
        }
        val child = shell.start()
        try {
            child.outputStream.use { it.write(input) }
            check(child.waitFor(WAIT_SECONDS, TimeUnit.SECONDS))
            out.inputStream().use { it.copyTo(remote.stdout) }
            remote.stdout.flush()
            err.inputStream().use { it.copyTo(remote.stderr) }
            remote.stderr.flush()
            return child.exitValue()
        } finally {
            if (child.isAlive) child.destroyForcibly().waitFor()
        }
    }
}
