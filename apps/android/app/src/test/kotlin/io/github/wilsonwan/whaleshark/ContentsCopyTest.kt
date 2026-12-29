package io.github.wilsonwan.whaleshark

import android.content.ClipData
import android.content.ClipboardManager
import android.os.DeadObjectException
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowClipboardManager

@Implements(ClipboardManager::class)
internal class LimitedClipboard : ShadowClipboardManager() {
    @Implementation
    override fun setPrimaryClip(clip: ClipData) {
        if (refuses) throw IllegalStateException(DeadObjectException())
        super.setPrimaryClip(clip)
    }

    companion object {
        var refuses = false
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
@Config(shadows = [LimitedClipboard::class])
class ContentsCopyTest : ShellFixture() {
    private var size = 0L
    private var parts = listOf("")

    @Before
    fun clipboard() {
        LimitedClipboard.refuses = false
    }

    private fun TestScope.settle() {
        repeat(3) {
            compose.waitForIdle()
            testScheduler.runCurrent()
        }
        compose.waitForIdle()
    }

    private suspend fun TestScope.open(vararg text: String, size: Long? = null): FakeMachine {
        parts = text.toList()
        this@ContentsCopyTest.size = size ?: text.sumOf { it.length }.toLong()
        val fake =
            FakeMachine(backgroundScope, listOf(FakeMachine.project(), FakeMachine.session("s1")))
        fake.files.list = { fake.files.listing("", listOf("a.ts", "b.ts")) }
        fake.files.read = { params ->
            val start = params["offset"]?.jsonPrimitive?.int ?: 0
            var at = 0
            val index = parts.indexOfFirst { page ->
                (at == start).also { if (!it) at += page.length }
            }
            fake.files.page(
                parts[index],
                start.toLong(),
                if (index < parts.lastIndex) (start + parts[index].length).toLong() else null,
                size = this@ContentsCopyTest.size,
            )
        }
        openList(fake)
        tap("session-s1")
        settle()
        tap("menu-New session")
        tap("session-files")
        settle()
        compose.awaitNodes(hasTestTag("entry-0"))
        tap("entry-0")
        settle()
        return fake
    }

    private fun copied() =
        compose.activity
            .getSystemService(ClipboardManager::class.java)
            .primaryClip
            ?.getItemAt(0)
            ?.text
            ?.toString()

    @Test
    fun copiesTheTextAsItIsAndSaysSoForAWhile() = runTest {
        val text = "let a = 1;\r\n\u202elet b;\n\n"
        open("\uFEFF$text")
        tag("copy-contents").assertContentDescriptionEquals("Copy contents")
        tap("copy-contents")
        compose.waitForIdle()
        testScheduler.runCurrent()
        compose.waitForIdle()
        assertEquals(text, copied())
        tag("copy-contents").assertContentDescriptionEquals("Copied")
        tag("contents-copied")
            .assertContentDescriptionEquals("Contents copied")
            .assert(
                SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
            )
        compose.mainClock.advanceTimeBy(2100)
        settle()
        tag("copy-contents").assertContentDescriptionEquals("Copy contents")
        tag("contents-copied").assertDoesNotExist()
    }

    @Test
    fun readsTheRestFirst() = runTest {
        val first = "let a = 1;\n".repeat(200)
        open(first, "let b;\n".repeat(300), "last")
        tap("copy-contents")
        settle()
        settle()
        assertEquals(first + "let b;\n".repeat(300) + "last", copied())
    }

    @Test
    fun aPartThatCannotBeReadLeavesTheClipboardAlone() = runTest {
        val fake = open("let a = 1;\n".repeat(200), "last")
        fake.failNext("files.read", "permission_denied", "Permission denied")
        tap("copy-contents")
        settle()
        assertNull(copied())
        compose
            .onNodeWithText("The contents could not be read, so nothing was copied.")
            .assertExists()
        compose.onNodeWithText("Permission denied").assertExists()
    }

    @Test
    fun leavingTheFileEndsIt() = runTest {
        val fake = open("let a = 1;\n".repeat(200), "last")
        val read = fake.files.read
        fake.files.read = {
            compose.activity.runOnUiThread { systemBack() }
            read(it)
        }
        tap("copy-contents")
        settle()
        settle()
        assertNull(copied())
        tag("copy-problem").assertDoesNotExist()
    }

    @Test
    fun aFileThatIsOnlyPartlyHeldSaysThatItIsTooLarge() = runTest {
        open("let a = 1;", size = 4L * 1024 * 1024 + 1)
        val words = "This file is too large to copy."
        tag("copy-contents").assertContentDescriptionEquals("Copy contents. $words")
        compose.onNodeWithText(words).assertDoesNotExist()
        tap("copy-contents")
        settle()
        compose.onNodeWithText(words).assertExists()
        assertNull(copied())
    }

    @Test
    fun aTextThatAndroidRefusesSaysSo() = runTest {
        open("let a = 1;")
        LimitedClipboard.refuses = true
        tap("copy-contents")
        settle()
        compose.onNodeWithText("This phone could not copy so much text.").assertExists()
        LimitedClipboard.refuses = false
        tap("copy-contents")
        settle()
        tag("copy-problem").assertDoesNotExist()
        assertEquals("let a = 1;", copied())
    }

    @Test
    fun aFileWithoutTextHasNothingToCopy() = runTest {
        val fake = open("")
        tag("copy-contents").assertDoesNotExist()
        tag("copy-path").assertExists()
        tap("back")
        fake.files.read = { fake.files.page(null, kind = "binary") }
        tap("entry-1")
        settle()
        tag("copy-contents").assertDoesNotExist()
    }
}
