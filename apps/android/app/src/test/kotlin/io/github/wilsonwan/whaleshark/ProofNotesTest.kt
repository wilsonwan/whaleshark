package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ProofPicture
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProofNotesTest {
    private fun JsonObject.words(name: String) = get(name)?.jsonPrimitive?.content

    private fun JsonObject.list(name: String) = getValue(name).jsonArray.map { it.jsonObject }

    @Test
    fun aMessageIsWrittenAndReadAsTheDesktopAppDoes() {
        val file = checkNotNull(javaClass.getResource("/notes-cases.json")).readText()
        val cases = Json.parseToJsonElement(file).jsonArray.map { it.jsonObject }
        assertTrue(cases.isNotEmpty())
        for (case in cases) {
            val title = checkNotNull(case.words("title"))
            val notes =
                case.list("notes").map { note ->
                    ProofNote(
                        note.getValue("x").jsonPrimitive.double,
                        note.getValue("y").jsonPrimitive.double,
                        checkNotNull(note.words("text")),
                        note["at"]?.jsonPrimitive?.long,
                        ProofPicture.entries.find { it.wire == note.words("picture") },
                        note.words("element"),
                    )
                }
            val message = checkNotNull(case.words("message"))
            val pictures = case.getValue("hasPictures").jsonPrimitive.boolean
            assertEquals(title, message, notesMessage(title, notes, pictures))
            val sent =
                case.list("sent").map {
                    SentNote(it.words("place").orEmpty(), it.words("text").orEmpty())
                }
            assertEquals(title, SentNotes(title, sent), notesIn(message))
        }
    }

    @Test
    fun anyOtherMessageIsNoNotes() {
        assertNull(notesIn("Make the digits bigger."))
        assertNull(notesIn("Notes on “Pairing”"))
        assertNull(notesIn("Notes on “Pairing”\n\nIt is good.\n\n1. (at 0:11, 35% from the left)"))
        assertNull(notesIn(takenMessage("Pairing")))
    }

    @Test
    fun anElementIsNamedInPlainWords() {
        assertEquals("the button “Connect”", elementName("""["BUTTON","","","Connect"]"""))
        assertEquals("the tab “Home”", elementName("""["DIV","tab","","Home"]"""))
        assertEquals("the field", elementName("""["INPUT","","password",""]"""))
        assertEquals(
            "the text “Say hi to it”",
            elementName("""["","","","  Say “hi”\n\u202e to\u0007 it "]"""),
        )
        val long = checkNotNull(elementName("""["A","","","${"word ".repeat(40)}"]"""))
        assertTrue(long, long.startsWith("the link “word") && long.endsWith("…”"))
        assertTrue(long.length <= "the link “”".length + 60)
    }

    @Test
    fun aPageThatAnswersAnythingElseNamesNothing() {
        for (answer in
            listOf(
                "null",
                "",
                "7",
                "{}",
                """["BUTTON"]""",
                """["","","",""]""",
                """[[1],2,3,4""",
            )) assertNull(
            answer,
            elementName(answer),
        )
    }
}
