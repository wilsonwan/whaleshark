package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SharedProjectsTest {
    private val day = 24 * 60 * 60 * 1000L
    private val now = 1000 * day

    private fun setting(daysAgo: Int, removed: Boolean = false) =
        KeptSetting(
            if (removed) JsonNull else JsonPrimitive("Atlas"),
            SettingStamp(now - daysAgo * day, 1, "phone"),
        )

    @Test
    fun oneRepositoryHasOneKeyHoweverItIsReached() {
        for (address in
            listOf(
                "https://github.com/Acme/atlas.git",
                "https://token@github.com/acme/atlas/",
                "git@github.com:acme/atlas.git",
                "ssh://git@ssh.github.com:443/acme/Atlas.git",
            )) assertEquals(address, "github.com/acme/atlas", addressKey(address))
        assertEquals(
            "git.acme.test/Team/app",
            addressKey("ssh://me@GIT.acme.test:2222/Team/app.git"),
        )
        assertEquals("git.acme.test/team/app", addressKey("https://git.acme.test/team/app?token=x"))
    }

    @Test
    fun whatAServerWouldNotTakeHasNoKeyAndNoWay() {
        for (address in
            listOf(
                "",
                "/srv/atlas",
                "../atlas",
                "C:\\atlas",
                "c:/atlas",
                "file:///srv/atlas",
                "ext::sh -c id",
                "git://git.acme.test/atlas",
                "https://git.acme.test/",
                "https://git.acme.test/a b",
                "git@git.acme.test:atlas\n",
            )) {
            assertNull(address, addressKey(address))
            assertNull(address, bringWay("folder", address))
        }
    }

    @Test
    fun aProjectComesByItsAddressOrElseByItsFolder() {
        val address = "https://github.com/acme/atlas.git"
        assertEquals(BringWay.Address(address), bringWay("github.com/acme/atlas", address))
        assertEquals(BringWay.Folder("notes"), bringWay("folder:notes", null))
        for (key in
            listOf(
                null,
                "github.com/acme/atlas",
                "folder:..",
                "folder:a/b",
                "folder:-x",
            )) assertNull(key, bringWay(key, null))
    }

    @Test
    fun onlySettingsOfProjectsNoComputerHasForAMonthAreUnused() {
        val name = "server.projectNames/github.com/acme/atlas"
        assertTrue(
            isUnusedProjectSetting(
                "server.projectTitleText/github.com/acme/atlas",
                setting(31),
                emptySet(),
                now,
            )
        )
        assertTrue(isUnusedProjectSetting(name, setting(31), emptySet(), now))
        assertFalse(isUnusedProjectSetting(name, setting(29), emptySet(), now))
        assertFalse(isUnusedProjectSetting(name, setting(31), setOf("github.com/acme/atlas"), now))
        assertFalse(isUnusedProjectSetting(name, setting(31, removed = true), emptySet(), now))
        for (other in listOf("server.projectNames", "server.words/atlas", "theme")) assertFalse(
            isUnusedProjectSetting(other, setting(31), emptySet(), now)
        )
    }

    @Test
    fun aRemovalIsOldAfterHalfAYear() {
        val name = "server.projectsApart/folder:notes"
        assertTrue(isOldProjectRemoval(name, setting(181, removed = true), now))
        assertFalse(isOldProjectRemoval(name, setting(179, removed = true), now))
        assertFalse(isOldProjectRemoval(name, setting(181), now))
        assertFalse(isOldProjectRemoval("server.words/a", setting(181, removed = true), now))
    }
}
