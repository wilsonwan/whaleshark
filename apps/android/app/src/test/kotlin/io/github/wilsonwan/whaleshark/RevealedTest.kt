package io.github.wilsonwan.whaleshark

import org.junit.Assert.*
import org.junit.Test

class RevealedTest {
    @Test
    fun matchesTheProtocolAndLeavesOrdinaryTextAlone() {
        val rule = System.getProperty("whaleshark.hiddenCharacterRule")!!
        val characters =
            Regex("""U\+([0-9A-F]{4})(?: to U\+([0-9A-F]{4}))?""")
                .findAll(rule)
                .flatMap {
                    val first = it.groupValues[1].toInt(16)
                    val last = it.groupValues[2].toIntOrNull(16) ?: first
                    (first..last).map(Int::toChar)
                }
                .toList()
        assertEquals(characters, hiddenCharacters)
        val plain = "/folder/עברית/😀/\u2065"
        assertEquals(plain, revealHidden(plain).text)
        for (character in characters) {
            val name = "hidden character U+%04X".format(character.code)
            assertEquals("a${name}b", revealHidden("a${character}b").text)
        }
    }
}
