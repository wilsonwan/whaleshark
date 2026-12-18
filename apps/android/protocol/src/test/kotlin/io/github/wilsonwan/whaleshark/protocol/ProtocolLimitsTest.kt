package io.github.wilsonwan.whaleshark.protocol

import java.lang.reflect.Modifier
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Test

class ProtocolLimitsTest {
    @Test
    fun everyLimitEqualsTheExportedOne() {
        val exported = ExportedExamples.table("limits").mapValues { it.value.jsonPrimitive.long }
        assertEquals(exported, kotlinLimits())
        assertEquals(ExportedExamples.root.str("forgeCommentFooter"), FORGE_FOOTER)
    }

    @Test
    fun constantNamesBecomeThePackageNames() {
        assertEquals("maxFrameLengthBeforeHello", packageName("MAX_FRAME_LENGTH_BEFORE_HELLO"))
    }

    private fun kotlinLimits(): Map<String, Long> =
        ProtocolLimits::class
            .java
            .declaredFields
            .filter {
                Modifier.isStatic(it.modifiers) &&
                    it.type in setOf(Int::class.javaPrimitiveType, Long::class.javaPrimitiveType)
            }
            .associate { packageName(it.name) to it.getLong(null) }

    private fun packageName(constant: String): String =
        constant.lowercase().split('_').let { words ->
            words.first() + words.drop(1).joinToString("") { it.replaceFirstChar(Char::uppercase) }
        }
}
