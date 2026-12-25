package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** Feature of servers whose agents show what they built. */
const val PROOFS = "proofs"

/** The most bytes that [readProofVideo] takes at once. */
const val MAX_PROOF_PART_BYTES = 1024 * 1024
/** In bytes. */
const val MAX_PROOF_VIDEO_BYTES = 64L * 1024 * 1024

private const val MAX_TITLE_LENGTH = 80
private const val MAX_ADVICE_LENGTH = 300
private const val MAX_VIDEO_MS = 3 * 60_000L
private const val MAX_VIDEO_SIDE = 10_000L
private const val MAX_SENTENCES = 60
private const val MAX_SENTENCE_LENGTH = 300
private val invalidLine = Regex("""[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]""")

enum class ProofState {
    READY,
    /** Its files were removed to make room. */
    GONE,
}

/** A picture of a proof. [PICTURE] is that of a picture, and one of the end of a video. */
enum class ProofPicture(val wire: String) {
    PICTURE("picture"),
    BEFORE("before"),
    AFTER("after"),
}

/** What the agent says from [at] on, in milliseconds from the start of a video. */
data class ProofSentence(val at: Long, val text: String)

sealed interface ProofShows {
    data object Picture : ProofShows

    /** A picture before the change and one after it. */
    data object Comparison : ProofShows

    /** The [page] of an item of the same session. */
    data class Prototype(val page: String) : ProofShows

    /**
     * An MP4 file of [size] bytes, with H.264 and no sound. The picture may turn during it, so
     * [width] and [height] are those of the first one. The last one stands until [duration], in
     * milliseconds, also where the file ends earlier.
     */
    data class Video(
        val width: Int,
        val height: Int,
        val size: Long,
        val duration: Long,
        val sentences: List<ProofSentence>,
    ) : ProofShows
}

private fun Fields.line(key: String, max: Int): String {
    val text = text(key, max)
    if (invalidLine.containsMatchIn(text)) invalid(at(key), "expected a single line of text")
    return text
}

private fun Fields.upTo(key: String, max: Long): Long {
    val count = count(key)
    if (count > max) invalid(at(key), "expected at most $max")
    return count
}

private fun Fields.side(key: String): Int {
    val side = upTo(key, MAX_VIDEO_SIDE)
    if (side == 0L) invalid(at(key), "expected at least 1")
    return side.toInt()
}

private fun readShows(f: Fields): ProofShows =
    when (f.string("kind")) {
        "picture" -> ProofShows.Picture
        "comparison" -> ProofShows.Comparison
        "prototype" -> ProofShows.Prototype(f.pageId("page"))
        "video" -> {
            val sentences =
                f.list("sentences", max = MAX_SENTENCES) { sentence ->
                    ProofSentence(
                        sentence.upTo("at", MAX_VIDEO_MS),
                        sentence.line("text", MAX_SENTENCE_LENGTH),
                    )
                }
            if (sentences.zipWithNext().any { (one, next) -> one.at > next.at })
                invalid(f.at("sentences"), "expected the sentences in the order of their times")
            ProofShows.Video(
                f.side("width"),
                f.side("height"),
                f.upTo("size", MAX_PROOF_VIDEO_BYTES),
                f.upTo("duration", MAX_VIDEO_MS),
                sentences,
            )
        }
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

object ProofMethods {
    val video = SessionMethod("proofs.video") { Unit }
}

/**
 * Asks for a part of the video of the proof [item]. The bytes come in one data frame of [transfer],
 * before the reply.
 */
fun readProofVideo(
    session: String,
    item: String,
    offset: Long,
    length: Int,
    transfer: Long,
): SessionCall<Unit> {
    require(offset in 0..MAX_PROOF_VIDEO_BYTES && length in 1..MAX_PROOF_PART_BYTES)
    return SessionCall(
        ProofMethods.video,
        buildJsonObject {
            put("session", entityId(session))
            put("item", item)
            put("offset", offset)
            put("length", length)
            transfer(transfer)
        },
    )
}
