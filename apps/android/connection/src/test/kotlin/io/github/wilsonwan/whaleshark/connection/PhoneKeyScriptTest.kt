package io.github.wilsonwan.whaleshark.connection

import java.io.File
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions
import java.util.Base64
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val ONCE = $$"[ -e \"$HOME/once\" ] && exec \"$REAL\" \"$@\"; : >\"$HOME/once\"\n"

class PhoneKeyScriptTest {
    @get:Rule val temporary = TemporaryFolder()

    private val cases =
        Json.parseToJsonElement(
                checkNotNull(javaClass.getResource("/authorized-keys-cases.json")).readText()
            )
            .jsonObject
    private val phone = cases.getValue("phone").jsonObject
    private val id = phone.getValue("id").jsonPrimitive.content
    private val line = phone.getValue("line").jsonPrimitive.content

    private val script = checkNotNull(packedKeyScript())

    private lateinit var home: File
    private lateinit var stubs: File
    private lateinit var folder: File
    private lateinit var file: File

    @Before
    fun makeHome() {
        stubs = temporary.newFolder("stubs")
        freshHome()
    }

    private fun freshHome() {
        home = temporary.newFolder()
        folder = home.resolve(".ssh")
        file = folder.resolve("authorized_keys")
    }

    private fun run(action: KeyAction): String {
        val builder = ProcessBuilder("/bin/sh", "-s").directory(home).redirectErrorStream(true)
        val path = System.getenv("PATH") ?: "/usr/bin:/bin"
        builder.environment().clear()
        builder.environment()["HOME"] = home.path
        builder.environment()["PATH"] = "$stubs:$path"
        val process = builder.start()
        try {
            process.outputStream.use { it.write(keyScript(script, action, id, line).toByteArray()) }
            val output = process.inputStream.readBytes().decodeToString()
            assertTrue(process.waitFor(WAIT_SECONDS, TimeUnit.SECONDS))
            assertTrue(output, output.startsWith("WHALESHARK-KEY 1 ") && output.endsWith("\n"))
            return output.removePrefix("WHALESHARK-KEY 1 ").trimEnd('\n')
        } finally {
            process.destroyForcibly()
        }
    }

    private fun add() = run(KeyAction.ADD)

    private fun takeBack() = run(KeyAction.TAKE_BACK)

    private fun place(text: String?, mode: String = "rw-------") {
        folder.mkdir()
        setMode(folder, "rwx------")
        if (text == null) return
        file.writeText(text, Charsets.ISO_8859_1)
        setMode(file, mode)
    }

    private fun text() = file.readText(Charsets.ISO_8859_1)

    private fun mode(of: File) =
        PosixFilePermissions.toString(Files.getPosixFilePermissions(of.toPath()))

    private fun setMode(of: File, mode: String) {
        Files.setPosixFilePermissions(of.toPath(), PosixFilePermissions.fromString(mode))
    }

    private fun assertNothingLeft() =
        assertEquals(listOf("authorized_keys"), folder.list().orEmpty().toList())

    /** Runs [before] in place of the command [name], which then does its own work. */
    private fun stub(name: String, before: String) {
        val real = listOf("/usr/bin/$name", "/bin/$name").first { File(it).canExecute() }
        val stub = stubs.resolve(name)
        stub.writeText(
            "#!/bin/sh\nREAL=$real\nFILE=${file.path}\n$before\nexec \"\$REAL\" \"\$@\"\n"
        )
        assertTrue(stub.setExecutable(true))
    }

    private fun withPhone(text: JsonElement?) =
        text?.jsonPrimitive?.contentOrNull?.replace("PHONE", line)

    @Test
    fun theLineIsTheOneTheServerWrites() {
        val key = Base64.getDecoder().decode(phone.getValue("publicKey").jsonPrimitive.content)
        assertEquals(line, phoneLine(id, key))
        assertTrue(phoneLineId(key).matches(Regex("[0-9a-f]{32}")))
        assertEquals(phoneLineId(key), phoneLineId(key.copyOf()))
    }

    @Test
    fun theLineAPersonRunsLetsThePhoneInAndLeavesTheOthers() {
        val key = Base64.getDecoder().decode(phone.getValue("publicKey").jsonPrimitive.content)
        val others = "ssh-ed25519 AAAA maren@office"
        for (before in listOf(null, others)) {
            freshHome()
            if (before != null) place(before)
            val shell = ProcessBuilder("/bin/sh", "-c", letInCommand(key)).redirectErrorStream(true)
            shell.environment()["HOME"] = home.path
            val process = shell.start()
            assertEquals("", process.inputStream.readBytes().decodeToString())
            assertEquals(0, process.waitFor())
            val lines = text().lines().filter { it.isNotEmpty() }
            assertEquals(listOfNotNull(before, phoneLine(phoneLineId(key), key)), lines)
            assertEquals("rwx------", mode(folder))
            assertEquals("rw-------", mode(file))
        }
    }

    @Test
    fun addsTheLineAsTheServerDoesAndTakesItBack() {
        for (case in cases.getValue("added").jsonArray.map { it.jsonObject }) {
            val name = case.getValue("name").jsonPrimitive.content
            val before = withPhone(case["before"])
            val after = withPhone(case["after"])
            freshHome()
            if (before != null) place(before)
            assertEquals(name, "done", add())
            assertEquals(name, after, text())
            assertEquals(name, "already", add())
            assertEquals(name, after, text())
            assertEquals(name, "done", takeBack())
            assertEquals(name, before.orEmpty(), text())
            assertNothingLeft()
        }
    }

    @Test
    fun aLineThatIsNotExactlyThePhonesIsNeitherTakenForItNorRemoved() {
        for (case in cases.getValue("notOurs").jsonArray) {
            val other = "${withPhone(case)}\n"
            place(other)
            assertEquals(other, "missing", takeBack())
            assertEquals(other, "done", add())
            assertEquals("$other$line\n", text())
            assertEquals(other, "done", takeBack())
            assertEquals(other, text())
        }
    }

    @Test
    fun aLineWithSomethingWrittenAfterItIsNotTakenBack() {
        place("$line\nssh-rsa AAAA me\n")
        assertEquals("missing", takeBack())
        assertEquals("$line\nssh-rsa AAAA me\n", text())
    }

    @Test
    fun takingBackMakesNothing() {
        assertEquals("missing", takeBack())
        assertFalse(folder.exists())
        place(null)
        assertEquals("missing", takeBack())
        assertEquals(emptyList<String>(), folder.list().orEmpty().toList())
    }

    @Test
    fun keepsThePermissionsExceptThatOthersMayNotWrite() {
        assertEquals("done", add())
        assertEquals("rwx------" to "rw-------", mode(folder) to mode(file))

        place("a\n", "rw-r--r--")
        assertEquals("done", add())
        assertEquals("rw-r--r--", mode(file))

        place("a\n", "rw-rw-rw-")
        setMode(folder, "rwxrwxr-x")
        assertEquals("done", add())
        assertEquals("rwxr-xr-x" to "rw-r--r--", mode(folder) to mode(file))
    }

    @Test
    fun leavesAFileAloneThatIsNotAnOrdinaryOneOfTheUser() {
        val elsewhere = home.resolve("elsewhere").apply { writeText("a\n") }

        place(null)
        Files.createSymbolicLink(file.toPath(), elsewhere.toPath())
        assertEquals("file-link", add())
        file.delete()

        Files.createLink(file.toPath(), elsewhere.toPath())
        assertEquals("file-link", add())
        assertEquals("a\n", elsewhere.readText())
        file.delete()

        file.mkdir()
        assertEquals("file-other", add())
        file.delete()

        place("a\n", "r--------")
        assertEquals("file-read-only", add())
        file.delete()

        place("x".repeat(1024 * 1024 + 1))
        assertEquals("too-large", add())
        file.delete()

        setMode(folder, "r-x------")
        assertEquals("folder-read-only", add())
        setMode(folder, "rwx------")
        assertEquals(emptyList<String>(), folder.list().orEmpty().toList())
        folder.delete()

        val other = home.resolve("other").apply { mkdir() }
        Files.createSymbolicLink(folder.toPath(), other.toPath())
        assertEquals("folder-link", add())
        assertEquals(emptyList<String>(), other.list().orEmpty().toList())
        folder.delete()

        folder.writeText("")
        assertEquals("folder-other", add())
    }

    @Test
    fun keepsWhatAnotherProgramWritesMeanwhile() {
        stub("sync", ONCE + $$"echo late >>\"$FILE\"")
        place("a\n")
        assertEquals("done", add())
        assertEquals("a\nlate\n$line\n", text())

        freshHome()
        stub("sync", ONCE + $$"echo b >\"$HOME/new\"; mv \"$HOME/new\" \"$FILE\"")
        place("a\n")
        assertEquals("done", add())
        assertEquals("b\n$line\n", text())

        freshHome()
        stub("sync", ONCE + $$"echo mine >\"$FILE\"")
        assertEquals("done", add())
        assertEquals("mine\n$line\n", text())
        assertNothingLeft()
    }

    @Test
    fun keepsWhatIsWrittenToTheOldFileJustBeforeItIsReplaced() {
        stub("mv", ONCE + $$"echo late >>\"$FILE\"")
        place("a\n")
        assertEquals("done", add())
        assertEquals("a\nlate\n$line\n", text())
        assertNothingLeft()
    }

    @Test
    fun givesUpOnAFileThatNeverRests() {
        stub("sync", $$"echo late >>\"$FILE\"")
        place("a\n")
        assertEquals("busy", add())
        assertEquals("a\n" + "late\n".repeat(20), text())
        assertNothingLeft()
    }

    @Test
    fun aFailedWriteLeavesTheFileAsItWas() {
        stub("mv", "exit 1")
        place("a\n")
        assertEquals("failed", add())
        assertEquals("a\n", text())
        assertNothingLeft()
    }
}
