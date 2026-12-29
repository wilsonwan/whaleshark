package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.connection.VisualDrawing
import io.github.wilsonwan.whaleshark.connection.phoneFeatures
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Test

class SourceRulesTest {
    @Test
    fun thePhoneAnnouncesEveryFeatureItChecks() {
        val sources =
            kotlinFiles(File("..").canonicalFile)
                .filter { "/src/main/" in it.invariantSeparatorsPath }
                .associateWith { it.readText() }
        val names = mutableMapOf<String, String>()
        for ((file, source) in sources) {
            for ((key, value) in stringConstant.findAll(source).map { it.destructured }) {
                names["${file.nameWithoutExtension}.$key"] = value
                if (key != "FEATURE") names[key] = value
            }
        }
        val checked = sources.flatMap { (file, source) ->
            featureChecks(source).map {
                val key = if (it == "FEATURE") "${file.nameWithoutExtension}.$it" else it
                names[key] ?: key.removeSurrounding("\"")
            }
        }
        val viewer =
            object : VisualDrawing by VisualDrawing({ _, _ -> error("Unused") }) {
                override val supportsMcpApps = true
            }
        assertEquals(emptySet<String>(), checked.toSet() - phoneFeatures(viewer).toSet())
    }

    @Test
    fun featureChecksIncludeSubscriptionsAndOptionalConnections() {
        val source =
            """
            "extra" !in it.features
            SOME_FEATURE in session.connection.features
            connected?.features?.contains(Other.FEATURE)
            ServerPart(
                Links.FEATURE,
            )
            one.has(Guests.LOANS)
            """
                .trimIndent()
        assertEquals(
            listOf("\"extra\"", "SOME_FEATURE", "Other.FEATURE", "Links.FEATURE", "Guests.LOANS"),
            featureChecks(source),
        )
    }

    @Test
    fun whatTheServerSaysOfItselfNeedsNoAnnouncement() {
        assertEquals(
            listOf("SOME_FEATURE"),
            featureChecks("OTHER in open.serverHello.features && SOME_FEATURE in open.features"),
        )
    }

    @Test
    fun hasChecksLiteralFeaturesButJsonFieldsAreNotFeatures() {
        val source =
            """
            private fun JSONObject.session() = has("line")
            private fun Followed.supported() = has("never-announced")
            """
                .trimIndent()
        assertEquals(listOf("\"never-announced\""), featureChecks(source))
    }

    @Test
    fun aVoiceInstallationFlagAndTheParameterForwardedByToldByServerAreNotFeatureNames() {
        val source =
            """
            TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED !in it.features.orEmpty()
            fun has(feature: String) = connected?.features.orEmpty().contains(feature)
            has(Hub.REACH)
            """
                .trimIndent()
        assertEquals(listOf("Hub.REACH"), featureChecks(source))
    }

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

private val stringConstant = Regex("""const\s+val\s+(\w+)\s*=\s*"([^"]+)"""")

private const val OPERAND = """("[^"\n]+"|[\w.]+)"""
private val featureCheck =
    Regex(
        """(?<![\w.])$OPERAND\s+!?in\s+[\w?.]*\bfeatures\b""" +
            """|(?:\bfeatures(?:\??\.orEmpty\(\))?\??\.contains|\bServerPart)\(\s*$OPERAND""" +
            """|\bhas\(\s*(?=["A-Z])$OPERAND\s*\)"""
    )

private val jsonReader = Regex("""(?m)^private fun JSONObject\..*(?:\n[ \t].*)*""")

private fun featureChecks(source: String) =
    featureCheck
        .findAll(source)
        .filterNot { it.value.endsWith("serverHello.features") }
        .filterNot { match ->
            match.value.startsWith("has(") &&
                jsonReader.findAll(source).any { match.range.first in it.range }
        }
        .map { match -> match.groupValues.drop(1).first { it.isNotEmpty() } }
        .filterNot { it == "feature" || it == "TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED" }
        .toList()
