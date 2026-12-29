package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import org.junit.Assert.*
import org.junit.Test

class TogetherTest {
    private val once = ApprovalChoice("once", "Allow once", true, ChoiceReach.ONCE)
    private val session =
        ApprovalChoice("session", "Allow in this session", true, ChoiceReach.SESSION)
    private val no = ApprovalChoice("no", "Deny", false)

    private fun reads(path: String, vararg choices: ApprovalChoice = arrayOf(once, no)) =
        RequestDetails.Approval(
            "Use a tool",
            null,
            ApprovalSubject.ToolCall("Read", null),
            choices.toList(),
            reads = path,
        )

    private fun edits(vararg paths: String) =
        RequestDetails.Approval(
            "Edit files",
            null,
            Tool.Edit(
                paths.map { FileChange(ChangeKind.MODIFIED, it, null, false, emptyList(), 0) },
                0,
            ),
            listOf(once, no),
            edits = true,
        )

    private val command =
        RequestDetails.Approval(
            "Run a command",
            null,
            ApprovalSubject.Command("cat /a"),
            listOf(once, no),
        )

    private fun asked(
        seq: Long,
        details: RequestDetails,
        rev: Long = seq,
        outcome: RequestOutcome = RequestOutcome.OPEN,
        choice: ChosenApproval? = null,
        instead: String? = null,
    ) =
        TimelineItem(
            "i$seq",
            seq,
            rev,
            1,
            ItemContent.Request("r$seq", details, outcome, choice, null, null, instead = instead),
            1,
        )

    private fun answered(
        seq: Long,
        rev: Long,
        details: RequestDetails,
        allows: Boolean = true,
        instead: String? = null,
    ) =
        asked(
            seq,
            details,
            rev,
            RequestOutcome.ANSWERED,
            ChosenApproval(if (allows) "Allow once" else "Deny", allows),
            instead,
        )

    private fun List<TimelineItem>.with(oldest: String) = waitingTogether(oldest).map { it.id }

    @Test
    fun filesOfOneKindThatWaitTogetherAreAskedAsOne() {
        val items =
            listOf(
                asked(1, reads("/a")),
                asked(2, command),
                asked(3, edits("/b")),
                asked(4, reads("/c")),
                answered(5, 6, reads("/d")),
                asked(7, edits("/e")),
            )
        assertEquals(listOf("r1", "r4"), items.with("r1"))
        assertEquals(listOf("r3", "r7"), items.with("r3"))
        for (alone in listOf("r2", "r5", "gone")) assertEquals(
            emptyList<String>(),
            items.with(alone),
        )
        assertEquals(emptyList<String>(), items.take(3).with("r1"))
        assertEquals(
            emptyList<String>(),
            listOf(asked(1, command), asked(2, command)).with("r1"),
        )
    }

    @Test
    fun aYesThatAllowsMoreThanTheFilesKeepsItsOwnCard() {
        for (plain in listOf(reads("/a"), edits("/a"))) {
            val wider = plain.copy(more = "Runs outside the sandbox")
            for (pair in listOf(listOf(plain, wider), listOf(wider, plain))) assertEquals(
                emptyList<String>(),
                listOf(asked(1, pair[0]), asked(2, pair[1])).with("r1"),
            )
        }
    }

    @Test
    fun aRequestJoinsOnlyWhenOneYesAndOneNoFitAll() {
        val stop = ApprovalChoice("stop", "Stop", false)
        val lasting = reads("/b", session, no)
        for (other in listOf(reads("/b", once, no, stop), lasting)) assertEquals(
            emptyList<String>(),
            listOf(asked(1, reads("/a")), asked(2, other)).with("r1"),
        )
    }

    @Test
    fun aYesReachesOnlyAsFarAsEachRequestOffers() {
        val other = session.copy(id = "all")
        val both =
            sharedReaches(listOf(reads("/a", once, session, no), reads("/b", once, other, no)))
        assertEquals(
            listOf(listOf("once", "once"), listOf("session", "all")),
            both.map { it.choices },
        )
        val one = sharedReaches(listOf(reads("/a", once, session, no), reads("/b", once, no)))
        assertEquals(listOf(listOf("once", "once")), one.map { it.choices })
        assertEquals(listOf("Allow 2", "Allow 2 for now"), both.map { it.reach.counted(2) })
        assertEquals("Allow", both.first().reach.counted(0))
    }

    @Test
    fun twoSessionChoicesMustCoverTheSameRule() {
        fun read(path: String, words: String, reason: String? = null) =
            reads(path, once, session.copy(id = path, words = words), no).copy(reason = reason)
        val first = read("src/a", "Read(src/**)")
        val other = read("test/b", "Read(test/**)")
        assertEquals(listOf("once", "once"), sharedReaches(listOf(first, other)).single().choices)
        val same = sharedReaches(listOf(first, read("src/b", "Read(src/**)")))
        assertEquals(listOf("src/a", "src/b"), same.last().choices)
        assertEquals("For the rest of this session: Read(src/**)", same.last().reach.words)
        val card = "The rules shown on this card"
        val separate = listOf(read("a", card, "Read(one)"), read("b", card, "Read(two)"))
        assertEquals(ChoiceReach.ONCE, sharedReaches(separate).single().reach.how)
    }

    @Test
    fun theTitleCountsFilesAndSaysWhenAllAreOutside() {
        fun title(vararg all: RequestDetails.Approval) =
            all.mapIndexed { i, it -> asked(i + 1L, it) }.waitingTogether("r1").title()
        val outside = reads("/a").copy(outside = true)
        assertEquals(
            "Read 2 files outside the folder?",
            title(outside, outside.copy(reads = "/b")),
        )
        assertEquals("Read 2 files?", title(outside, reads("/b")))
        assertEquals("Read this file?", title(reads("/b"), reads("/b")))
        assertEquals("Edit 3 files?", title(edits("a", "b"), edits("c")))
    }

    @Test
    fun aPathIsANameOverItsFolder() {
        assertEquals(FileName("a.ts", "/home/ada"), fileName("/home/ada/a.ts"))
        assertEquals(FileName("hosts", "/"), fileName("/hosts"))
        assertEquals(FileName("a.ts", "C:\\code"), fileName("C:\\code\\a.ts"))
        assertEquals(FileName("a.ts", null), fileName("a.ts"))
        assertEquals(FileName("src/", null), fileName("src/"))
    }

    @Test
    fun oneLineStaysOfRequestsThatWaitedAtTheSameTime() {
        val items =
            listOf(
                answered(1, 5, reads("/a")),
                answered(2, 6, reads("/b"), allows = false, instead = "Use zod"),
                answered(3, 4, command),
                answered(7, 8, reads("/c")),
            )
        assertEquals(listOf(listOf(1L, 2L)), items.closedTogether().map { it.map { i -> i.seq } })
        val rows = conversationRows(items)
        assertEquals(
            listOf(RowPart.TOGETHER to 2L, RowPart.ITEM to 3L, RowPart.ITEM to 7L),
            rows.map { it.part to it.item.seq },
        )
        assertEquals(listOf("i1", "i2"), rows.first().steps.map { it.id })
    }

    @Test
    fun answeredCardsIdentifyTheSessionChoice() {
        fun allowed(path: String) =
            asked(
                    1,
                    reads(path, once, session, no),
                    3,
                    RequestOutcome.ANSWERED,
                    ChosenApproval(session.label, true),
                )
                .content as ItemContent.Request
        assertEquals("Allowed for this session", allowed("a").result())
        assertEquals(
            "You allowed reading 2 files for this session",
            listOf(allowed("a"), allowed("b")).endedTogether(),
        )
    }

    @Test
    fun theLineSaysHowTheyEnded() {
        fun words(vararg items: TimelineItem) =
            items.map { it.content as ItemContent.Request }.endedTogether()
        val yes = answered(1, 5, reads("/a"))
        assertEquals("You allowed reading 2 files", words(yes, answered(2, 6, reads("/b"))))
        assertEquals(
            "You allowed reading 1 file and denied 1",
            words(yes, answered(2, 6, reads("/b"), allows = false)),
        )
        assertEquals(
            "You denied editing 2 files: “Use zod”",
            words(
                answered(1, 5, edits("/a"), allows = false),
                answered(2, 6, edits("/b"), allows = false, instead = "Use zod"),
            ),
        )
        val ended = asked(1, reads("/a"), 3, RequestOutcome.CANCELLED)
        assertEquals(
            "The requests about reading 1 file ended without an answer",
            words(ended, ended),
        )
    }
}
