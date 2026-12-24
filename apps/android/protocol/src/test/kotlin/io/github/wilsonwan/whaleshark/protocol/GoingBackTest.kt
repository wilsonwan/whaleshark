package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class GoingBackTest {
    private val examples = ExportedExamples.table("methods")

    @Test
    fun theMessagesSayWhatCanBeDoneFromThem() {
        val raw = examples.obj("sessions.points").objects("result").first()
        assertEquals(
            listOf(
                MessagePoint("item-3", edit = true, GoesBack.FILES, copy = true),
                MessagePoint("item-9", edit = true, GoesBack.CONVERSATION, copy = false),
                MessagePoint("item-12", edit = true, goBack = null, copy = false),
            ),
            GoingBack.points("s").method.result(raw),
        )
    }

    @Test
    fun aNewerWayOfGoingBackPromisesNoFiles() {
        val raw = examples.obj("sessions.points").objects("result").first()
        val point = raw.objects("points").first().with("goBack", "files-and-more")
        val read = GoingBack.points("s").method.result(raw.with("points", JsonArray(listOf(point))))
        assertEquals(GoesBack.CONVERSATION, read.single().goBack)
    }

    @Test
    fun aCopyGivesTheNewSession() {
        val raw = examples.obj("sessions.copy").objects("result").first()
        assertEquals(raw.str("session"), GoingBack.copy("s", "item-3").method.result(raw))
    }

    @Test
    fun aSessionSaysThatItWentBack() {
        val method = GoingBack.undo("s").method
        assertEquals(GoneBack(null), method.result(buildJsonObject { put("later", true) }))
        assertThrows(IllegalArgumentException::class.java) { GoingBack.goBack("s", "") }
    }
}
