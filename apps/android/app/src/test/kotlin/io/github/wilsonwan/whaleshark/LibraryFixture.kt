package io.github.wilsonwan.whaleshark

import android.content.ContentProvider
import android.content.pm.ProviderInfo
import android.graphics.Bitmap
import androidx.compose.ui.test.*
import io.github.wilsonwan.whaleshark.sessions.FakeMachine
import io.github.wilsonwan.whaleshark.sessions.ScriptedLibrary
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.ask
import io.github.wilsonwan.whaleshark.sessions.ScriptedMissions.Companion.part
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.serialization.json.*
import org.junit.Assert.fail
import org.robolectric.shadows.ShadowContentResolver

/** A project with two threads at work, "poem" and "site", and a resolved one, "logo". */
@OptIn(ExperimentalCoroutinesApi::class)
abstract class LibraryFixture : ShellFixture() {
    protected val now = System.currentTimeMillis()
    protected val library = ScriptedLibrary()
    protected val poem = "poem" to "Write a green tea poem"
    protected val site = "site" to "A page that counts cups"
    protected val logo = "logo" to "Draw the logo"

    protected fun id(name: String) = ScriptedMissions.id(name)

    protected fun ago(minutes: Long) = now - minutes * 60_000

    protected fun TestScope.settle() = repeat(4) { flush() }

    private fun member(name: String, part: String?, state: String) =
        FakeMachine.session(name).sessionData {
            put("title", "Session $name")
            put("state", state)
            put("lastActivity", now)
            putJsonObject("mission") {
                put("id", id("shop"))
                if (part != null) put("part", id(part))
            }
        }

    protected fun poemSession(state: String = "idle") = member("poet", "poem", state)

    protected fun FakeMachine.shop(archivedAt: Long? = null, asks: List<JsonObject> = emptyList()) =
        missions.add(
            "shop",
            "Tea shop",
            session = "chat",
            parts =
                listOf(
                    part("poem", poem.second, "working", session = "poet"),
                    part("site", site.second, "working", session = "builder"),
                    part("logo", logo.second, "done", session = "painter"),
                ),
            asks = asks,
            archivedAt = archivedAt,
        )

    protected val question = ask("name", "What is the shop called?", part = "poem")

    protected suspend fun TestScope.open(
        old: Boolean = false,
        archivedAt: Long? = null,
        prepare: suspend FakeMachine.() -> Unit = {},
    ): FakeMachine {
        val fake =
            FakeMachine(
                backgroundScope,
                listOf(
                    FakeMachine.project(),
                    FakeMachine.session("mine"),
                    member("chat", null, "idle"),
                    poemSession(),
                    member("builder", "site", "working"),
                    member("painter", "logo", "done"),
                ),
            )
        val shop = fake.shop(archivedAt)
        fake.missions(shop)
        fake.prepare()
        if (!old) fake.missions(fake.missions.keeps("shop", library))
        fake.connect()
        supply(fake)
        openSavedMachine()
        testScheduler.runCurrent()
        return fake
    }

    /** Tells the app what the server did to the files by itself. */
    protected suspend fun FakeMachine.filesChanged() = change(missions.keeps("shop", library))

    protected fun FakeMachine.asked(method: String) =
        calls.filter { it.method == method }.map { it.params.jsonObject }

    protected fun TestScope.go(vararg tags: String) {
        for (name in tags) {
            loaded(name)
            tap(name)
            settle()
        }
    }

    protected fun TestScope.overview(archived: Boolean = false) {
        go("place-MISSIONS")
        if (archived) go("projects-archived")
        go("project-${id("shop")}", "project-overview")
    }

    protected fun TestScope.files(archived: Boolean = false) {
        overview(archived)
        go("overview-FILES")
    }

    protected fun install(authority: String, provider: ContentProvider) {
        provider.attachInfo(app, ProviderInfo().apply { this.authority = authority })
        ShadowContentResolver.registerProviderInternal(authority, provider)
    }

    protected fun png(width: Int, height: Int): ByteArray {
        val out = ByteArrayOutputStream()
        Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            .compress(Bitmap.CompressFormat.PNG, 100, out)
        return out.toByteArray()
    }

    protected fun row(path: String) = tag("file-$path")

    protected fun scrollTo(name: String) =
        tag("overview-list").performScrollToNode(hasTestTag(name)).let { tag(name) }

    protected fun words(text: String) = compose.onNodeWithText(text, substring = true)

    /** Lets the phone's own threads finish their part, which the test clock does not know. */
    protected fun TestScope.until(what: String, met: () -> Boolean) {
        repeat(200) {
            settle()
            if (met()) return
            Thread.sleep(10)
        }
        fail("It never came to: $what")
    }

    /** Lets the rest between two reads of the files pass. */
    protected fun TestScope.rest() {
        testScheduler.advanceTimeBy(2001)
        settle()
    }

    protected fun hold(name: String) {
        tag(name).performTouchInput { longClick() }
        compose.waitForIdle()
    }

    /** Lets the activity be made anew from what it saved. */
    protected fun TestScope.turn() {
        compose.activityRule.scenario.recreate()
        settle()
    }
}
