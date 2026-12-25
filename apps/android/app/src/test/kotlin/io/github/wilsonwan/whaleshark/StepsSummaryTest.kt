package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import org.junit.Assert.*
import org.junit.Test

class StepsSummaryTest {
    private val none = ToolOutput(null, false)

    private fun run(tool: Tool, status: ToolStatus = ToolStatus.DONE, duration: Long? = null) =
        ItemContent.ToolRun(tool, status, duration)

    private fun command(text: String = "pnpm test", exit: Long = 0) =
        run(Tool.Command(text, none, exit), duration = 9000)

    private fun edit(
        path: String,
        added: Int,
        removed: Int = 0,
        change: ChangeKind = ChangeKind.MODIFIED,
        omitted: Long = 0,
    ) =
        run(
            Tool.Edit(
                listOf(
                    FileChange(
                        change,
                        path,
                        null,
                        false,
                        listOf(
                            Hunk(
                                1,
                                1,
                                List(removed) { DiffLine(LineKind.REMOVED, "old") } +
                                    List(added) { DiffLine(LineKind.ADDED, "new") },
                            )
                        ),
                        omitted,
                    )
                ),
                0,
            )
        )

    private fun summary(vararg parts: ItemContent) =
        stepsSummary(
            parts.mapIndexed { index, part ->
                TimelineItem("i$index", index.toLong(), index.toLong(), 0, part, 0)
            }
        )

    private fun face(run: ItemContent.ToolRun, waits: Boolean = false) =
        run.face(run.line(waits, "/work"), "/work")

    @Test
    fun theTitleCountsAndTheLineUnderItSaysWhatFailedAndChanged() {
        val client = edit("src/client.ts", 3, 2)
        assertEquals(
            StepsSummary("3 commands, 1 file", 1, LineCounts(3, 2)),
            summary(command(), client, command(exit = 1), command()),
        )
        assertEquals(StepsSummary("1 command", 0, null), summary(command()))
        assertEquals("Thinking", summary(ItemContent.Thinking("", false)).title)
    }

    @Test
    fun aFileReadAndEditedIsOneFile() {
        val read = run(Tool.Read("src/client.ts", null))
        assertEquals("1 file", summary(read, edit("src/client.ts", 1)).title)
    }

    @Test
    fun manyKindsOfStepsStillMakeAShortTitle() {
        val search = run(Tool.Search("a", null, null, none))
        val page = run(Tool.Fetch("https://example.com", none))
        val read = run(Tool.Read("a", null))
        assertEquals(
            "1 command, 2 searches, 1 page",
            summary(command(), search, search, page).title,
        )
        assertEquals(
            "1 command, 2 searches, 2 more",
            summary(command(), search, search, page, read).title,
        )
    }

    @Test
    fun whatFailedAndSmallEditsStartOpen() {
        assertTrue(command(exit = 1).startsOpen)
        assertTrue(run(Tool.Read("a", null), ToolStatus.FAILED).startsOpen)
        assertTrue(edit("a", 4, 4).startsOpen)
        assertFalse(edit("a", 5, 4).startsOpen)
        assertFalse(edit("a", 0).startsOpen)
        assertFalse(edit("a", 1, omitted = 3).startsOpen)
        assertFalse(command().startsOpen)
    }

    @Test
    fun aRowNamesTheFileBeforeItsFolderAndLeavesOutWhatItsIconSays() {
        assertEquals(StepFace("pnpm test"), face(command()))
        assertEquals(StepFace("pnpm test"), face(command(exit = 1)))
        val long = command().copy(duration = 3_725_000)
        assertEquals(StepFace("pnpm test", end = "1h 02m"), face(long))
        assertEquals(
            StepFace("client.ts", "src/pay", lines = LineCounts(3, 2)),
            face(edit("/work/src/pay/client.ts", 3, 2)),
        )
        assertEquals(
            StepFace("refund.ts", "src/pay", "64 lines"),
            face(run(Tool.Read("/work/src/pay/refund.ts", Lines(1, 64)))),
        )
        assertEquals(StepFace("notes.txt"), face(run(Tool.Read("/work/notes.txt", null))))
        assertEquals(StepFace("hosts", "/etc"), face(run(Tool.Read("/etc/hosts", null))))
    }

    @Test
    fun aRowKeepsTheWordsThatItsIconDoesNotSay() {
        assertEquals(
            "Created src/new.ts",
            face(edit("src/new.ts", 1, change = ChangeKind.ADDED)).title,
        )
        val test = command().tool
        assertEquals("Running pnpm test", face(run(test, ToolStatus.RUNNING)).title)
        assertEquals("Wants to run pnpm test", face(run(test, ToolStatus.RUNNING), true).title)
        assertEquals("Declined pnpm test", face(run(test, ToolStatus.DECLINED)).title)
        assertEquals(
            StepFace("Read src/a.ts", end = "Failed"),
            face(run(Tool.Read("src/a.ts", null), ToolStatus.FAILED)),
        )
    }

    @Test
    fun aLongOutputOfWhatFailedShowsItsEnd() {
        val output = OutputLines((1..20).joinToString("\n"), 0)
        assertEquals((9..20).joinToString("\n"), output.end())
        assertNull(OutputLines((1..12).joinToString("\n"), 0).end())
    }
}
