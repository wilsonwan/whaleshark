package io.github.wilsonwan.whaleshark.setup

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

internal fun resource(name: String) =
    checkNotNull(ExportTest::class.java.getResourceAsStream("/$name")).use { it.readBytes() }

class ExportTest {
    @Test
    fun everyCompleteInputMatchesDesktopBytes() {
        for ((key, text) in
            mapOf(
                "probe" to probeInput,
                "linger" to lingerInput,
                "preview" to previewInput,
                "rollback" to rollbackInput,
            )) {
            assertArrayEquals(resource(key), text.encodeToByteArray())
        }
        val releases =
            mapOf(
                "fixture" to fixtureRelease,
                "short" to shortRelease,
                "wrong" to wrongRelease,
                "boundary" to boundaryRelease,
                "carried" to CarriedServerRelease.release,
            )
        for ((key, release) in releases) {
            if (release == null) continue
            for (cpu in Cpu.entries) {
                val file = release[cpu]
                val arch = cpu.name.lowercase()
                for ((name, script) in
                    mapOf(
                        "stage" to file.stage,
                        "install" to file.install,
                        "installIfStopped" to file.installIfStopped,
                    )) {
                    for (run in listOf("000000000000", "ffffffffffff")) {
                        val input = script.input(run)
                        assertTrue(input.size <= 16384)
                        assertArrayEquals(resource("$key-$arch-$name-$run"), input)
                        val text = input.decodeToString()
                        assertTrue(text.contains("url='${file.url}'"))
                        assertTrue(text.contains("size='${file.size}'"))
                        assertTrue(text.contains("sha='${file.sha256}'"))
                    }
                    for (bad in
                        listOf(
                            "0".repeat(11),
                            "0".repeat(13),
                            "00000000000 ",
                            "00000000000'",
                            "00000$(oops)",
                            "00000000000A",
                            "00000000000z",
                            "00000000000\n",
                        )) {
                        assertThrows(IllegalArgumentException::class.java) { script.input(bad) }
                    }
                }
            }
        }
        assertEquals(64, boundaryRelease.version.length)
        assertEquals(1, boundaryRelease.x64.size)
        assertEquals(160 * 1024 * 1024, boundaryRelease.arm64.size)
    }
}
