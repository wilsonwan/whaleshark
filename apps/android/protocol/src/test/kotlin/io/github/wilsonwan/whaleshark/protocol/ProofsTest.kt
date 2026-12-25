package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Test

class ProofsTest {
    private val proof = itemExamples.first { it.str("kind") == "proof" }

    @Test
    fun aStateThatIsNotKnownCountsAsGone() {
        val item = proof.with("state", "moved").item().content as ItemContent.Proof
        assertEquals(ProofState.GONE, item.state)
    }

    @Test
    fun whatNoProofMayHoldIsNotShown() {
        assertEquals(ItemContent.Unknown, proof.with("title", "Two\nlines").item().content)
        val hologram = JsonObject(mapOf("kind" to JsonPrimitive("hologram")))
        assertEquals(ItemContent.Unknown, JsonObject(proof + ("shows" to hologram)).item().content)
    }
}
