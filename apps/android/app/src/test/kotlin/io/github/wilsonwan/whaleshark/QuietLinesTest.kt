package io.github.wilsonwan.whaleshark

import android.animation.ValueAnimator
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.ColorTokens
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class QuietLinesTest : ConversationFixture() {
    private fun tag(name: String) = compose.onNodeWithTag(name)

    private fun tool(
        seq: Int,
        status: String,
        rev: Int = seq,
        content: JsonObjectBuilder.() -> Unit,
    ) = buildJsonObject {
        put("id", "tool-$seq")
        put("kind", "tool")
        put("seq", seq)
        put("rev", rev)
        put("author", "Agent")
        put("time", 1)
        put("status", status)
        put("duration", JsonNull)
        putJsonObject("tool", content)
    }

    private fun command(seq: Int, status: String, rev: Int = seq) =
        tool(seq, status, rev) {
            put("kind", "command")
            put("command", "pnpm test")
            put("output", "all passed")
            put("outputTruncated", false)
            put("exitCode", JsonNull)
        }

    private fun edit(seq: Int, path: String, kinds: List<String> = listOf("removed", "added")) =
        tool(seq, "done") {
            put("kind", "edit")
            put("changesOmitted", 0)
            putJsonArray("changes") {
                addJsonObject {
                    put("change", "modified")
                    put("path", path)
                    put("binary", false)
                    put("linesOmitted", 0)
                    putJsonArray("hunks") {
                        addJsonObject {
                            put("oldStart", 1)
                            put("newStart", 1)
                            putJsonArray("lines") {
                                for (kind in kinds) addJsonObject {
                                    put("kind", kind)
                                    put("text", "$kind line")
                                }
                            }
                        }
                    }
                }
            }
        }

    @Test
    fun oneLineSaysWhatTheAgentDoesAndOpensItsSteps() = runTest {
        val machine =
            open(1) {
                change(FakeMachine.session("s").sessionData { put("state", "working") })
                publish("s", command(2, "running"))
            }
        settle()
        await(hasTestTag("working"))
        tag("working").assertTextContains("Running pnpm test", substring = true)
        tag("working").performClick()
        tag("steps-list").assertIsDisplayed()
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        machine.publish("s", command(2, "done", 3))
        machine.change(FakeMachine.session("s"))
        settle()
        await(hasTestTag("steps"))
        tag("working").assertDoesNotExist()
    }

    @Test
    fun theTimeOfWorkLeavesOutWhatTheServerSaysTheTurnWaited() = runTest {
        open(1) {
            change(
                FakeMachine.session("s").sessionData {
                    put("state", "working")
                    put("workingSince", System.currentTimeMillis() - 150_000)
                }
            )
            publish("s", command(2, "running"))
        }
        settle()
        await(hasTestTag("working"))
        tag("working").assertTextContains("2m ", substring = true)
    }

    private fun color(words: String): Color {
        val results = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText(words, useUnmergedTree = true).performSemanticsAction(
            SemanticsActions.GetTextLayoutResult
        ) {
            check(it(results))
        }
        return results.single().layoutInput.style.color
    }

    @Test
    fun onlyWhatFailedByItselfIsRed() = runTest {
        open(1) {
            val message =
                example(1).changed {
                    put("id", "message-3")
                    put("seq", 3)
                    put("rev", 3)
                }
            publish("s", command(2, "failed"), message, command(4, "cancelled"))
        }
        settle()
        await(hasText("1 step failed"))
        assertEquals(ColorTokens.statusError.light, color("1 step failed"))
        assertNotEquals(ColorTokens.statusError.light, color("1 step stopped"))
    }

    @Test
    fun aTurnThatChangedFilesEndsWithALineThatOpensThem() = runTest {
        open(1) { publish("s", edit(2, "a.ts"), edit(3, "b.ts")) }
        settle()
        await(hasTestTag("changes"))
        tag("changes")
            .assertContentDescriptionEquals("2 files changed, 2 lines added, 2 removed")
            .assertHeightIsAtLeast(48.dp)
            .performClick()
        tag("changes-list").assertIsDisplayed()
        for (name in listOf("a.ts", "b.ts")) compose
            .onAllNodes(
                hasText(name, substring = true) and hasAnyAncestor(hasTestTag("changes-list"))
            )
            .onFirst()
            .assertExists()
    }

    @Test
    fun oneAddedLineIsOneAndNothingRemovedIsNotCounted() = runTest {
        open(1) { publish("s", edit(2, "a.ts", listOf("added"))) }
        settle()
        await(hasTestTag("changes"))
        tag("changes").assertContentDescriptionEquals("1 file changed, 1 line added")
        compose.onNodeWithText("+1", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("−0", useUnmergedTree = true).assertDoesNotExist()
    }

    private fun read(seq: Int, path: String) =
        tool(seq, "done") {
            put("kind", "read")
            put("path", path)
            put("lines", JsonNull)
        }

    @Test
    fun aStepShowsItsFileFromTheFolderOfTheProject() = runTest {
        open(1) {
            publish("s", read(2, "/demo/src/checkout.js"), read(3, "/demolition/plan.txt"))
        }
        settle()
        await(hasTestTag("steps"))
        tag("steps").performClick()
        tag("steps-list").assertIsDisplayed()
        compose.onNodeWithContentDescription("Read src/checkout.js, done").assertExists()
        compose.onNodeWithContentDescription("Read /demolition/plan.txt, done").assertExists()
    }

    @Test
    fun aStepOfAWorktreeShowsItsFileFromThere() = runTest {
        open(1) {
            worktreeFolders["s"] = "/trees/lamp"
            change(
                FakeMachine.session("s").sessionData {
                    putJsonObject("worktree") {
                        put("branch", "ws/lamp")
                        put("state", "ready")
                    }
                }
            )
            publish("s", read(2, "/trees/lamp/src/checkout.js"))
        }
        settle()
        await(hasTestTag("steps"))
        tag("steps").performClick()
        settle()
        await(hasContentDescription("Read src/checkout.js, done"))
    }

    @Test
    fun theMenuOfTheBoxShowsAndChangesThePermissions() = runTest {
        val machine = open(1) { change(FakeMachine.session("s", mode = "ask")) }
        settle()
        tag("attach").performClick()
        tag("box-permissions")
            .assert(
                hasAnyDescendant(hasText("Ask for everything")) or hasText("Ask for everything")
            )
            .performClick()
        settle()
        tag("sheet-mode-ask").assertIsSelected()
        tag("sheet-mode-accept-edits").performClick()
        settle()
        assertEquals(
            JsonPrimitive("accept-edits"),
            machine.params("sessions.setMode").single()["mode"],
        )
    }

    private fun scaleAnimations(scale: Float) {
        ValueAnimator::class
            .java
            .getMethod("setDurationScale", Float::class.javaPrimitiveType)
            .invoke(null, scale)
    }

    @Test
    fun theBoxHasItsFullSizeAtOnceWhenAnimationsAreOff() = runTest {
        open(1)
        settle()
        fun top() = tag("model").getUnclippedBoundsInRoot().top
        compose.runOnUiThread { scaleAnimations(0f) }
        try {
            compose.mainClock.autoAdvance = false
            tag("message").performClick()
            repeat(4) { compose.mainClock.advanceTimeByFrame() }
            val early = top()
            compose.mainClock.advanceTimeBy(1000)
            assertEquals(early, top())
        } finally {
            compose.mainClock.autoAdvance = true
            compose.runOnUiThread { scaleAnimations(1f) }
        }
    }
}
