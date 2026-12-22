package io.github.wilsonwan.whaleshark.protocol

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
}
