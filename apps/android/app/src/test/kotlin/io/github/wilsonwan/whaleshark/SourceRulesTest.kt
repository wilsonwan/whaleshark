package io.github.wilsonwan.whaleshark

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Test

class SourceRulesTest {
    @Test
    fun mainSourcesHoldNoColourLiterals() {
        val found =
            kotlinFiles(File("src/main")).flatMap { file -> colourLiterals(file.readText()) }
        assertEquals(emptyList<String>(), found)
    }

    @Test
    fun colourLiteralsAreCaught() {
        assertEquals(listOf("Color(0x"), colourLiterals("val c = Color(0xFF1D5BD6)"))
        assertEquals(listOf("Color( 0x"), colourLiterals("val c = Color( 0x1D5BD6)"))
        assertEquals(listOf("0xFF1D5BD6"), colourLiterals("val argb = 0xFF1D5BD6"))
        assertEquals(listOf("#1d5bd6"), colourLiterals("""parseColor("#1d5bd6")"""))
    }

    @Test
    fun noExperimentalApiIsOptedInto() {
        val found =
            kotlinFiles(File("..").canonicalFile)
                .filter { it.name != "SourceRulesTest.kt" }
                .flatMap { file -> experimentalOptIns(file.readText()) }
        assertEquals(emptyList<String>(), found)
    }

    @Test
    fun experimentalMaterialOptInsAreCaught() {
        assertEquals(
            listOf("ExperimentalMaterial3ExpressiveApi"),
            experimentalOptIns("@OptIn(ExperimentalMaterial3ExpressiveApi::class)"),
        )
        assertEquals(
            listOf("ExperimentalMaterial3Api"),
            experimentalOptIns(
                """freeCompilerArgs.add("-opt-in=androidx.compose.material3.ExperimentalMaterial3Api")"""
            ),
        )
        assertEquals(
            listOf("OPT_IN_USAGE_ERROR"),
            experimentalOptIns("""@Suppress("OPT_IN_USAGE_ERROR") fun screen() {}"""),
        )
        assertEquals(
            listOf("OPT_IN_USAGE"),
            experimentalOptIns("""@file:Suppress("OPT_IN_USAGE")"""),
        )
    }
}

private val colourLiteral =
    Regex("""Color\(\s*0x|\b0x[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?\b|#[0-9A-Fa-f]{3,8}\b""")
private val experimentalOptIn = Regex("""ExperimentalMaterial3\w*|OPT_IN_USAGE\w*""")

fun colourLiterals(source: String) = colourLiteral.findAll(source).map { it.value }.toList()

fun experimentalOptIns(source: String) = experimentalOptIn.findAll(source).map { it.value }.toList()

fun kotlinFiles(root: File) =
    root
        .walk()
        .onEnter { it.name != "build" && !it.name.startsWith(".") }
        .filter { it.isFile && (it.name.endsWith(".kt") || it.name.endsWith(".kts")) }
        .toList()
