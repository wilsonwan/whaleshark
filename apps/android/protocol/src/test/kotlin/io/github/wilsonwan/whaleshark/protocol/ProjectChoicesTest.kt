package io.github.wilsonwan.whaleshark.protocol

import java.util.Base64
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class ProjectChoicesTest {
    private val opus = NewSessionAgent("claudecode", "opus", null, true)

    private fun entity(more: JsonObject) =
        readProject(
            Fields(
                JsonObject(
                    buildJsonObject {
                        put("name", "shop-web")
                        put("path", "/code/shop-web")
                    } + more
                ),
                "data",
            )
        )

    @Test
    fun automaticPullDistinguishesOffFromFollowingTheComputer() {
        for (value in listOf(true, false, null)) {
            val params = setProjectAutoPull("shop", value).params
            assertEquals(JsonPrimitive(value), params.getValue("gitAutoPull"))
        }
        val project =
            entity(
                buildJsonObject {
                    put("gitAutoPull", false)
                    putJsonObject("gitAutoPullStatus") {
                        put("state", "skipped")
                        put("reason", "untracked")
                        put("behind", 2)
                    }
                }
            )
        assertEquals(false, project.gitAutoPull)
        assertEquals(GitAutoPullStatus("skipped", null, 2L, "untracked"), project.gitAutoPullStatus)
        assertNull(entity(buildJsonObject {}).gitAutoPull)
    }

    @Test
    fun folderAgentChoicesReadBothValuesAndResetOneAgent() {
        fun read(choices: JsonObject) =
            entity(buildJsonObject { put("agentOverrides", choices) }).agentOverrides
        assertTrue(entity(JsonObject(emptyMap())).agentOverrides.isEmpty())
        val choices = buildJsonObject {
            put("one", false)
            put("two", true)
        }
        assertEquals(mapOf("one" to false, "two" to true), read(choices))
        for (enabled in listOf(true, false, null)) {
            val request = setFolderAgent("p", "two", enabled)
            val expected = buildJsonObject {
                put("project", "p")
                putJsonObject("agentOverride") {
                    put("agent", "two")
                    put("enabled", enabled?.let { JsonPrimitive(it) } ?: JsonNull)
                }
            }
            assertEquals(expected, request.params)
        }
        assertThrows(JsonReadException::class.java) { read(buildJsonObject { put("!", true) }) }
        assertThrows(JsonReadException::class.java) {
            read(buildJsonObject { for (i in 0..ProtocolLimits.MAX_AGENTS) put("a$i", true) })
        }
    }

    @Test
    fun aProjectCarriesWhatWasChosenForItAndNothingElse() {
        val chosen = buildJsonObject {
            putJsonObject("startAgent") {
                put("agent", "claudecode")
                put("model", "opus")
                put("thinkingLevel", JsonNull)
                put("fast", true)
            }
            put("startMode", "a-later-mode")
            put("icon", LETTER_ICON)
        }
        val project = entity(chosen)
        assertEquals(opus, project.startAgent)
        assertEquals("a-later-mode", project.startMode)
        assertEquals(LETTER_ICON, project.icon)
        val plain = entity(JsonObject(emptyMap()))
        assertNull(plain.startAgent)
        assertNull(plain.startMode)
        assertNull(plain.icon)
        assertNull(plain.folderMark)
    }

    @Test
    fun aFolderCanRestoreInheritedBrowserAccessWithoutChangingOtherSettings() {
        for (allowed in listOf(false, true)) {
            val computer = changeSettings(SettingsChange(agentBrowserAccess = allowed)).params
            val choice = setProjectBrowserAccess("shop", allowed).params
            assertEquals(buildJsonObject { put("agentBrowserAccess", allowed) }, computer)
            assertEquals(JsonPrimitive("shop"), choice["project"])
            assertEquals(computer, JsonObject(choice - "project"))
            assertEquals(allowed, entity(computer).agentBrowserAccess)
        }
        assertEquals(JsonNull, setProjectBrowserAccess("shop", null).params["agentBrowserAccess"])
        assertNull(entity(JsonObject(emptyMap())).agentBrowserAccess)
        assertFalse("agentBrowserAccess" in changeSettings(SettingsChange(keepAwake = true)).params)
    }

    @Test
    fun titleInstructionsHaveTheSameByteAndControlLimitsOnBothScopes() {
        val most = "🌊".repeat(499) + "\n\té"
        for (text in listOf(most, "", "\t \n", "  Short titles.  ")) {
            val value = text.ifBlank { "" }
            val change = changeSettings(SettingsChange(titleInstructions = text)).params
            val choice = setProjectTitleInstructions("p", text).params
            assertEquals(buildJsonObject { put("titleInstructions", value) }, change)
            assertEquals(JsonPrimitive("p"), choice["project"])
            assertEquals(change, JsonObject(choice - "project"))
            assertEquals(value, entity(change).titleInstructions)
        }
        assertNull(entity(JsonObject(emptyMap())).titleInstructions)
        for (bad in listOf(most + "x", " ".repeat(2001), "a\u0000", "\r", "\u0085")) {
            assertThrows(IllegalArgumentException::class.java) {
                setProjectTitleInstructions("p", bad)
            }
            assertThrows(IllegalArgumentException::class.java) {
                changeSettings(SettingsChange(titleInstructions = bad))
            }
            assertThrows(JsonReadException::class.java) {
                entity(buildJsonObject { put("titleInstructions", bad) })
            }
        }
    }

    @Test
    fun howTextsAreWrittenIsReadAndSentWithItsRules() {
        fun read(style: String) =
            entity(
                    buildJsonObject {
                        putJsonObject("gitText") {
                            put("style", style)
                            put("rules", "Start with TEA:")
                        }
                    }
                )
                .gitText
        for (style in listOf(null) + GitTextStyle.entries) {
            val text = ProjectGitText(style, "Start with TEA:")
            assertEquals(text, read(style?.wire ?: "inherit"))
            assertEquals(
                read(style?.wire ?: "inherit"),
                entity(JsonObject(setProjectGitText("p", text).params - "project")).gitText,
            )
        }
        assertNull(read("a-later-style"))
        assertNull(entity(JsonObject(emptyMap())).gitText)
        val most = "é".repeat(1000)
        setProjectGitText("p", ProjectGitText(null, most))
        for (bad in listOf(most + "a", "a\u0000")) {
            assertThrows(IllegalArgumentException::class.java) {
                setProjectGitText("p", ProjectGitText(null, bad))
            }
            assertThrows(IllegalArgumentException::class.java) {
                changeSettings(SettingsChange(gitTextRules = bad))
            }
        }
    }

    @Test
    fun eachChoiceIsSentAloneAndNullTakesItBack() {
        val agent = setProjectAgent("p", opus).params
        assertEquals(setOf("project", "startAgent"), agent.keys)
        assertEquals(JsonNull, setProjectAgent("p", null).params["startAgent"])
        assertEquals(
            JsonPrimitive("ask"),
            setProjectMode("p", PermissionMode.ASK).params["startMode"],
        )
        assertEquals(JsonNull, setProjectMode("p", null).params["startMode"])
        assertEquals(JsonPrimitive("a/b.png"), setProjectIcon("p", "a/b.png").params["icon"])
        assertEquals(JsonNull, setProjectIcon("p", null).params["icon"])
        assertEquals(
            setOf("project", "icon"),
            setProjectIcon("p", LETTER_ICON).params.keys,
        )
        assertEquals(
            setOf("project", "icon"),
            setProjectIcon("p", "logo.png").params.keys,
        )
        assertEquals(
            buildJsonObject {
                put("project", "p")
                put("icon", JsonNull)
                put("folderMark", JsonNull)
            },
            setProjectIcon("p", null).params,
        )
    }

    @Test
    fun aMarkTravelsWithTheLetterOnWritesAndDirectoryChanges() {
        val marks =
            listOf(
                FolderMark.Symbol("map-pin", 0) to
                    buildJsonObject {
                        put("kind", "symbol")
                        put("name", "map-pin")
                        put("color", 0)
                    },
                FolderMark.Emoji("👩🏽‍💻") to
                    buildJsonObject {
                        put("kind", "emoji")
                        put("value", "👩🏽‍💻")
                    },
                FolderMark.Initials("茶٣", 17) to
                    buildJsonObject {
                        put("kind", "initials")
                        put("value", "茶٣")
                        put("color", 17)
                    },
            )
        for ((mark, payload) in marks) {
            val written = setProjectIcon("p", LETTER_ICON, mark).params
            assertEquals(setOf("project", "icon", "folderMark"), written.keys)
            assertEquals(JsonPrimitive(LETTER_ICON), written["icon"])
            assertEquals(payload, written["folderMark"])
            assertEquals(mark, entity(JsonObject(written - "project")).folderMark)
            for (path in listOf("logo.png", null)) assertThrows(
                IllegalArgumentException::class.java
            ) {
                setProjectIcon("p", path, mark)
            }
        }
    }

    @Test
    fun invalidMarksCannotBeSentAndNewKindsDoNotHideTheFolder() {
        for (mark in
            listOf(
                FolderMark.Symbol("missing", 0),
                FolderMark.Symbol("folder", -1),
                FolderMark.Symbol("folder", 18),
                FolderMark.Emoji("text"),
                FolderMark.Initials("A", 18),
                FolderMark.Initials("abc", 1),
            )) assertThrows(IllegalArgumentException::class.java) {
            setProjectIcon("p", LETTER_ICON, mark)
        }
        for (kind in listOf("later", "symbol", "emoji", "initials")) {
            val project =
                entity(
                    buildJsonObject {
                        put("icon", LETTER_ICON)
                        putJsonObject("folderMark") {
                            put("kind", kind)
                            put("name", "later")
                            put("value", "text")
                            put("color", 0.5)
                        }
                    }
                )
            assertNull(project.folderMark)
            assertEquals(LETTER_ICON, project.icon)
        }
    }

    @Test
    fun oneEmojiCanBeComposedAndInitialsCountCodePoints() {
        assertEquals(18, folderMarkColors.size)
        for (symbol in folderSymbolGroups.values.flatten()) assertTrue(
            symbol.emoji,
            validFolderEmoji(symbol.emoji),
        )
        val full = "👩‍".repeat(8) + "👩🏾"
        assertEquals(64, full.toByteArray().size)
        for (emoji in
            listOf(
                "🌱",
                "🇳🇿",
                "♥️",
                "👍🏽",
                "🧑🏻‍🤝‍🧑🏾",
                "👨‍👩‍👧‍👦",
                "🏳️‍🌈",
                "1️⃣",
                full,
            )) assertTrue(emoji, validFolderEmoji(emoji))
        for (text in
            listOf(
                "",
                "abc",
                "1",
                "a️⃣",
                "🇳",
                "🏾",
                "🐳🏾",
                "🐳🐳",
                "👩‍",
                full + "‍👩",
            )) assertFalse(text, validFolderEmoji(text))
        for (text in listOf("a", "Ё", "Å2", "字文", "٣٤", "𐐀𝟘")) assertTrue(
            text,
            validFolderInitials(text),
        )
        for (text in listOf("", "a b", "abc", "🦊", "A!", "²", "Ⅵ", "١٢٣")) assertFalse(
            text,
            validFolderInitials(text),
        )
    }

    @Test
    fun thePictureListStaysWithinTheFolderAndTheCombinedLimits() {
        fun picture(path: String, size: Int = 1) = buildJsonObject {
            put("path", path)
            put("type", "image/png")
            put("data", Base64.getEncoder().encodeToString(ByteArray(size)))
        }
        fun read(icons: List<JsonObject>) =
            SessionMethods.projectIcons.result(buildJsonObject { put("icons", JsonArray(icons)) })
        val full = listOf(picture("one.png", ICON_BYTES - 1), picture("web/two.png"))
        assertEquals(2, read(full).size)
        assertThrows(JsonReadException::class.java) { read(full + picture("more.png")) }
        val twelve = List(12) { picture("logo$it.png") }
        assertEquals(12, read(twelve).size)
        assertThrows(JsonReadException::class.java) { read(twelve + picture("one.png")) }
        for (path in listOf("", "/logo.png", "../logo.png", "a//b", "a/./b", "🍀".repeat(257))) {
            assertThrows(JsonReadException::class.java) { read(listOf(picture(path))) }
            if (path.isNotEmpty())
                assertThrows(IllegalArgumentException::class.java) { setProjectIcon("p", path) }
        }
    }

    @Test
    fun readsThePicturesThatMayBeTheIcon() {
        fun answer(data: String) = buildJsonObject {
            putJsonArray("icons") {
                addJsonObject {
                    put("path", "public/logo.png")
                    put("version", "v1")
                    put("type", "image/png")
                    put("data", data)
                }
            }
        }
        val bytes = byteArrayOf(1, 2, 3)
        val read =
            SessionMethods.projectIcons.result(answer(Base64.getEncoder().encodeToString(bytes)))
        assertEquals("public/logo.png", read.single().path)
        assertArrayEquals(bytes, read.single().data)
        assertThrows(JsonReadException::class.java) {
            SessionMethods.projectIcons.result(answer("not base64!"))
        }
    }
}
