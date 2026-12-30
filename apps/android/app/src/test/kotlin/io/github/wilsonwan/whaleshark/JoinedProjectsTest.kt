package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.BringWay
import io.github.wilsonwan.whaleshark.protocol.EntityData
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class JoinedProjectsTest {
    private val address = "https://github.com/acme/atlas.git"

    private fun project(
        name: String,
        key: String? = null,
        address: String? = null,
        apart: Boolean = false,
    ) =
        EntityData.Project(
            name,
            "/$name",
            null,
            sharedKey = key,
            address = address,
            apart = apart,
        )

    private fun List<JoinedProject>.shown() = map { joined ->
        joined.name to joined.places.map { "${it.machine}/${it.project.id}" }
    }

    @Test
    fun visibleMovesKeepThePlacesOfArchivedAndDisconnectedFoldersAcrossRenames() {
        val original =
            snapshot(
                "a" to project("Notes"),
                "b" to project("Notes"),
                "old" to project("Old").copy(archived = true),
            )
        val initial = joinProjects(listOf("here" to original))
        val saved = listOf("project:b", "project:old", "project:away", "project:a")
        val order = FolderOrder(initial, saved, manual = true)
        val visible = order.folders.filterNot { it.archived }
        assertEquals(listOf("here/b", "here/a"), visible.map { it.id })
        val moved = order.move(visible, 0, 1)
        assertEquals(listOf("project:a", "project:old", "project:away", "project:b"), moved)
        val restored =
            snapshot(
                "old" to project("Old"),
                "b" to project("Apple"),
                "a" to project("Zebra"),
                "c" to project("Notes"),
                "d" to project("Atlas"),
            )
        val next =
            joinProjects(
                listOf(
                    "here" to restored,
                    "there" to snapshot("away" to project("Library"), "e" to project("notes")),
                )
            )
        assertEquals(
            listOf("here/a", "here/old", "there/away", "here/b", "here/d", "here/c", "there/e"),
            FolderOrder(next, moved, manual = true).folders.map { it.id },
        )
    }

    @Test
    fun aSharedIdentityStillMatchesOnTheOnlyComputerLeft() {
        val folder =
            joinProjects(listOf("office" to snapshot("b" to project("Atlas", "folder:atlas"))))
        val saved = listOf("project:a\nshared:folder:atlas", "project:away")
        val both =
            joinProjects(
                listOf(
                    "here" to snapshot("a" to project("Atlas", "folder:atlas")),
                    "office" to snapshot("b" to project("Atlas", "folder:atlas")),
                )
            )
        val newlyJoined = FolderOrder(both, listOf("project:a", "project:away"), manual = true)
        assertEquals(saved, newlyJoined.corrected)
        assertEquals(saved, newlyJoined.sequence)
        val order = FolderOrder(folder, newlyJoined.sequence, manual = true)
        assertEquals(saved, order.sequence)
        assertNull(order.corrected)
    }

    @Test
    fun newFoldersComeLastInOneOrderOnEveryDevice() {
        val here = "here" to snapshot("a" to project("Work", "folder:work"), "c" to project("Cafe"))
        val there =
            "there" to
                snapshot(
                    "b" to project("Atlas", "folder:work"),
                    "m" to project("Maps"),
                    "k" to project("Book"),
                )
        for (machines in listOf(listOf(here, there), listOf(there, here))) {
            val order = FolderOrder(joinProjects(machines), listOf("project:c"), manual = true)
            assertEquals(
                listOf("here/c", "shared:folder:work", "there/k", "there/m"),
                order.folders.map { it.id },
            )
            assertNull(order.corrected)
        }
    }

    @Test
    fun theOriginalFolderKeepsItsPinWhenTheServerWithdrawsItsKey() {
        val before = snapshot("z" to project("Notes", "folder:notes"))
        val pin = joinProjects(listOf("office" to before)).single().pinKey
        val after = snapshot("a" to project("Notes"), "z" to project("Notes"))
        val ordered =
            joinProjects(listOf("office" to after)).pinsFirst(listOf(pin), setOf("office"))
        assertEquals(listOf("office/z", "office/a"), ordered.map { it.id })
    }

    @Test
    fun pinsLeadOnEitherComputerAndAnOlderServerKeepsNameOrder() {
        val pins = listOf("shared:folder:notes", "project:z")
        val office = snapshot("a" to project("Atlas"), "n" to project("Notes", "folder:notes"))
        val laptop = snapshot("b" to project("Notes", "folder:notes"), "z" to project("Zebra"))
        val both = joinProjects(listOf("office" to office, "laptop" to laptop))
        assertEquals(
            listOf("Notes", "Zebra", "Atlas"),
            both.pinsFirst(pins, setOf("laptop")).map { it.name },
        )
        assertEquals(
            listOf("Notes", "Atlas", "Zebra"),
            both.pinsFirst(pins, setOf("office")).map { it.name },
        )
        assertEquals(both, both.pinsFirst(pins, emptySet()))
    }

    @Test
    fun theSameProjectIsOneWithItsComputersInTheirOrder() {
        val key = "github.com/acme/atlas"
        val joined =
            joinProjects(
                listOf(
                    "office" to
                        snapshot(
                            "a" to project("Atlas", key, address),
                            "n" to project("notes", "folder:notes"),
                        ),
                    "laptop" to
                        snapshot(
                            "b" to project("Atlas", key, "git@github.com:acme/atlas.git"),
                            "c" to project("Atlas", "github.com/other/atlas"),
                            "m" to project("notes", "folder:notes"),
                        ),
                )
            )
        assertEquals(
            listOf(
                "Atlas" to listOf("office/a", "laptop/b"),
                "Atlas" to listOf("laptop/c"),
                "notes" to listOf("office/n", "laptop/m"),
            ),
            joined.shown(),
        )
        assertEquals(BringWay.Address(address), joined.first().way)
        assertEquals(BringWay.Folder("notes"), joined.last().way)
    }

    @Test
    fun oneNameIsNotEnoughWithoutAKeyAndWhereThePersonSaidSo() {
        val joined =
            joinProjects(
                listOf(
                    "office" to
                        snapshot(
                            "a" to project("Atlas"),
                            "n" to project("notes", "folder:notes", apart = true),
                        ),
                    "laptop" to
                        snapshot(
                            "b" to project("Atlas"),
                            "m" to project("notes", "folder:notes", apart = true),
                        ),
                )
            )
        assertEquals(4, joined.size)
        for (one in joined) assertNull(one.way)
    }

    @Test
    fun twoFoldersOfOneProjectOnOneComputerStayTwo() {
        val key = "github.com/acme/atlas"
        val joined =
            joinProjects(
                listOf(
                    "office" to
                        snapshot(
                            "a" to project("Atlas", key),
                            "b" to project("Atlas again", key),
                        ),
                    "laptop" to snapshot("c" to project("Atlas", key)),
                )
            )
        assertEquals(
            listOf(
                "Atlas" to listOf("office/a", "laptop/c"),
                "Atlas again" to listOf("office/b"),
            ),
            joined.shown(),
        )
    }
}
