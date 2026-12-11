package io.github.wilsonwan.whaleshark

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BuildRulesTest {
    private val androidRoot = File("..").canonicalFile
    private val catalog = androidRoot.resolve("gradle/libs.versions.toml")

    private fun androidFiles(name: (String) -> Boolean) =
        androidRoot
            .walk()
            .onEnter { it.name != "build" && !it.name.startsWith(".") }
            .filter { it.isFile && name(it.name) }
            .toList()

    private fun buildFiles() = androidFiles { it.endsWith(".gradle.kts") }

    private fun lintXmlFiles() = androidFiles { it == "lint.xml" }

    @Test
    fun everyVersionIsExact() {
        val buildFiles = buildFiles()
        assertTrue(
            buildFiles
                .map { it.name }
                .containsAll(listOf("settings.gradle.kts", "build.gradle.kts"))
        )
        for (file in buildFiles + catalog) {
            assertEquals(file.path, emptyList<String>(), nonExactVersions(file.readText()))
        }
    }

    @Test
    fun aPlusVersionInTheCatalogIsCaught() {
        val planted = catalog.readText().replace("junit = \"4.13.2\"", "junit = \"4.+\"")
        assertEquals(listOf("4.+"), nonExactVersions(planted))
    }

    @Test
    fun dynamicVersionsInBuildScriptsAreCaught() {
        assertEquals(listOf("4.+"), nonExactVersions("""implementation("junit:junit:4.+")"""))
        assertEquals(listOf("latest.release"), nonExactVersions("""version = "latest.release""""))
        assertEquals(
            listOf("[1.0,2.0)"),
            nonExactVersions("""lib = { module = "a:b", version = "[1.0,2.0)" }"""),
        )
        assertEquals(
            listOf("require"),
            nonExactVersions("""lib = { module = "a:b", version = { require = "1.0" } }"""),
        )
        assertEquals(
            listOf("1.0-SNAPSHOT"),
            nonExactVersions("""id("a.b") version "1.0-SNAPSHOT""""),
        )
    }

    @Test
    fun lintTurnsOffOnlyTheReleaseChecks() {
        val overrides =
            lintXmlFiles().flatMap { lintIssueOverrides(it.readText()) } +
                buildFiles().flatMap { lintDslOverrides(it.readText()) }
        assertEquals(releaseChecks, overrides.toSet())
    }

    @Test
    fun anotherLintOverrideIsCaught() {
        val lintXml = androidRoot.resolve("app/lint.xml").readText()
        val planted =
            lintXml.replace(
                "</lint>",
                """<issue id="UnusedResources" severity="ignore" /></lint>""",
            )
        assertEquals(releaseChecks + "UnusedResources", lintIssueOverrides(planted).toSet())
        assertEquals(
            listOf("disable"),
            lintDslOverrides("""lint { disable += "UnusedResources" }"""),
        )
        assertEquals(listOf("baseline"), lintDslOverrides("""lint { baseline = file("b.xml") }"""))
    }

    @Test
    fun projectsCannotDeclareRepositories() {
        val settings = androidRoot.resolve("settings.gradle.kts").readText()
        assertTrue(settings.contains("repositoriesMode = RepositoriesMode.FAIL_ON_PROJECT_REPOS"))
    }

    @Test
    fun dependencyVerificationIsStrict() {
        val metadata = androidRoot.resolve("gradle/verification-metadata.xml").readText()
        assertTrue(metadata.contains("<verify-metadata>true</verify-metadata>"))
        assertEquals(emptyList<String>(), verificationLoopholes(metadata))
        val properties = androidRoot.resolve("gradle.properties").readText()
        assertEquals(emptyList<String>(), verificationModesOtherThanStrict(properties))
    }

    @Test
    fun verificationLoopholesAreCaught() {
        assertEquals(
            listOf("<trusted-artifacts>", "<trust"),
            verificationLoopholes(
                """<trusted-artifacts><trust group="com.example"/></trusted-artifacts>"""
            ),
        )
        assertEquals(
            listOf("<ignored-keys>"),
            verificationLoopholes("<ignored-keys></ignored-keys>"),
        )
        assertEquals(
            listOf("lenient"),
            verificationModesOtherThanStrict("org.gradle.dependency.verification=lenient"),
        )
        assertEquals(
            listOf("off"),
            verificationModesOtherThanStrict("org.gradle.dependency.verification = off"),
        )
        assertEquals(
            emptyList<String>(),
            verificationModesOtherThanStrict("org.gradle.dependency.verification=strict"),
        )
    }
}

private val verificationLoophole = Regex("""<trusted-artifacts>|<trust\b|<ignored-keys>""")
private val verificationMode =
    Regex("""(?m)^\s*org\.gradle\.dependency\.verification\s*[=:]\s*(\S*)""")

fun verificationLoopholes(metadata: String) =
    verificationLoophole.findAll(metadata).map { it.value }.toList()

fun verificationModesOtherThanStrict(properties: String) =
    verificationMode
        .findAll(properties)
        .map { it.groupValues[1] }
        .filter { it != "strict" }
        .toList()

private val releaseChecks =
    setOf("AndroidGradlePluginVersion", "GradleDependency", "NewerVersionAvailable")
private val lintIssue = Regex("""<issue\b[^>]*\bid\s*=\s*"([^"]*)"""")
private val lintDslOverride =
    Regex(
        """\b(disable|enable|checkOnly|informational|error|fatal|warning|baseline|lintConfig|ignoreWarnings|ignoreTestSources|checkReleaseBuilds|quiet)\b\s*(?:\+=|=|\()"""
    )

fun lintIssueOverrides(lintXml: String): List<String> =
    lintIssue.findAll(lintXml).flatMap { it.groupValues[1].split(',') }.map(String::trim).toList()

fun lintDslOverrides(buildScript: String): List<String> =
    lintDslOverride
        .findAll(buildScript.substringAfter("lint {", "").substringBefore("}"))
        .map {
            it.groupValues[1]
        }
        .toList()

private val catalogVersion = Regex("""(?m)^\s*[\w.-]+\s*=\s*"([^"\n]*)"""")
private val declaredVersion = Regex("""\bversion\s*=?\s*\(?\s*"([^"\n]*)"""")
private val coordinateVersion = Regex(""""[\w.-]+:[\w.-]+:([^"\n]*)"""")
private val richVersion = Regex("""\b(strictly|require|prefer|reject)\s*[=(]""")
private val exactVersion = Regex("""[0-9][0-9A-Za-z._-]*""")

fun nonExactVersions(text: String): List<String> {
    val versionsTable =
        text.substringAfter("[versions]", missingDelimiterValue = "").substringBefore("\n[")
    val versions =
        catalogVersion.findAll(versionsTable).map { it.groupValues[1] } +
            declaredVersion.findAll(text).map { it.groupValues[1] } +
            coordinateVersion.findAll(text).map { it.groupValues[1] }
    val inexact = versions.filter {
        !exactVersion.matches(it) || it.contains("latest.") || it.endsWith("SNAPSHOT")
    }
    return (inexact + richVersion.findAll(text).map { it.groupValues[1] }).toList()
}
