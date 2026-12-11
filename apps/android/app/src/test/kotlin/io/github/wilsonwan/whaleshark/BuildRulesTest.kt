package io.github.wilsonwan.whaleshark

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BuildRulesTest {
    private val androidRoot = File("..").canonicalFile
    private val catalog = androidRoot.resolve("gradle/libs.versions.toml")

    @Test
    fun everyVersionIsExact() {
        val buildFiles =
            androidRoot
                .walk()
                .onEnter { it.name != "build" && !it.name.startsWith(".") }
                .filter { it.name.endsWith(".gradle.kts") }
                .toList()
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
    fun projectsCannotDeclareRepositories() {
        val settings = androidRoot.resolve("settings.gradle.kts").readText()
        assertTrue(settings.contains("repositoriesMode = RepositoriesMode.FAIL_ON_PROJECT_REPOS"))
    }

    @Test
    fun dependencyVerificationIsOn() {
        val metadata = androidRoot.resolve("gradle/verification-metadata.xml").readText()
        assertTrue(metadata.contains("<verify-metadata>true</verify-metadata>"))
    }
}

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
