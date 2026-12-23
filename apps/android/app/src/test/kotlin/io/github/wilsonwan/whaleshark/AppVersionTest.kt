package io.github.wilsonwan.whaleshark

import org.junit.Assert.assertEquals
import org.junit.Test

class AppVersionTest {
    @Test
    fun onlyAnOwnBuildSaysSoAndNamesItsCommitWhenKnown() {
        assertEquals("0.0.1", shownVersion("0.0.1", null))
        assertEquals("0.0.1, own build", shownVersion("0.0.1-debug", ""))
        assertEquals("0.0.1, own build (1a2b3c4)", shownVersion("0.0.1-debug", "1a2b3c4"))
    }
}
