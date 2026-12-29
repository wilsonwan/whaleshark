package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class MissionLibraryTest {
    private val listed =
        ExportedExamples.table("methods").obj("missions.library").objects("result").first()
    private val folder = listed.objects("entries").first()
    private val mission = "Mi5Si7On9Aa1Bb3Cc5Dd7E"

    private fun read(vararg entries: JsonObject) =
        MissionLibrary.list(mission)
            .method
            .result(listed.with("entries", JsonArray(entries.toList())))
            .entries

    @Test
    fun anUnknownKindAndABrokenEntryAreLeftOut() {
        val kept = listed.objects("entries").last()
        val broken =
            listOf(
                folder.with("kind", "album"),
                folder.with("path", "../up"),
                folder.with("size", "large"),
                JsonObject(folder - "pinned"),
                folder.with("thread", buildJsonObject { put("id", "short") }),
            )
        assertEquals(listOf(kept.str("id")), read(*broken.toTypedArray(), kept).map { it.id })
    }

    @Test
    fun anUnknownOriginStays() {
        assertEquals("automation", read(folder.with("origin", "automation")).single().origin)
    }

    @Test
    fun aProjectSaysWhetherItsServerKeepsFiles() {
        val raw =
            ExportedExamples.table("events")
                .getValue("directory.changed")
                .jsonArray
                .flatMap { it.jsonObject.objects("entities") }
                .first { it["kind"] == JsonPrimitive("mission") && "library" in it.obj("data") }
                .obj("data")
        assertEquals(
            MissionLibraryState(3, 1766048460000),
            readMissionData(Fields(raw, "data")).library,
        )
        assertNull(readMissionData(Fields(JsonObject(raw - "library"), "data")).library)
    }

    @Test
    fun anUploadIsAFileOrARecording() {
        assertEquals(
            JsonPrimitive(true),
            uploadAttachment("Lake.jpg", 8, 1, asFile = true).params["asFile"],
        )
        assertFalse("asFile" in uploadAttachment("Lake.jpg", 8, 1).params)
        assertThrows(IllegalArgumentException::class.java) {
            uploadAttachment("Lake.wav", 8, 1, audio = true, asFile = true)
        }
    }

    @Test
    fun aPathHasNamesThatCanBeStored() {
        fun deep(names: Int) = List(names) { "a" }.joinToString("/")
        val longest = "🐋".repeat(200) + "/" + "b".repeat(199)
        for (path in
            listOf(
                "menu.pdf",
                "Drinks/menu.pdf",
                "...",
                "a".repeat(255),
                longest,
                deep(10),
            )) assertTrue(path, isLibraryPath(path))
        val refused =
            listOf(
                "",
                "/menu",
                "menu/",
                "a//b",
                ".",
                "..",
                "a/./b",
                "../a",
                " ",
                "a/\u3000/b",
                "\uFEFF",
                "a".repeat(256),
                longest + "b",
                deep(11),
                "a\nb",
                "a\u0085",
                "a\u2028b",
                "a\uD800",
            )
        for (path in refused) assertFalse(path, isLibraryPath(path))
        assertFalse(isLibraryName("a/b"))
    }

    @Test
    fun hiddenAndBuiltFilesOfAWholeFolderAreLeftOut() {
        val cases =
            mapOf(
                "site/index.html" to false,
                "site/img/logo.svg" to false,
                ".config/x" to false,
                "node_modules/x.js" to false,
                ".env" to false,
                "a/.env" to true,
                "a/.git/config" to true,
                "a/b/.cache/c" to true,
                "a/node_modules/x.js" to true,
                "a/b/node_modules" to true,
                "a/bower_components/x" to true,
                "a/jspm_packages/x" to true,
                "a/__pycache__/x.pyc" to true,
                "a/lib/site-packages/x" to true,
                "a/venv/bin/x" to true,
                "a/Pods/x" to true,
                "a/Thumbs.db" to true,
                "a/desktop.ini" to true,
                "a/my_node_modules/x" to false,
                "a/pods/x" to false,
                "a/b.c" to false,
            )
        assertEquals(cases, cases.mapValues { isLeftOutOfLibrary(it.key) })
    }
}
