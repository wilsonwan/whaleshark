package io.github.wilsonwan.whaleshark

import java.io.File
import java.util.Properties
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element

private const val ANDROID = "http://schemas.android.com/apk/res/android"

class ManifestTest {
    private val manifest = parse(mergedManifest())
    private val application = manifest.getElementsByTagName("application").item(0) as Element

    @Test
    fun minimumIsAndroid14() {
        val usesSdk = manifest.getElementsByTagName("uses-sdk").item(0) as Element
        assertEquals("34", usesSdk.getAttributeNS(ANDROID, "minSdkVersion"))
    }

    @Test
    fun nothingLocksOrientationOrSize() {
        for (element in manifest.elements()) {
            for (attribute in listOf("screenOrientation", "maxAspectRatio", "minAspectRatio")) {
                assertEquals(element.tagName, "", element.getAttributeNS(ANDROID, attribute))
            }
            assertTrue(element.getAttributeNS(ANDROID, "resizeableActivity") != "false")
            assertTrue(element.getAttributeNS(ANDROID, "name") != "android.max_aspect")
        }
    }

    @Test
    fun backupsAreOff() {
        assertEquals("false", application.getAttributeNS(ANDROID, "allowBackup"))
    }

    @Test
    fun dataExtractionRulesExcludeEverything() {
        val reference = application.getAttributeNS(ANDROID, "dataExtractionRules")
        val rules = parse(File("src/main/res/xml/${reference.removePrefix("@xml/")}.xml"))
        val domains =
            setOf(
                "root",
                "file",
                "database",
                "sharedpref",
                "external",
                "device_root",
                "device_file",
                "device_database",
                "device_sharedpref",
            )
        for (transfer in listOf("cloud-backup", "device-transfer", "cross-platform-transfer")) {
            val section = rules.getElementsByTagName(transfer).item(0) as Element
            val rulesInSection = section.elements().drop(1)
            assertEquals(
                transfer,
                emptyList<Element>(),
                rulesInSection.filter { it.tagName == "include" },
            )
            val excluded =
                rulesInSection
                    .filter { it.tagName == "exclude" && it.getAttribute("path") == "." }
                    .map { it.getAttribute("domain") }
                    .toSet()
            assertEquals(transfer, domains, excluded)
        }
    }
}

private fun mergedManifest(): File {
    val properties = Properties()
    ManifestTest::class
        .java
        .classLoader!!
        .getResourceAsStream("com/android/tools/test_config.properties")!!
        .use(properties::load)
    return File(properties.getProperty("android_merged_manifest"))
}

private fun parse(file: File): Element =
    DocumentBuilderFactory.newInstance()
        .apply { isNamespaceAware = true }
        .newDocumentBuilder()
        .parse(file)
        .documentElement

private fun Element.elements(): List<Element> {
    val all = getElementsByTagName("*")
    return listOf(this) + (0 until all.length).map { all.item(it) as Element }
}
