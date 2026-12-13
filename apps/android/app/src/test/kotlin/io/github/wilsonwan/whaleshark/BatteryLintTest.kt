package io.github.wilsonwan.whaleshark

import java.io.File
import org.junit.Assert.*
import org.junit.Test

class BatteryLintTest {
    private val manifest = "app/src/main/AndroidManifest.xml"
    private val request = "app/src/main/kotlin/io/github/wilsonwan/whaleshark/NotificationSetup.kt"
    private val permission =
        Regex(
            """<uses-permission\s+android:name="android\.permission\.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS"\s+tools:ignore="BatteryLife"\s*/> +<!-- [^\n]+ -->"""
        )
    private val builder =
        Regex(
            """@SuppressLint\("BatteryLife"\) +// [^\n]+\s+private fun batteryRequest\(uri: Uri\) =\s+Intent\(Settings\.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, uri\)"""
        )
    private val suppression =
        Regex(
            """@(?:\w+:\s*)?(?:[\w.]+\.)?Suppress(?:Lint|Warnings)?\s*\(|\btools:ignore\s*=|\bnoinspection\b"""
        )

    @Test
    fun onlyTheBatteryPermissionAndRequestSetAsidePlayPolicy() {
        val root = File("..").canonicalFile
        val sources =
            root
                .walk()
                .onEnter { it.name != "build" && !it.name.startsWith(".") }
                .filter { it.isFile && it.extension in setOf("kt", "kts", "java", "xml") }
        val exceptions = mapOf(manifest to permission, request to builder)
        for ((path, pattern) in exceptions) {
            assertEquals(path, 1, pattern.findAll(root.resolve(path).readText()).count())
        }
        for (file in sources) {
            val path = file.relativeTo(root).invariantSeparatorsPath
            val source = file.readText()
            val remaining = exceptions[path]?.replace(source, "") ?: source
            val checked =
                if (file.name == "Ed25519Verification.kt")
                    remaining.replaceFirst("""@Suppress("DEPRECATION")""", "")
                else if (file.name.endsWith("Test.kt"))
                    remaining.replace(Regex("\"\"\".*?\"\"\""), "")
                else remaining
            assertFalse(path, suppression.containsMatchIn(checked))
        }
    }

    @Test
    fun widerAndAdditionalSuppressionsAreCaught() {
        assertTrue(suppression.containsMatchIn("""@file:SuppressLint("BatteryLife")"""))
        assertTrue(suppression.containsMatchIn("""@Suppress("NewApi")"""))
        assertTrue(suppression.containsMatchIn("""tools:ignore="BatteryLife,NewApi""""))
        assertTrue(suppression.containsMatchIn("""//noinspection BatteryLife"""))
    }
}
