package io.github.wilsonwan.whaleshark

import java.io.File
import java.io.InputStream
import java.util.Properties
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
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
    fun onlyExpectedPermissionsAndOptionalHardware() {
        val features = manifest.elements().filter { it.tagName == "uses-feature" }
        assertEquals(
            setOf(
                "android.hardware.camera",
                "android.hardware.camera.any",
                "android.hardware.microphone",
            ),
            features.map { it.getAttributeNS(ANDROID, "name") }.toSet(),
        )
        assertTrue(features.all { it.getAttributeNS(ANDROID, "required") == "false" })
        val asked = manifest.elements().filter { it.tagName.startsWith("uses-permission") }
        val addedByAndroidxCore =
            "io.github.wilsonwan.whaleshark.debug.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"
        val addedByTestLibraries = "android.permission.REORDER_TASKS"
        assertEquals(
            setOf(
                "android.permission.INTERNET",
                "android.permission.ACCESS_NETWORK_STATE",
                "android.permission.FOREGROUND_SERVICE",
                "android.permission.FOREGROUND_SERVICE_SPECIAL_USE",
                "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK",
                "android.permission.POST_NOTIFICATIONS",
                "android.permission.POST_PROMOTED_NOTIFICATIONS",
                "android.permission.RECEIVE_BOOT_COMPLETED",
                "android.permission.WAKE_LOCK",
                "android.permission.USE_BIOMETRIC",
                "android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS",
                "android.permission.CAMERA",
                "android.permission.RECORD_AUDIO",
                "android.permission.ACCESS_LOCAL_NETWORK",
                "android.permission.REQUEST_INSTALL_PACKAGES",
                "android.permission.UPDATE_PACKAGES_WITHOUT_USER_ACTION",
            ),
            asked.map { it.getAttributeNS(ANDROID, "name") }.toSet() -
                addedByAndroidxCore -
                addedByTestLibraries,
        )
    }

    @Test
    fun anInstalledBuildCanBeSeen() {
        val queries = manifest.getElementsByTagName("queries").item(0) as Element
        val actions = queries.elements().filter { it.tagName == "action" }
        assertTrue(
            "android.intent.action.MAIN" in actions.map { it.getAttributeNS(ANDROID, "name") }
        )
    }

    @Test
    fun onlyTheAppCanStartWatchingOrRouteTaps() {
        fun component(name: String) =
            application
                .elements()
                .single { it.getAttributeNS(ANDROID, "name").endsWith(".$name") }
                .also {
                    assertEquals("false", it.getAttributeNS(ANDROID, "exported"))
                }
        val tap = component("NoticeTap")
        assertEquals("activity-alias", tap.tagName)
        assertTrue(tap.getAttributeNS(ANDROID, "targetActivity").endsWith(".TapActivity"))
        assertEquals("activity", component("TapActivity").tagName)
        assertEquals("activity", component("WidgetSettingsActivity").tagName)
        assertEquals("receiver", component("NoticeDismissed").tagName)
        assertEquals("receiver", component("BuildResult").tagName)
        assertEquals("receiver", component("InstallResult").tagName)
        assertEquals("receiver", component("HubWake").tagName)
        val reading = component("ReadAloudService")
        assertEquals("service", reading.tagName)
        assertEquals("mediaPlayback", reading.getAttributeNS(ANDROID, "foregroundServiceType"))
        val purposes =
            mapOf(
                "WatchService" to
                    "Keeps the SSH connections to the user's own computers open while an agent session runs there, to notify the user when it needs them or finishes.",
                "HubService" to
                    "Keeps one quiet SSH connection to a computer of the user's own that the user chose for it, to notify the user when a session on any of their computers needs them or finishes.",
                "SignInService" to
                    "Keeps the SSH connection to the user's own computer open while the user signs in for it in a browser.",
            )
        for ((name, purpose) in purposes) {
            val service = component(name)
            assertEquals("service", service.tagName)
            assertEquals("specialUse", service.getAttributeNS(ANDROID, "foregroundServiceType"))
            val property =
                service.elements().single {
                    it.tagName == "property" &&
                        it.getAttributeNS(ANDROID, "name") ==
                            "android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
                }
            assertEquals(purpose, property.getAttributeNS(ANDROID, "value"))
        }
    }

    @Test
    fun androidAsksForThePartsOfEachProcess() {
        val factory = application.getAttributeNS(ANDROID, "appComponentFactory")
        assertEquals(ProcessParts::class.java.name, factory)
        assertEquals("", application.getAttributeNS(ANDROID, "process"))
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
    fun cleartextTrafficIsAllowedForTwoNamesOnly() {
        assertEquals(null, widerCleartext(application, ::xmlResource))
        assertEquals(
            listOf("src/main/res/xml/network_security.xml"),
            File("src")
                .walk()
                .filter { it.extension == "xml" && "<network-security-config" in it.readText() }
                .map { it.invariantSeparatorsPath }
                .toList(),
        )
    }

    @Test
    fun widerCleartextTrafficIsCaught() {
        val here = domain("localhost")
        val number = domain("127.0.0.1")
        val both = permitted(here + number)
        assertEquals(null, wider(both))
        assertEquals(null, wider("""<base-config cleartextTrafficPermitted="false"/>$both"""))
        for (config in
            listOf(
                """<base-config cleartextTrafficPermitted="true"/>""",
                """<base-config cleartextTrafficPermitted="true"/>$both""",
                """<debug-overrides cleartextTrafficPermitted="true"/>$both""",
                """<domain-config cleartextTrafficPermitted="true"/>""",
                permitted(here),
                permitted(here + here),
                permitted(here + number + domain("10.0.2.2")),
                permitted(here + domain("127.0.0.2")),
                permitted(here + domain("127.0.0.1", subdomains = "true")),
                permitted("$here<domain>127.0.0.1</domain>"),
                permitted(here + number + permitted(domain("example.com"))),
                both + permitted(domain("example.com")),
                "$both<domain-config>${permitted(domain("example.com"))}</domain-config>",
                """<base-config cleartextTrafficPermitted="@bool/open"/>$both""",
            )) {
            assertNotEquals(config, null, wider(config))
        }
        for (value in listOf("true", "TRUE", "@bool/open")) {
            val wide = application("""android:usesCleartextTraffic="$value"""")
            assertNotEquals(value, null, widerCleartext(wide, ::xmlResource))
        }
        val named =
            """android:networkSecurityConfig="@xml/n" android:usesCleartextTraffic="false""""
        assertEquals(null, widerCleartext(application(named)) { config(both) })
    }

    private fun domain(name: String, subdomains: String = "false") =
        """<domain includeSubdomains="$subdomains">$name</domain>"""

    private fun permitted(inside: String) =
        """<domain-config cleartextTrafficPermitted="true">$inside</domain-config>"""

    private fun config(inside: String) =
        parse("<network-security-config>$inside</network-security-config>")

    private fun wider(inside: String) =
        widerCleartext(application("""android:networkSecurityConfig="@xml/n"""")) {
            config(inside)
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

private val namesWithCleartext = listOf("127.0.0.1", "localhost")

/**
 * What lets plain `http` through beyond exactly [namesWithCleartext], or null. The browser needs
 * these two for the pages of the person's computer.
 */
private fun widerCleartext(application: Element, xmlResource: (String) -> Element): String? {
    if (application.getAttributeNS(ANDROID, "usesCleartextTraffic") !in setOf("", "false"))
        return "usesCleartextTraffic"
    val config = application.getAttributeNS(ANDROID, "networkSecurityConfig")
    if (config.isEmpty()) return null
    val permitting =
        xmlResource(config).elements().filter {
            it.getAttribute("cleartextTrafficPermitted") !in setOf("", "false")
        }
    return permitting.firstOrNull { it !== permitting.first() || !it.hasOnlyTheTwoNames() }?.tagName
}

private fun Element.hasOnlyTheTwoNames(): Boolean {
    val inside = elements().drop(1)
    return tagName == "domain-config" &&
        inside.all { it.tagName == "domain" && it.getAttribute("includeSubdomains") == "false" } &&
        inside.map { it.textContent.trim() }.sorted() == namesWithCleartext
}

private fun xmlResource(reference: String) =
    parse(File("src/main/res/xml/${reference.removePrefix("@xml/")}.xml"))

private fun application(attributes: String) =
    parse("""<application xmlns:android="$ANDROID" $attributes/>""")

private fun parse(xml: String): Element = parse(xml.byteInputStream())

private fun mergedManifest(): File {
    val properties = Properties()
    ManifestTest::class
        .java
        .classLoader!!
        .getResourceAsStream("com/android/tools/test_config.properties")!!
        .use(properties::load)
    return File(properties.getProperty("android_merged_manifest"))
}

private fun parse(file: File): Element = file.inputStream().use(::parse)

private fun parse(input: InputStream): Element =
    DocumentBuilderFactory.newInstance()
        .apply { isNamespaceAware = true }
        .newDocumentBuilder()
        .parse(input)
        .documentElement

private fun Element.elements(): List<Element> {
    val all = getElementsByTagName("*")
    return listOf(this) + (0 until all.length).map { all.item(it) as Element }
}
