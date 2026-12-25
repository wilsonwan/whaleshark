package io.github.wilsonwan.whaleshark.protocol

private const val MAX_TITLE_LENGTH = 80
private const val MAX_ADVICE_LENGTH = 300
private val invalidLine = Regex("""[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]""")

enum class ProofState {
    READY,
    /** Its files were removed to make room. */
    GONE,
}

enum class ProofPicture(val wire: String) {
    PICTURE("picture"),
    BEFORE("before"),
    AFTER("after"),
}

sealed interface ProofShows {
    data object Picture : ProofShows

    /** A picture before the change and one after it. */
    data object Comparison : ProofShows

    /** The [page] of an item of the same session. */
    data class Prototype(val page: String) : ProofShows
}

private fun Fields.line(key: String, max: Int): String {
    val text = text(key, max)
    if (invalidLine.containsMatchIn(text)) invalid(at(key), "expected a single line of text")
    return text
}

private fun readShows(f: Fields): ProofShows =
    when (f.string("kind")) {
        "picture" -> ProofShows.Picture
        "comparison" -> ProofShows.Comparison
        "prototype" -> ProofShows.Prototype(f.pageId("page"))
        else -> invalid(f.at("kind"), "unknown kind of proof")
    }

private fun Fields.pageId(key: String): String {
    val id = string(key)
    if (!pageId.matches(id)) invalid(at(key), "invalid id")
    return id
}

internal fun readProofItem(f: Fields): ItemContent.Proof {
    val state = f.string("state")
    return ItemContent.Proof(
        f.pageId("proof"),
        f.line("title", MAX_TITLE_LENGTH),
        f.line("advice", MAX_ADVICE_LENGTH),
        readShows(f.fields("shows")),
        ProofState.entries.find { it.name.lowercase() == state } ?: ProofState.GONE,
    )
}
