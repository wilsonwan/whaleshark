package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.LibraryEntry
import io.github.wilsonwan.whaleshark.protocol.LibraryRoom
import io.github.wilsonwan.whaleshark.protocol.LibraryThread
import org.junit.Assert.*
import org.junit.Test

private const val MIB = 1024L * 1024

class LibraryRulesTest {
    private val limits = LibraryRoom(files = 3, folders = 2, bytes = 100, fileBytes = 50)

    private fun file(
        path: String,
        createdAt: Long = 1,
        pinned: Boolean = false,
        thread: String? = null,
        origin: String = "agent",
        session: String? = null,
        type: String? = null,
        size: Long = 10,
    ) =
        LibraryEntry(
            path,
            LibraryEntry.FILE,
            path,
            size,
            "v",
            type,
            "",
            pinned,
            origin,
            thread?.let { LibraryThread(it, "Title of $it") },
            session,
            createdAt,
            null,
            null,
        )

    private fun folder(path: String, pinned: Boolean = false, createdAt: Long = 1) =
        file(path, createdAt, pinned, size = 0).copy(kind = LibraryEntry.FOLDER, version = null)

    private val shelf =
        LibraryShelf(
            listOf(
                file("old.txt", 1),
                file("new.txt", 9, pinned = true),
                folder("Zoo", createdAt = 99),
                folder("drinks", pinned = true),
                folder("drinks/Hot"),
                file("drinks/menu.pdf", 5, thread = "a"),
                file("drinks/Hot/Café au lait.txt", 7, thread = "a"),
                file("drinks/Hot/tea.txt", 6, pinned = true, thread = "b"),
            )
        )

    private fun List<LibraryRow>.paths() = map { it.entry.path }

    @Test
    fun aFolderListsItsFoldersByNameAndThenItsFilesNewestFirst() {
        val cases =
            mapOf(
                "" to listOf("drinks", "Zoo", "new.txt", "old.txt"),
                "drinks" to listOf("drinks/Hot", "drinks/menu.pdf"),
                "drinks/Hot" to listOf("drinks/Hot/Café au lait.txt", "drinks/Hot/tea.txt"),
                "Zoo" to emptyList(),
            )
        for ((folder, paths) in cases) assertEquals(folder, paths, shelf.inFolder(folder).paths())
        assertEquals(listOf("drinks", "new.txt", "drinks/Hot/tea.txt"), shelf.pinned.paths())
    }

    @Test
    fun aFolderCountsTheFilesInItsFoldersToo() {
        val counts = mapOf("drinks" to 3, "drinks/Hot" to 2, "Zoo" to 0)
        for ((folder, files) in counts) assertEquals(
            folder,
            files,
            shelf.row(shelf.byPath.getValue(folder)).files,
        )
    }

    @Test
    fun theSearchLooksAtTheWholePath() {
        val cases =
            mapOf(
                "CAFE" to listOf("drinks/Hot/Café au lait.txt"),
                "é" to
                    listOf(
                        "new.txt",
                        "drinks/Hot/Café au lait.txt",
                        "drinks/Hot/tea.txt",
                        "drinks/menu.pdf",
                    ),
                "hot/" to listOf("drinks/Hot/Café au lait.txt", "drinks/Hot/tea.txt"),
                " zoo " to listOf("Zoo"),
                "nothing" to emptyList(),
            )
        for ((words, paths) in cases) assertEquals(words, paths, shelf.found(words).paths())
        assertTrue(shelf.found("tea").single().placed)
        assertEquals(shelf.entries.size, shelf.found("").size)
    }

    @Test
    fun theNearestFolderThatIsLeftIsShown() {
        val cases =
            mapOf(
                "" to "",
                "drinks/Hot" to "drinks/Hot",
                "drinks/Cold/Ice" to "drinks",
                "gone/for/good" to "",
                "old.txt" to "",
            )
        for ((folder, nearest) in cases) assertEquals(folder, nearest, shelf.nearest(folder))
    }

    @Test
    fun aThreadHasTheFilesItAddedNewestFirst() {
        assertEquals(setOf("a", "b"), shelf.ofThreads.keys)
        assertEquals(
            listOf("drinks/Hot/Café au lait.txt", "drinks/menu.pdf"),
            shelf.ofThreads.getValue("a").paths(),
        )
    }

    @Test
    fun aRowSaysWhoAddedTheFile() {
        val cases =
            listOf(
                file("a", origin = "person") to "You",
                file("a", thread = "t") to "Title of t",
                file("a", session = "chat") to "Coordinator",
                file("a", session = "other") to "A thread",
                file("a") to "A thread",
                file("a", origin = "later", thread = "t") to "Title of t",
            )
        for ((entry, who) in cases) assertEquals(entry.toString(), who, whoAdded(entry, "chat"))
        assertEquals("A thread", whoAdded(file("a"), null))
    }

    @Test
    fun eachTypeHasItsKind() {
        val cases =
            listOf(
                Triple("a.txt", "text/plain", LibraryKind.TEXT),
                Triple("a.json", "application/json", LibraryKind.TEXT),
                Triple("a.csv", "text/csv", LibraryKind.TABLE),
                Triple("a.tsv", "text/plain", LibraryKind.TABLE),
                Triple("a.html", "text/html", LibraryKind.PAGE),
                Triple("a.svg", "image/svg+xml", LibraryKind.DRAWING),
                Triple("a", "image/webp", LibraryKind.PICTURE),
                Triple("a.bmp", null, LibraryKind.OTHER),
                Triple("a.mp3", null, LibraryKind.SOUND),
                Triple("a.mp4", null, LibraryKind.FILM),
                Triple("a.pdf", "application/pdf", LibraryKind.PDF),
                Triple("a.docx", null, LibraryKind.OTHER),
            )
        for ((path, type, kind) in cases) assertEquals(
            path,
            kind,
            file(path, type = type).kindShown,
        )
        assertEquals(LibraryKind.FOLDER, folder("a.txt").kindShown)
    }

    @Test
    fun whatDidNotChangeKeepsItsObject() {
        val before = listOf(file("a"), file("b"))
        assertSame(before, keepSame(before, listOf(file("a"), file("b"))))
        val next = keepSame(before, listOf(file("a"), file("b", pinned = true), file("c")))
        assertSame(before[0], next[0])
        assertTrue(next[1].pinned)
    }

    @Test
    fun anEntryThatACallGaveBackTakesItsPlace() {
        val now = listOf(folder("d"), file("d/a"), file("b"))
        fun paths(entry: LibraryEntry) = taken(now, entry).map { it.path }
        assertEquals(listOf("d", "d/a", "b", "c"), paths(file("c")))
        assertEquals(listOf("d", "d/a", "b"), paths(file("b").copy(id = "newer")))
        assertEquals(listOf("d", "d/a"), paths(file("b").copy(removedAt = 5)))
        assertEquals(listOf("b"), paths(folder("d").copy(removedAt = 5)))
    }

    private fun pick(path: String, size: Long? = 10) = LibraryPick(path, size, path)

    private fun place(path: String, size: Long = 10, folder: Boolean = false) =
        LibraryPlace(path, size, folder)

    @Test
    fun aFileThatCannotBeAddedIsNamedWithItsReason() {
        val now = listOf(place("Drinks", folder = true), place("menu.pdf"))
        val room = LibraryRoom(500, 200, 1024 * MIB, 20 * MIB)
        val cases =
            listOf(
                pick("film.mp4", 20 * MIB) to null,
                pick("film.mp4", 20 * MIB + 1) to
                    "“film.mp4” is 20 MB. A file can be at most 20 MB.",
                pick("film.mp4", 31 * MIB) to "“film.mp4” is 31 MB. A file can be at most 20 MB.",
                pick("a.txt", null) to "“a.txt” does not say its size, so it cannot be added.",
                pick("a\u0007.txt") to "“a\u0007.txt” has a name that cannot be used here.",
                pick("${"n".repeat(255)}") to null,
                pick("${"n".repeat(256)}") to
                    "“${"n".repeat(256)}” has a name that cannot be used here.",
                pick("a/".repeat(9) + "b") to null,
                pick("a/".repeat(10) + "b") to
                    "“b” is in too many folders, or their names are too long.",
                pick("Drinks") to "“Drinks” is a folder here, so a file cannot replace it.",
                pick("menu.pdf/a.txt") to
                    "“a.txt” cannot be added, because “menu.pdf” is a file here.",
            )
        for ((chosen, reason) in cases) {
            val choice = checkChoice(listOf(chosen, pick("other.txt")), now, room)
            assertEquals(reason, choice.refused.singleOrNull()?.reason)
            assertEquals("other.txt", choice.ready.last().path)
            assertEquals(if (reason == null) 2 else 1, choice.ready.size)
        }
    }

    @Test
    fun theSameNameInOtherLettersIsTakenToo() {
        val choice =
            checkChoice(
                listOf(pick("Cafe\u0301.txt"), pick("b.txt")),
                listOf(place("Caf\u00e9.txt")),
                limits,
            )
        assertEquals(setOf("Caf\u00e9.txt"), choice.taken)
        assertEquals(listOf("Caf\u00e9.txt", "b.txt"), choice.ready.map { it.path })
    }

    @Test
    fun equalNamesInOneChoiceGetNumbers() {
        val picks =
            listOf(
                "photo.jpg",
                "photo.jpg",
                "photo (2).jpg",
                "photo.jpg",
                "a/b",
                "a/b",
                ".env",
                ".env",
            )
        val choice = checkChoice(picks.map(::pick), listOf(place("photo (3).jpg")), limits)
        assertEquals(
            listOf(
                "photo.jpg",
                "photo (4).jpg",
                "photo (2).jpg",
                "photo (5).jpg",
                "a/b",
                "a/b (2)",
                ".env",
                ".env (2)",
            ),
            choice.ready.map { it.path },
        )
        assertTrue(choice.taken.isEmpty())
    }

    @Test
    fun aChoiceFitsUntilALimitIsPassed() {
        val now = listOf(place("a", 40), place("b", 40))
        val cases =
            listOf(
                listOf(pick("c", 20)) to null,
                listOf(pick("c", 21)) to
                    "Nothing was added. The files of a project can have at most 100 B together, " +
                        "and 20 B are left.",
                listOf(pick("a", 50), pick("c", 10)) to null,
                listOf(pick("c", 1), pick("d", 1)) to
                    "Nothing was added. A project can have at most 3 files, " +
                        "and there is room for 1 more.",
                listOf(pick("a", 1), pick("b", 1), pick("c", 1)) to null,
                listOf(pick("x/y/c", 1)) to null,
                listOf(pick("x/y/z/c", 1)) to
                    "Nothing was added. A project can have at most 2 folders, " +
                        "and there is room for 2 more.",
            )
        for ((picks, problem) in cases) assertEquals(problem, roomProblem(picks, now, limits))
    }

    @Test
    fun aNewFolderHasAFreeNameWithoutASlash() {
        val cases =
            listOf(
                Triple("", "", null),
                Triple("Cold", "drinks", null),
                Triple("a/b", "", "A name cannot have a /."),
                Triple("..", "", "This name cannot be used here."),
                Triple("Hot", "drinks", "There is a folder with this name."),
                Triple(" old.txt ", "", "There is a file with this name."),
            )
        for ((name, folder, problem) in cases) assertEquals(
            name,
            problem,
            folderNameProblem(name, folder, shelf),
        )
    }

    @Test
    fun aSharedFileKeepsItsNameAndEnding() {
        val cases =
            mapOf(
                "menu.pdf" to "menu.pdf",
                "a:b?.tar.gz" to "a_b_.tar.gz",
                "README" to "README",
                ".env" to "env",
            )
        for ((name, shared) in cases) assertEquals(shared, sharedFileName(name))
    }
}
