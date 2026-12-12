package io.github.wilsonwan.whaleshark.connection

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ServerTextTest {
    private fun bytes(text: String) = text.toByteArray(Charsets.UTF_8).size

    @Test
    fun controlCharactersOtherThanTheLineFeedBecomeQuestionMarks() {
        assertEquals(
            "a?b?c?d?e?f\ng",
            serverText("a\u0000b\u001bc\rd\te\u007ff\ng"),
        )
        assertEquals("?[31mred?[0m", serverText("\u001b[31mred\u001b[0m"))
        assertEquals("a?b", serverText("a\u0085b"))
    }

    @Test
    fun aLoneSurrogateBecomesAQuestionMark() {
        assertEquals("a?b", serverText("a\ud800b"))
        assertEquals("a😀b", serverText("a😀b"))
    }

    @Test
    fun oneKibibyteIsKeptAndMoreIsCut() {
        assertEquals(1024, bytes(serverText("a".repeat(1024))))
        assertEquals(1024, bytes(serverText("a".repeat(1025))))
        assertEquals(1024, bytes(serverText("a".repeat(5000))))
    }

    @Test
    fun theCutNeverSplitsACharacter() {
        assertEquals("é".repeat(512), serverText("é".repeat(513)))
        assertEquals("€".repeat(341), serverText("€".repeat(342)))
        assertEquals("😀".repeat(256), serverText("😀".repeat(257)))
        assertEquals("a" + "😀".repeat(255), serverText("a" + "😀".repeat(256)))
    }

    @Test
    fun theCutCountsTheQuestionMarksThatReplaceControlCharacters() {
        assertEquals(1024, bytes(serverText("\u0000".repeat(2000))))
    }

    @Test
    fun aMessageOf300CharactersIsKeptAndLongerIsCut() {
        assertEquals("a".repeat(300), cutMessage("a".repeat(300)))
        assertEquals("a".repeat(300), cutMessage("a".repeat(301)))
        assertEquals("a".repeat(300), cutMessage("a".repeat(5000)))
    }

    @Test
    fun aMessageIsNotCutInsideASurrogatePair() {
        assertEquals("a".repeat(299), cutMessage("a".repeat(299) + "😀"))
        assertEquals("a".repeat(298) + "😀", cutMessage("a".repeat(298) + "😀😀"))
    }

    @Test
    fun aTailscaleLinkIsFoundInAQuestionOrBanner() {
        val link = "https://login.tailscale.com/a/0123456789abcdef"
        assertEquals(link, findTailscaleLink("To authenticate, visit:\n\n\t$link\n"))
        assertEquals(link, findTailscaleLink("visit $link now"))
        assertEquals(link, findTailscaleLink("$link\u001b[0m"))
    }

    @Test
    fun theSchemeAndHostAreMatchedWithoutRegardToCase() {
        assertEquals(
            "HTTPS://Login.Tailscale.COM/a/XyZ",
            findTailscaleLink("visit HTTPS://Login.Tailscale.COM/a/XyZ please"),
        )
    }

    @Test
    fun aCharacterThatChangesLengthWhenLowerCasedDoesNotShiftTheLink() {
        assertEquals(
            "https://login.tailscale.com/a",
            findTailscaleLink("\u0130 visit https://login.tailscale.com/a"),
        )
    }

    @Test
    fun anotherAddressIsNotALink() {
        assertNull(findTailscaleLink("visit https://example.com/a/0123"))
        assertNull(findTailscaleLink("visit http://login.tailscale.com/a/0123"))
        assertNull(findTailscaleLink("visit https://login.tailscale.com.evil.example/a/0123"))
        assertNull(findTailscaleLink("visit https://evil.example/login.tailscale.com/a"))
        assertNull(findTailscaleLink("visit https://login.tailscale.com@evil.example/a"))
        assertNull(findTailscaleLink("visit https://login.tailscale.community/a"))
        assertNull(findTailscaleLink("visit https://logın.tailscale.com/a"))
        assertNull(findTailscaleLink("visit https://login.tailscale.com"))
        assertNull(findTailscaleLink("no address"))
    }

    @Test
    fun theLinkIsTheFirstTailscaleAddress() {
        assertEquals(
            "https://login.tailscale.com/a",
            findTailscaleLink(
                "https://example.com/x https://login.tailscale.com/a https://login.tailscale.com/b"
            ),
        )
    }

    @Test
    fun aLinkOf512BytesIsKeptAndOf513IsNot() {
        val start = "https://login.tailscale.com/"
        val kept = start + "a".repeat(512 - start.length)
        assertEquals(kept, findTailscaleLink("go $kept now"))
        assertNull(findTailscaleLink("go ${kept}a now"))
    }

    @Test
    fun theLinkIsCountedInBytes() {
        val start = "https://login.tailscale.com/"
        val kept = start + "é".repeat((512 - start.length) / 2)
        assertEquals(kept, findTailscaleLink(kept))
        assertNull(findTailscaleLink(kept + "éé"))
    }
}
