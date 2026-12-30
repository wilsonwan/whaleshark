package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.protocol.AgentModel
import io.github.wilsonwan.whaleshark.protocol.ItemContent
import io.github.wilsonwan.whaleshark.protocol.MoveDirection
import io.github.wilsonwan.whaleshark.protocol.NamedComputer
import io.github.wilsonwan.whaleshark.protocol.SwitchedAgent
import io.github.wilsonwan.whaleshark.protocol.ThinkingLevel
import io.github.wilsonwan.whaleshark.protocol.TimelineItem
import io.github.wilsonwan.whaleshark.protocol.Tool
import io.github.wilsonwan.whaleshark.protocol.ToolOutput
import io.github.wilsonwan.whaleshark.protocol.ToolStatus
import io.github.wilsonwan.whaleshark.protocol.TurnModel
import org.junit.Assert.assertEquals
import org.junit.Test

class ModelLinesTest {
    private val levels = listOf(ThinkingLevel("low", "Low"), ThinkingLevel("high", "High"))
    private val models =
        listOf("big" to "Big One", "small" to "Small One").map { (id, name) ->
            AgentModel(id, name, null, id == "big", levels, "low")
        }

    private fun item(seq: Int, content: ItemContent) =
        TimelineItem("i$seq", seq.toLong(), seq.toLong(), seq.toLong(), content, 0)

    private fun asks(seq: Int, model: String?, effort: String? = "high") =
        item(seq, ItemContent.User("Go on", startsTurn = true, turn = TurnModel(model, effort)))

    private fun steers(seq: Int) = item(seq, ItemContent.User("And this"))

    private fun old(seq: Int) = item(seq, ItemContent.User("Go on", startsTurn = true))

    private fun says(seq: Int, model: String? = null) =
        item(seq, ItemContent.Agent("Agent", model, "Yes", false))

    private fun works(seq: Int) =
        item(
            seq,
            ItemContent.ToolRun(
                Tool.Command("pnpm test", ToolOutput(null, false), 0),
                ToolStatus.DONE,
                1,
            ),
        )

    private fun notes(seq: Int, text: String = "The model was changed to Small One, high.") =
        item(seq, ItemContent.Notice(text))

    private val other = ItemContent.AgentSwitch(SwitchedAgent("a", "A"), SwitchedAgent("b", "B"), 0)
    private val away =
        ItemContent.SessionMove(MoveDirection.FROM, NamedComputer("c", "Moon"), "s", true)

    private class Case(val name: String, val lines: List<String>, vararg val items: TimelineItem)

    @Test
    fun aLineStandsWhereTheModelOrItsEffortChanged() {
        val cases =
            listOf(
                Case("nothing", emptyList()),
                Case("the first message", emptyList(), asks(1, "big"), says(2, "Big One")),
                Case("the same", emptyList(), asks(1, "big"), says(2), asks(3, "big")),
                Case(
                    "another model",
                    listOf("i3 Small One · High"),
                    asks(1, "big"),
                    says(2, "Big One"),
                    asks(3, "small"),
                    says(4, "Small One"),
                ),
                Case(
                    "another effort",
                    listOf("i2 Big One · Low"),
                    asks(1, "big"),
                    asks(2, "big", "low"),
                ),
                Case(
                    "the default",
                    listOf("i2 Default model · Default effort"),
                    asks(1, "big"),
                    asks(2, null, null),
                ),
                Case(
                    "the usual effort of a model",
                    listOf("i2 Small One · Low"),
                    asks(1, "big"),
                    asks(2, "small", null),
                ),
                Case(
                    "a model that no list has",
                    listOf("i2 other-9 · Extreme"),
                    asks(1, "big"),
                    asks(2, "other-9", "extreme"),
                ),
                Case("a turn that does not say it", emptyList(), asks(1, "big"), old(2)),
                Case(
                    "after a turn that does not say it",
                    emptyList(),
                    asks(1, "big"),
                    old(2),
                    asks(3, "small"),
                ),
                Case(
                    "within a turn",
                    listOf("i3 Small One"),
                    asks(1, "big"),
                    says(2, "Big One"),
                    says(3, "Small One"),
                    says(4, "Small One"),
                ),
                Case(
                    "within a turn, and the next message",
                    listOf("i3 Small One"),
                    asks(1, "big"),
                    says(2, "Big One"),
                    says(3, "Small One"),
                    asks(4, "small"),
                    says(5, "Small One"),
                ),
                Case(
                    "within a turn, and the next message with another one again",
                    listOf("i3 Small One", "i4 Big One · Low"),
                    asks(1, "big"),
                    says(2, "Big One"),
                    says(3, "Small One"),
                    asks(4, "big", "low"),
                ),
                Case(
                    "another unlisted model after a change within a turn",
                    listOf("i3 Small One", "i4 other-9 · High"),
                    asks(1, "big"),
                    says(2, "Big One"),
                    says(3, "Small One"),
                    asks(4, "other-9"),
                ),
                Case(
                    "the label changes twice after one notice",
                    listOf("i5 Third"),
                    asks(1, "big"),
                    says(2, "Big One"),
                    notes(3),
                    says(4, "Small One"),
                    says(5, "Third"),
                ),
                Case(
                    "labels without turn information",
                    listOf("i4 Small One"),
                    says(1, "Big One"),
                    says(2),
                    says(3, ""),
                    says(4, "Small One"),
                ),
                Case(
                    "a message into the running turn",
                    emptyList(),
                    asks(1, "big"),
                    says(2, "Big One"),
                    steers(3),
                    says(4, "Big One"),
                ),
                Case(
                    "a change that the server told",
                    listOf("i4 Big One · High"),
                    asks(1, "big"),
                    notes(2),
                    asks(3, "small"),
                    asks(4, "big"),
                ),
                Case(
                    "a change within a turn that the server told",
                    emptyList(),
                    asks(1, "big"),
                    says(2, "Big One"),
                    notes(3),
                    says(4, "Small One"),
                    asks(5, "small"),
                ),
                Case(
                    "after another notice",
                    listOf("i3 Small One · High"),
                    asks(1, "big"),
                    notes(2, "The rules were changed."),
                    asks(3, "small"),
                ),
                Case(
                    "another agent",
                    emptyList(),
                    asks(1, "big"),
                    says(2, "Big One"),
                    item(3, other),
                    asks(4, "small"),
                    says(5, "Small One"),
                ),
                Case(
                    "another computer",
                    emptyList(),
                    asks(1, "big"),
                    says(2, "Big One"),
                    item(3, away),
                    asks(4, "small"),
                    says(5, "Small One"),
                ),
            )
        for (case in cases) assertEquals(
            case.name,
            case.lines,
            modelChanges(case.items.toList(), models).map { "${it.id} ${it.words}" },
        )
    }

    private fun List<ConversationRow>.shown() = map {
        if (it.part == RowPart.MODEL) it.words else it.key
    }

    private fun placed(vararg items: TimelineItem): List<String> {
        val all = items.toList()
        return conversationRows(all).withModels(modelChanges(all, models)).shown()
    }

    @Test
    fun theLineStandsAboveItsMessageAndTheRowsStayAsTheyWere() {
        val items =
            arrayOf(
                asks(1, "big"),
                works(2),
                works(3),
                says(4, "Big One"),
                asks(5, "small"),
                works(6),
                says(7, "Small One"),
            )
        val rows = conversationRows(items.toList())
        val shown = placed(*items)
        assertEquals(rows.map { it.key }, shown - "Small One · High")
        assertEquals(shown.indexOf("i5") - 1, shown.indexOf("Small One · High"))
    }

    @Test
    fun aHiddenStepDoesNotHideItsLine() {
        val rows = conversationRows(listOf(asks(1, "big"), says(2), asks(4, "big")))
        val shown = rows.withModels(listOf(ModelChange("i3", 3, "Small One"))).shown()
        assertEquals(shown.indexOf("i4") - 1, shown.indexOf("Small One"))
        assertEquals(rows, rows.withModels(listOf(ModelChange("i9", 9, "Small One"))))
    }

    @Test
    fun twoHiddenChangesStayInOrderAndNeverBecomeTheTargetOfAJump() {
        val rows = conversationRows(listOf(asks(1, "big"), asks(4, "small")))
        val with =
            rows.withModels(listOf(ModelChange("i2", 2, "Small"), ModelChange("i3", 3, "Large")))
        assertEquals(listOf("i1", "Small", "Large", "i4"), with.shown())
        assertEquals(3, with.indexOf("i4", 4))
        assertEquals(0, with.indexOf("i3", 3))
        assertEquals(0, with.dropLast(1).indexOf("gone", 4))
    }

    @Test
    fun anOlderPageGivesTheFirstMessageItsLine() {
        assertEquals(listOf("i2"), placed(asks(2, "small")))
        assertEquals(
            listOf("i1", "Small One · High", "i2"),
            placed(asks(1, "big"), asks(2, "small")),
        )
    }
}
