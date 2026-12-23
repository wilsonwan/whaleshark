package io.github.wilsonwan.whaleshark

import java.io.File
import org.junit.Assert.*
import org.junit.Test

class SuppressionsTest {
    private val manifest = "app/src/main/AndroidManifest.xml"
    private val request = "app/src/main/kotlin/io/github/wilsonwan/whaleshark/NotificationSetup.kt"
    private val page = "app/src/main/kotlin/io/github/wilsonwan/whaleshark/PageFrame.kt"
    private val browser = "app/src/main/kotlin/io/github/wilsonwan/whaleshark/WebPage.kt"
    private val provider =
        "connection/src/main/kotlin/io/github/wilsonwan/whaleshark/connection/Ed25519Verification.kt"
    private val providerDeclaration =
        Regex(
            """@Suppress\("DEPRECATION"\) // Android 14 has no other constructor of Provider\.\s+internal class Ed25519Verification : Provider\(NAME, 1\.0, "Verifies Ed25519 signatures"\)"""
        )
    private val permission =
        Regex(
            """<uses-permission\s+android:name="android\.permission\.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS"\s+tools:ignore="BatteryLife"\s*/> +<!-- [^<>\r\n]+ -->"""
        )
    private val builder =
        Regex(
            """@SuppressLint\("BatteryLife"\) +// [^\n]+\s+private fun batteryRequest\(uri: Uri\) =\s+Intent\(Settings\.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, uri\)"""
        )
    private val load =
        Regex(
            """@SuppressLint\("SetJavaScriptEnabled"\) +// [^\n]+\s+fun load\(\s+bytes: ByteArray,\s+current: \(\) -> Boolean,\s+stopped: \(PageStop\) -> Unit,"""
        )
    private val protect =
        Regex("""@SuppressLint\("SetJavaScriptEnabled"\) +// [^\n]+\s+private fun protect\(\) \{""")
    private val suppression =
        Regex(
            """@(?:\w+:\s*)?(?:[\w.]+\.)?Suppress(?:Lint|Warnings)?\s*\(|[\w.-]+:ignore\s*=|\bnoinspection\b"""
        )

    private val aliasedImport =
        Regex("""(?m)^\s*import\s+(?:[\w.]+\.)?Suppress(?:Lint|Warnings)?\s+as\b""")
    private val exceptions =
        mapOf(manifest to permission, request to builder, page to load, browser to protect)

    @Test
    fun onlyTheKnownDeclarationsSuppressARule() {
        val root = File("..").canonicalFile
        val sources =
            root
                .walk()
                .onEnter { it.name != "build" && !it.name.startsWith(".") }
                .filter { it.isFile && it.extension in setOf("kt", "kts", "java", "xml") }
        for ((path, pattern) in exceptions) {
            assertEquals(path, 1, pattern.findAll(root.resolve(path).readText()).count())
        }
        for (file in sources) {
            val path = file.relativeTo(root).invariantSeparatorsPath
            assertFalse(path, hasExtraSuppression(path, file.readText()))
        }
    }

    private fun hasExtraSuppression(path: String, source: String): Boolean {
        val remaining = exceptions[path]?.replace(source, "") ?: source
        val checked =
            if (path == provider) providerDeclaration.replaceFirst(remaining, "")
            else if (path.endsWith("Test.kt")) remaining.replace(Regex("\"\"\".*?\"\"\""), "")
            else remaining
        return suppression.containsMatchIn(checked) || aliasedImport.containsMatchIn(checked)
    }

    @Test
    fun extraSuppressionBesidePermissionIsCaught() {
        val original = File("..", manifest).readText()
        val extra =
            """<uses-permission android:name="android.permission.CAMERA" tools:ignore="NewApi" /> <!-- extra -->"""
        assertTrue(hasExtraSuppression(manifest, original.replace(" -->", " --> $extra")))
    }

    @Test
    fun scriptsAreAllowedOnlyWhereAPageIsLoaded() {
        val original = File("..", page).readText()
        val allowed = load.find(original)!!.value
        val rule = """@SuppressLint("SetJavaScriptEnabled")"""
        assertFalse(hasExtraSuppression(page, original))
        assertTrue(hasExtraSuppression(page.replace("PageFrame", "Other"), original))
        val elsewhere =
            original.replace("    fun release()", "    $rule // Why.\n    fun release()")
        assertNotEquals(original, elsewhere)
        assertTrue(hasExtraSuppression(page, elsewhere))
        for (wrong in
            listOf(
                allowed.replace("fun load(", "fun open("),
                allowed.replace("Enabled\")", "Enabled\", \"NewApi\")"),
                allowed.replace(rule, """$rule @Suppress("DEPRECATION")"""),
                allowed.replace(Regex(" +// [^\n]+"), ""),
            )) {
            assertNotEquals(allowed, wrong)
            assertTrue(wrong, hasExtraSuppression(page, original.replace(allowed, wrong)))
        }
    }

    @Test
    fun scriptsAreAllowedInTheBrowserOnlyWhereItsPageIsProtected() {
        val original = File("..", browser).readText()
        val allowed = protect.find(original)!!.value
        val rule = """@SuppressLint("SetJavaScriptEnabled")"""
        assertFalse(hasExtraSuppression(browser, original))
        assertTrue(hasExtraSuppression(browser.replace("WebPage", "Other"), original))
        assertTrue(hasExtraSuppression(page, original))
        val elsewhere =
            original.replace("    private fun fit()", "    $rule // Why.\n    private fun fit()")
        assertNotEquals(original, elsewhere)
        assertTrue(hasExtraSuppression(browser, elsewhere))
        for (wrong in
            listOf(
                allowed.replace("fun protect(", "fun open("),
                allowed.replace("Enabled\")", "Enabled\", \"NewApi\")"),
                allowed.replace("SetJavaScriptEnabled", "NewApi"),
                allowed.replace(rule, """$rule @Suppress("DEPRECATION")"""),
                allowed.replace(Regex(" +// [^\n]+"), ""),
            )) {
            assertNotEquals(allowed, wrong)
            assertTrue(wrong, hasExtraSuppression(browser, original.replace(allowed, wrong)))
        }
    }

    @Test
    fun alternateToolsPrefixIsCaught() {
        val xml =
            """<manifest xmlns:other="http://schemas.android.com/tools" other:ignore="NewApi" />"""
        assertTrue(hasExtraSuppression(manifest, xml))
    }

    @Test
    fun aliasedSuppressionIsCaught() {
        val alias = "import android.annotation.SuppressLint as Quiet"
        assertTrue(hasExtraSuppression(request, "$alias\n@Quiet(\"NewApi\") fun screen() {}"))
    }

    @Test
    fun deprecationExceptionRequiresTheOriginalPathAndDeclaration() {
        val path = provider
        val original = File("..", path).readText()
        assertTrue(hasExtraSuppression("elsewhere/Ed25519Verification.kt", original))
        assertTrue(
            hasExtraSuppression(path, original.replace("class Ed25519Verification", "class Other"))
        )
    }

    @Test
    fun widerAndAdditionalSuppressionsAreCaught() {
        assertTrue(suppression.containsMatchIn("""@file:SuppressLint("BatteryLife")"""))
        assertTrue(suppression.containsMatchIn("""@Suppress("NewApi")"""))
        assertTrue(suppression.containsMatchIn("""tools:ignore="BatteryLife,NewApi""""))
        assertTrue(suppression.containsMatchIn("""//noinspection BatteryLife"""))
    }
}
