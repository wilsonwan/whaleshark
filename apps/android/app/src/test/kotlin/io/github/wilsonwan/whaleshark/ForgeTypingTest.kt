package io.github.wilsonwan.whaleshark

import androidx.activity.compose.setContent
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.*
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.text.AnnotatedString
import io.github.wilsonwan.whaleshark.protocol.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.theme.WhalesharkTheme
import kotlin.coroutines.AbstractCoroutineContextElement
import kotlin.coroutines.CoroutineContext
import kotlin.random.Random
import kotlinx.coroutines.ThreadContextElement
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

/** Does [work] once, when the page has gone on with its own work [after] times more. */
private class Between : AbstractCoroutineContextElement(Key), ThreadContextElement<Unit> {
    private var after = 0
    private var work: (() -> Unit)? = null

    fun next(after: Int, work: () -> Unit) {
        this.after = after
        this.work = work
    }

    fun finish() = work?.also { work = null }?.invoke()

    override fun updateThreadContext(context: CoroutineContext) {
        if (work != null && after-- == 0) finish()
    }

    override fun restoreThreadContext(context: CoroutineContext, oldState: Unit) = Unit

    private companion object Key : CoroutineContext.Key<Between>
}

class ForgeTypingTest private constructor(private val between: Between) :
    ShellFixture(createAndroidComposeRule<MainActivity>(ComposeUiTestConfig(between))) {
    constructor() : this(Between())

    @Test
    fun aCommentKeepsTheLettersTypedWhileThePageIsBehind() = runTest {
        val fake = FakeMachine(backgroundScope, listOf(FakeMachine.project("a/b", "Other")))
        fake.connect()
        supply(fake)
        openSavedMachine()
        flush()
        openForgeProject("a/b")
        flush()
        awaitTag("forge-row-42")
        tap("forge-row-42")
        flush()
        op("write-COMMENT")
        typedWhileBehind("write-body")
    }

    @Test
    fun aFilterKeepsTheLettersTypedWhileThePageIsBehind() = runTest {
        compose.runOnUiThread {
            compose.activity.setContent {
                val draft = remember { ForgeSheet.Filters(ForgeTab.RUNS, ForgeFilter()) }
                WhalesharkTheme { ForgeFilters(draft, null, {}) {} }
            }
        }
        awaitTag("filter-fields")
        typedWhileBehind("field-Branch")
    }

    @Test
    @OptIn(ExperimentalFoundationApi::class)
    fun aFilterFollowsAnUndo() = runTest {
        val field = TextFieldState()
        var branch: String? by mutableStateOf(null)
        compose.runOnUiThread {
            compose.activity.setContent {
                WhalesharkTheme { FilterField("Branch", { branch }, field = field) { branch = it } }
            }
        }
        tag("field-Branch").performTextInput("main")
        assertEquals("main", branch)
        compose.runOnIdle { field.undoState.undo() }
        compose.waitForIdle()
        assertEquals("", field.text.toString())
        assertNull(branch)
    }

    private fun typedWhileBehind(field: String) {
        val text = "every letter that is typed stays ".repeat(5)
        val insert =
            checkNotNull(
                tag(field).fetchSemanticsNode().config[SemanticsActions.InsertTextAtCursor].action
            )
        val moments = Random(1)
        compose.mainClock.autoAdvance = false
        for (letter in text) {
            compose.runOnUiThread {
                between.next(after = moments.nextInt(2)) {
                    check(insert(AnnotatedString("$letter")))
                    Snapshot.sendApplyNotifications()
                }
            }
            compose.mainClock.advanceTimeByFrame()
            compose.runOnUiThread { between.finish() }
        }
        compose.mainClock.autoAdvance = true
        tag(field).assertTextContains(text)
    }
}
