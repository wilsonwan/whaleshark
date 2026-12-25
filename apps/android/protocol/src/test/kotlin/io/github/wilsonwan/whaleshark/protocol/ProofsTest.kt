package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ProofsTest {
    private val proofs = itemExamples.filter { it.str("kind") == "proof" }
    private val video = proofs.single { it.obj("shows").str("kind") == "video" }

    private fun showing(vararg fields: Pair<String, Any>) =
        JsonObject(
                video +
                    ("shows" to
                        JsonObject(
                            video.obj("shows") +
                                fields.associate { (key, value) ->
                                    key to
                                        if (value is Number) JsonPrimitive(value)
                                        else value as JsonArray
                                }
                        ))
            )
            .item()
            .content

    @Test
    fun aStateThatIsNotKnownCountsAsGone() {
        val item = video.with("state", "moved").item().content as ItemContent.Proof
        assertEquals(ProofState.GONE, item.state)
    }

    @Test
    fun whatNoProofMayHoldIsNotShown() {
        assertTrue(showing() is ItemContent.Proof)
        val sentences = video.obj("shows").getValue("sentences") as JsonArray
        assertEquals(ItemContent.Unknown, showing("sentences" to JsonArray(sentences.reversed())))
        assertEquals(ItemContent.Unknown, showing("width" to 0))
        assertEquals(ItemContent.Unknown, showing("duration" to 180_001))
        assertEquals(ItemContent.Unknown, video.with("title", "Two\nlines").item().content)
        val hologram = JsonObject(mapOf("kind" to JsonPrimitive("hologram")))
        assertEquals(
            ItemContent.Unknown,
            JsonObject(video + ("shows" to hologram)).jsonObject.item().content,
        )
    }
}
