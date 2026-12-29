package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.EntityData
import io.github.wilsonwan.whaleshark.protocol.SessionMission
import io.github.wilsonwan.whaleshark.protocol.SessionState.DONE
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

internal fun mission(
    title: String = "New shop",
    icon: String = "",
    needsYou: Long = 0,
    done: Long = 1,
    total: Long = 3,
    reached: Boolean = false,
    archivedAt: Long? = null,
) =
    EntityData.Mission(
        title,
        icon,
        reached,
        "chat",
        done,
        total,
        needsYou,
        0,
        1,
        1,
        archivedAt,
    )

class MissionSessionsTest {
    private val project = "shop" to mission(needsYou = 2)
    private val sessions =
        arrayOf(
            "chat" to session(DONE).copy(mission = SessionMission("shop")),
            "worker" to session(DONE).copy(mission = SessionMission("shop", "part")),
            "helper" to session(DONE).copy(parent = "worker"),
            "mine" to session(DONE),
        )

    @Test
    fun theSessionsOfAProjectStandInNoOtherList() {
        val directory = snapshot(project, *sessions)
        assertEquals(listOf("mine"), directory.sessions().map { it.id })
        assertEquals(4, directory.sessions(all = true).size)
        assertEquals(1, directory.projectList(null).chosen.count)
        assertEquals(listOf("mine"), directory.widgetSessions("m", 0).map { it.target.id })
        assertEquals(listOf("mine"), recentSessions(listOf("m" to directory), 9).map { it.id })
        assertEquals(
            setOf("mine", "chat"),
            directory.forTheList().entities.values.map { it.id }.toSet() - "shop",
        )
    }

    @Test
    fun onlyTheCoordinatorUsesTheProjectChat() {
        val chat = session(DONE).copy(mission = SessionMission("shop"))
        assertTrue(chat.coordinates)
        assertFalse(chat.copy(parent = "chat").coordinates)
    }

    @Test
    fun theChatOfAProjectIsPinnedAsTheProject() {
        val directory = snapshot(project, *sessions)
        val chat = directory.sessionRow(checkNotNull(directory.session("chat")))!!
        assertEquals(listOf(RowAction.PIN, RowAction.UNREAD), chat.choices(Section.SESSIONS))
        assertEquals(listOf(RowAction.UNREAD), chat.choices(Section.ARCHIVED))
        val pinned = chat.copy(session = chat.session.copy(pinnedAt = 1))
        assertEquals(listOf(RowAction.UNPIN, RowAction.UNREAD), pinned.choices(Section.SESSIONS))
        fun words(row: SessionRow) =
            JustDone(row, "e", RowAction.PIN, false, null, emptyList(), null).text
        assertEquals("Project pinned", words(chat))
        val mine = directory.sessionRow(checkNotNull(directory.session("mine")))!!
        assertEquals("Session pinned", words(mine))
    }

    @Test
    fun aSubagentBelongsToTheProjectOfItsParent() {
        val directory = snapshot(project, *sessions)
        assertEquals(MissionOf("shop", "chat", null), directory.ownerOf("chat"))
        assertEquals(MissionOf("shop", "worker", "part"), directory.ownerOf("helper"))
        assertEquals(OF_PROJECT, directory.ownerOf("helper")?.label)
        assertNull(directory.ownerOf("mine"))
    }

    @Test
    fun theyAreThePersonsOwnWhenTheComputerListsNoSuchProject() =
        assertEquals(4, snapshot(*sessions).sessions().size)

    @Test
    fun anArchivedProjectWaitsForNobody() {
        val archived = "old" to mission(needsYou = 5, archivedAt = 1)
        assertEquals(2L, snapshot(project, archived).missionsWaiting())
        assertEquals(0L, snapshot(archived).missionsWaiting())
    }

    @Test
    fun theLineUnderTheTitleSaysHowFarTheProjectIsOrWhichOneItIs() {
        val directory = snapshot("shop" to mission(icon = "🌱"), *sessions)
        fun line(id: String) = directory.missionLine(checkNotNull(directory.missionOf(id)), id)
        assertEquals("1 of 3 threads done", line("chat"))
        assertEquals("🌱 New shop", line("worker"))
        assertEquals("🌱 New shop", line("helper"))
        val reached = snapshot("shop" to mission(reached = true), *sessions)
        assertEquals(
            "Goal reached",
            reached.missionLine(checkNotNull(reached.missionOf("chat")), "chat"),
        )
    }
}
