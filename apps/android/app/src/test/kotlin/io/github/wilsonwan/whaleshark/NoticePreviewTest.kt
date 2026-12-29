package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class NoticePreviewTest {
    private fun details(seq: Int): RequestDetails {
        val change =
            readTimelineChange(
                buildJsonObject {
                    put("session", "s")
                    put("epoch", "e")
                    put("previous", 0)
                    put("seq", 100)
                    putJsonArray("items") { add(example(seq)) }
                }
            )
        return (change.items.single().content as ItemContent.Request).details
    }

    private val whale = "🐳"
    private val deny = ApprovalChoice("no", "No", false)
    private val allow = ApprovalChoice("yes", "Once", true)
    private val both = listOf("yes", "no")
    private val onlyDeny = listOf("no")

    private fun preview(
        subject: ApprovalSubject,
        label: String = allow.label,
        other: String = deny.label,
    ) =
        RequestDetails.Approval(
                whale.repeat(200),
                null,
                subject,
                listOf(
                    deny.copy(label = other),
                    deny.copy(id = "later"),
                    allow.copy(label = label),
                    allow.copy(id = "always", label = "Always"),
                ),
            )
            .noticePreview()

    private fun NoticePreview.ids() = buttons.map { it.choice }

    @Test
    fun exportedExamplesUseTheirOwnSubjectsAndNeverOfferTrustOrOptions() {
        val shown = mutableListOf<String>()
        for (seq in listOf(32, 37, 39)) {
            val request = details(seq) as RequestDetails.Approval
            val preview = request.noticePreview()
            shown += preview.short
            assertEquals(request.choices.first { !it.allows }.id, preview.buttons.last().choice)
            assertEquals(if (seq == 37) 1 else 2, preview.buttons.size)
        }
        assertEquals(
            listOf(
                "Run this command? pnpm test",
                "Edit: src/folders.ts and 1 more",
                "Use lookup_issue",
            ),
            shown,
        )
        val trust = details(54) as RequestDetails.Trust
        assertEquals(
            NoticePreview(
                "Trust this folder: hidden character U+202E",
                "hidden character U+202E",
                emptyList(),
            ),
            trust.copy(folder = "\u202e").noticePreview(),
        )
        val questions = details(44) as RequestDetails.Questions
        assertTrue(questions.noticePreview().buttons.isEmpty())
        val first = questions.questions.first().copy(text = whale.repeat(1000))
        val multiple = questions.copy(questions = listOf(first, first)).noticePreview()
        assertTrue(multiple.expanded.endsWith("…\nand 1 more"))
        assertEquals(1000, multiple.expanded.codePointCount(0, multiple.expanded.length))
        fun single(q: Question) = RequestDetails.Questions(listOf(q)).noticePreview().buttons
        assertTrue(
            single(first.copy(written = true, options = listOf(QuestionOption("a", null))))
                .isEmpty()
        )
        val text = first.copy(written = true, options = emptyList())
        assertTrue(single(text.copy(written = false)).isEmpty())
        assertEquals(NoticeAction.REPLY, single(text).single().action)
    }

    @Test
    fun completeSubjectAndDistinctFirstAllowingLabelAreRequired() {
        val command = ApprovalSubject.Command(whale.repeat(1000))
        val full = preview(command, whale.repeat(30))
        assertEquals("Run this command? " + whale.repeat(121) + "…", full.short)
        assertEquals(command.command, full.expanded)
        assertEquals(both, full.ids())
        assertEquals(listOf("Allow " + whale.repeat(30), "Deny No"), full.buttons.map { it.label })
        val cut = preview(command.copy(command = command.command + "!"))
        assertEquals(whale.repeat(999) + "…", cut.expanded)
        assertEquals(onlyDeny, cut.ids())
        for (label in
            listOf(whale.repeat(31), " ", "Always", " no ", "No", "\u202e", "a\nb")) assertEquals(
            onlyDeny,
            preview(command, label).ids(),
        )
        assertEquals(
            "Deny hidden character U+202E",
            preview(command, other = "\u202e").buttons.last().label,
        )
        assertEquals(
            "Deny " + whale.repeat(29) + "…",
            preview(command, other = whale.repeat(31)).buttons.last().label,
        )
        assertEquals(
            listOf("Allow once", "Deny"),
            preview(command, "Allow once", "Deny").buttons.map { it.label },
        )
        for (mark in hiddenCharacters + listOf('\t', '\u007f')) {
            val marked = preview(ApprovalSubject.Command("a${mark}b"))
            assertEquals(onlyDeny, marked.ids())
            if (mark in hiddenCharacters) assertEquals("a${hiddenMark(mark)}b", marked.expanded)
        }
        val tool = ApprovalSubject.ToolCall("x", whale.repeat(998))
        assertEquals("x\n" + whale.repeat(998), preview(tool).expanded)
        assertEquals(both, preview(tool).ids())
        assertEquals(both, preview(tool.copy(input = null)).ids())
        assertEquals(onlyDeny, preview(tool.copy(input = whale.repeat(999))).ids())
        assertEquals(onlyDeny, preview(tool.copy(input = "\u200b")).ids())
        assertEquals(onlyDeny, preview(tool.copy(name = "\n")).ids())
        val named = preview(tool.copy(input = """{"note":"b","url":"https://x"}"""))
        assertEquals("x\nUrl: https://x\nNote: b", named.expanded)
        assertEquals(both, named.ids())
        val broken = """{"note":"b\nUrl: https://y","url":"https://x"}"""
        assertEquals("x\n$broken", preview(tool.copy(input = broken)).expanded)
        val large =
            preview(ApprovalSubject.Command("\u202e".repeat(ProtocolLimits.MAX_FRAME_LENGTH / 3)))
        assertTrue(large.expanded.length <= 1000 && large.expanded.endsWith("…"))
    }

    @Test
    fun editsCountUnavailablePathsAndNeverAllow() {
        val changes =
            (1..6).map { FileChange(ChangeKind.MODIFIED, "file$it", null, false, null, 1) }
        for (n in 5..6) {
            for (omitted in listOf(0L, 3L)) {
                val edit = preview(Tool.Edit(changes.take(n), omitted))
                assertEquals(onlyDeny, edit.ids())
                assertEquals(
                    "Edit ${n + omitted} files\nfile1\nfile2\nfile3\nfile4\nfile5" +
                        if (n + omitted > 5) "\n…" else "",
                    edit.expanded,
                )
                assertEquals("Edit: file1 and ${n - 1 + omitted} more", edit.short)
            }
        }
    }

    @Test
    fun maximumEscapedAnswerFitsTheFrame() {
        val written = "\u0000".repeat(ProtocolLimits.MAX_WRITTEN_LENGTH)
        val question = Question("Text", null, emptyList(), false, true)
        val call =
            answerRequest(
                "🐳".repeat(200),
                "x".repeat(64),
                RequestDetails.Questions(listOf(question)),
                Answer.Questions(listOf(QuestionAnswer(emptyList(), written))),
            )
        val frame = encodeMessage(Request(MAX_SAFE_INTEGER, call.method.name, call.params))
        assertTrue(frame.size < 128 * 1024)
    }

    @Test
    fun canonicallyEquivalentLabelsLeaveAllowToThePanel() {
        val command = ApprovalSubject.Command("run")
        assertEquals(onlyDeny, preview(command, "Café", "Cafe\u0301").ids())
        assertEquals(onlyDeny, preview(command, "Cafe\u0301", " CAFÉ ").ids())
        assertEquals(both, preview(command, "Café", "Cafe").ids())
    }

    @Test
    fun contradictoryChoiceLabelsLeaveAllowToThePanel() {
        val command = ApprovalSubject.Command("run")
        for (label in
            listOf("Deny", "REJECT", "No", "Don't allow", "Decline this", "Disallow")) assertEquals(
            onlyDeny,
            preview(command, label, "Reject").ids(),
        )
        for (label in
            listOf("Allow", "Yes", "Accept", "Approve once", "Always allow")) assertEquals(
            onlyDeny,
            preview(command, "Once", label).ids(),
        )
        assertEquals(both, preview(command, "Allow once", "Do not allow").ids())
    }

    @Test
    fun secretNotificationsShowTheLabelAloneWithoutActions() {
        val details = RequestDetails.Secret("Test label", "Test reason")
        assertEquals(
            NoticePreview("Needs a secret: Test label", "Needs a secret: Test label", emptyList()),
            details.noticePreview(),
        )
    }

    @Test
    fun aKeyIsHiddenAndLeavesAllowToThePanel() {
        val key = "ghp_" + "a1B2".repeat(9)
        val command = preview(ApprovalSubject.Command("push $key"))
        assertEquals("Run this command? push ghp_••••••••a1B2", command.short)
        assertEquals("push ghp_••••••••a1B2", command.expanded)
        assertEquals(onlyDeny, command.ids())
        val question = Question("Is $key right?", null, emptyList(), false, true)
        val asked = RequestDetails.Questions(listOf(question, question, question)).noticePreview()
        assertEquals("Is ghp_••••••••a1B2 right? and 2 more", asked.short)
        assertEquals("Is ghp_••••••••a1B2 right?\nand 2 more", asked.expanded)
    }

    @Test
    fun toolsWithTermsAreOnlyAcceptedInTheApp() {
        val preview = details(376).noticePreview()
        assertEquals("Install the Android tools on office?", preview.short)
        assertTrue(preview.expanded.endsWith("about 14 GB on the disk."))
        assertTrue(preview.buttons.isEmpty())
    }

    @Test
    fun aYesThatAllowsMoreThanTheCommandIsNotGivenInANotice() {
        val request = details(373) as RequestDetails.Approval
        assertEquals("Runs outside the sandbox", request.more)
        assertEquals(listOf(NoticeAction.DENY), request.noticePreview().buttons.map { it.action })
        assertEquals(2, request.copy(more = null).noticePreview().buttons.size)
    }

    @Test
    fun aSentenceComesFirstAndTheCommandIsAlwaysThere() {
        val asked = details(371) as RequestDetails.Approval
        val preview = asked.noticePreview()
        assertEquals("Install the package zod?", preview.short)
        assertEquals("Install the package zod?\npnpm add zod", preview.expanded)
        assertEquals(listOf("Allow", "Deny"), preview.buttons.map { it.label })
        val lasting =
            asked.copy(choices = asked.choices.filter { it.id in listOf("allow-always", "deny") })
        assertEquals("Always allow", lasting.noticePreview().buttons.first().label)
        val plain = asked.copy(asks = PLAIN_COMMAND_WORDS).noticePreview()
        assertEquals("Run this command? pnpm add zod", plain.short)
        assertEquals("Run this command?\npnpm add zod", plain.expanded)
        val long = asked.copy(subject = ApprovalSubject.Command("x".repeat(1000))).noticePreview()
        assertEquals(listOf("Deny"), long.buttons.map { it.label })
    }

    @Test
    fun aDeletionAndAToolSayWhatTheyAre() {
        val gone = FileChange(ChangeKind.DELETED, "old", null, false, null, 0)
        assertEquals("Delete: old", preview(Tool.Edit(listOf(gone), 0)).short)
        assertEquals("Edit: old and 1 more", preview(Tool.Edit(listOf(gone), 1)).short)
        val tool =
            RequestDetails.Approval(
                "Use a tool",
                null,
                ApprovalSubject.ToolCall("lookup", "input"),
                listOf(allow, deny),
            )
        assertEquals("Use a tool (lookup)", tool.noticePreview().short)
        assertEquals("lookup", tool.copy(title = "lookup").noticePreview().short)
    }

    @Test
    fun aMessageToAnotherProjectIsShownInItsWords() {
        val example = details(385) as RequestDetails.Approval
        val asked = example.copy(asks = example.title)
        val lines = asked.noticePreview()
        assertEquals(example.title, lines.short)
        assertEquals(
            "${example.title}\nThe new address is live. You can link to it now.",
            lines.expanded,
        )
        assertEquals(listOf("Deny"), lines.buttons.map { it.label })
        val line = ApprovalSubject.ToolCall("Message to “The website”", "{\"a\": 1}")
        val preview = asked.copy(subject = line).noticePreview()
        assertEquals("${example.title}\n{\"a\": 1}", preview.expanded)
        assertEquals(listOf("Allow once", "Deny"), preview.buttons.map { it.label })
    }
}
