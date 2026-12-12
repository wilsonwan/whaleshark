package io.github.wilsonwan.whaleshark.connection

import java.io.File
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AttachCommandTest {
    @get:Rule val temporary = TemporaryFolder()

    private val workFolder: File by lazy { temporary.newFolder("work") }

    private class Output(val stdout: String, val stderr: String, val exit: Int)

    private fun homeFolder(name: String = "home") = temporary.newFolder(name)

    private fun installNode(dataHome: File, script: String, executable: Boolean = true) {
        val node = dataHome.resolve("whaleshark/server/current/node")
        node.parentFile.mkdirs()
        node.writeText(script)
        node.setExecutable(executable)
    }

    private fun printsItsArguments(label: String) =
        "#!/bin/sh\nprintf '$label'\nfor a in \"\$@\"; do printf ' [%s]' \"\$a\"; done\nprintf '\\n'\n"

    private fun run(home: File, xdgDataHome: String?): Output {
        val builder = ProcessBuilder("/bin/sh", "-c", ATTACH_COMMAND).directory(workFolder)
        builder.environment().clear()
        builder.environment()["HOME"] = home.path
        if (xdgDataHome != null) builder.environment()["XDG_DATA_HOME"] = xdgDataHome
        builder.redirectInput(ProcessBuilder.Redirect.from(File("/dev/null")))
        val process = builder.start()
        val stdout = process.inputStream.readBytes().decodeToString()
        val stderr = process.errorStream.readBytes().decodeToString()
        assertTrue(process.waitFor(30, TimeUnit.SECONDS))
        return Output(stdout, stderr, process.exitValue())
    }

    private fun assertRan(output: Output, label: String, dataHome: File) {
        val current = dataHome.resolve("whaleshark/server/current")
        assertEquals("$label [$current/lib/main.js] [attach]\n", output.stdout)
        assertEquals("", output.stderr)
        assertEquals(0, output.exit)
    }

    private fun assertNotInstalled(output: Output) {
        assertEquals("WHALESHARK-ATTACH 1 not-installed\n", output.stdout)
        assertEquals("", output.stderr)
        assertEquals(0, output.exit)
    }

    @Test
    fun theCommandIsTheFixedText() {
        val expected =
            "sh -c 'p=\"§{XDG_DATA_HOME:-}\"; case \"§p\" in /*) ;; *) p=\"§HOME/.local/share\";; esac; " +
                "d=\"§p/whaleshark/server/current\"; if [ -x \"§d/node\" ]; then " +
                "exec \"§d/node\" \"§d/lib/main.js\" attach; " +
                "else echo \"WHALESHARK-ATTACH 1 not-installed\"; fi'"
        assertEquals(expected.replace('§', '$'), ATTACH_COMMAND)
    }

    @Test
    fun withNoXdgDataHomeTheNodeUnderTheHomeFolderRunsWithAttachAsItsArgument() {
        val home = homeFolder()
        val share = home.resolve(".local/share")
        installNode(share, printsItsArguments("home-node"))
        assertRan(run(home, null), "home-node", share)
    }

    @Test
    fun anAbsoluteXdgDataHomeIsUsed() {
        val home = homeFolder()
        val share = temporary.newFolder("xdg-share")
        installNode(share, printsItsArguments("xdg-node"))
        installNode(home.resolve(".local/share"), printsItsArguments("home-node"))
        assertRan(run(home, share.path), "xdg-node", share)
    }

    @Test
    fun aRelativeXdgDataHomeIsIgnored() {
        val home = homeFolder()
        val share = home.resolve(".local/share")
        installNode(share, printsItsArguments("home-node"))
        installNode(workFolder.resolve("relative/share"), printsItsArguments("relative-node"))
        assertRan(run(home, "relative/share"), "home-node", share)
    }

    @Test
    fun anEmptyXdgDataHomeIsIgnored() {
        val home = homeFolder()
        val share = home.resolve(".local/share")
        installNode(share, printsItsArguments("home-node"))
        assertRan(run(home, ""), "home-node", share)
    }

    @Test
    fun anAbsoluteXdgDataHomeWithoutANodeDoesNotFallBackToTheHomeFolder() {
        val home = homeFolder()
        installNode(home.resolve(".local/share"), printsItsArguments("home-node"))
        assertNotInstalled(run(home, temporary.newFolder("empty-share").path))
    }

    @Test
    fun withoutANodeItPrintsNotInstalled() {
        assertNotInstalled(run(homeFolder(), null))
        assertNotInstalled(run(homeFolder("other"), temporary.newFolder("share").path))
    }

    @Test
    fun aNodeThatIsNotExecutableIsNotInstalled() {
        val home = homeFolder()
        installNode(
            home.resolve(".local/share"),
            printsItsArguments("home-node"),
            executable = false,
        )
        assertNotInstalled(run(home, null))
    }

    @Test
    fun aHomeFolderWithSpacesQuotesAndDollarsIsOneWord() {
        val home = homeFolder("ho me 'q\"x\$y")
        assertTrue(home.name.contains('\''))
        val share = home.resolve(".local/share")
        installNode(share, printsItsArguments("odd-node"))
        assertRan(run(home, null), "odd-node", share)
    }

    @Test
    fun theNodeReceivesExactlyTheMainScriptAndAttach() {
        val home = homeFolder()
        installNode(home.resolve(".local/share"), "#!/bin/sh\nprintf '%s' \"\$#\"\n")
        assertEquals("2", run(home, null).stdout)
    }
}
