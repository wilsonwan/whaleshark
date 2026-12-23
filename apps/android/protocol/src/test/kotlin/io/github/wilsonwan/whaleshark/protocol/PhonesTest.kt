package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class PhonesTest {
    @Test
    fun anArrivalNamesTheKeyOfTheCode() {
        val example = ExportedExamples.root.obj("methods").obj("phones.arrived").objects("params")
        val call = Phones.arrived(ByteArray(32) { 1 })
        assertEquals("phones.arrived", call.method.name)
        assertEquals(example.single(), call.params)
        assertThrows(IllegalArgumentException::class.java) { Phones.arrived(ByteArray(31)) }
    }

    @Test
    fun aLongNameIsCutToTheProtocolsLimit() {
        val sent = Phones.introduce("x".repeat(2000)).params.getValue("name")
        assertEquals(JsonPrimitive("x".repeat(1024)), sent)
    }
}
