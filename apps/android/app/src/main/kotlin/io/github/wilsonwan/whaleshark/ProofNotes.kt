package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.ProofPicture

/** What the person wants to be different at one place of a proof. */
internal data class ProofNote(
    /** From 0 to 1 along each side of the picture. */
    val x: Double,
    val y: Double,
    val text: String,
    /** In a video, the moment in milliseconds. */
    val at: Long? = null,
    /** In a comparison, which of its pictures. */
    val picture: ProofPicture? = null,
    /** In a prototype, the element that was pressed, such as `the button “Connect”`. */
    val element: String? = null,
)

/** A note as a message tells it. The [place] is empty when only the picture tells it. */
internal data class SentNote(val place: String, val text: String)

internal data class SentNotes(val title: String, val notes: List<SentNote>)

private const val PICTURES_LINE = "Each has a picture with its mark on it, in the same order."
private val headLine = Regex("Notes on “(.+)”")
private val noteLine =
    Regex("""([0-9]+)\. \((?:(.+), )?[0-9]+% from the left and [0-9]+% from the top\)""")

internal fun momentText(ms: Long): String {
    val seconds = ms / 1000
    return "${seconds / 60}:${(seconds % 60).toString().padStart(2, '0')}"
}

private fun shareText(share: Double) = "${Math.round(share * 100)}%"

internal fun ProofNote.placeText() =
    when {
        at != null -> "at ${momentText(at)}"
        picture != null -> "in the picture ${picture.wire}"
        element != null -> "on $element"
        else -> ""
    }

/**
 * The one message that the agent gets for all notes, which [notesIn] reads again. The desktop app
 * writes the same, and `notes-cases.json` there holds both to it.
 */
internal fun notesMessage(title: String, notes: List<ProofNote>, hasPictures: Boolean): String {
    val written = notes.mapIndexed { index, note ->
        val within = "${shareText(note.x)} from the left and ${shareText(note.y)} from the top"
        val place = listOf(note.placeText(), within).filter { it.isNotEmpty() }
        "${index + 1}. (${place.joinToString(", ")})\n${note.text}"
    }
    val head = listOfNotNull("Notes on “$title”", PICTURES_LINE.takeIf { hasPictures })
    return (head + written).joinToString("\n\n")
}

/** The notes of a message that [notesMessage] made, or null for any other message. */
internal fun notesIn(message: String): SentNotes? {
    val lines = message.split("\n")
    val title = headLine.matchEntire(lines.first())?.groupValues?.get(1) ?: return null
    val places = mutableListOf<String>()
    val texts = mutableListOf<StringBuilder>()
    for (line in lines.drop(1)) {
        val found = noteLine.matchEntire(line)
        if (found != null && found.groupValues[1].toIntOrNull() == places.size + 1) {
            places += found.groupValues[2]
            texts += StringBuilder()
        } else if (texts.isNotEmpty()) texts.last().append(line).append('\n')
        else if (line.isNotEmpty() && line != PICTURES_LINE) return null
    }
    if (places.isEmpty()) return null
    return SentNotes(title, places.zip(texts) { place, text -> SentNote(place, "$text".trim()) })
}

internal fun takenMessage(title: String) = "I looked at “$title” and take it as it is."
