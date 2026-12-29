package io.github.wilsonwan.whaleshark

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class KeptCardsTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private val store
        get() = app.getSharedPreferences("chat-cards", 0)

    private fun wait(done: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 5000
        while (!done() && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertTrue(done())
    }

    private fun question(id: Int, away: Boolean = false) =
        KeptCard("r$id", "s", id.toLong(), 7, "part", question = true, away = away)

    @Test
    fun cardsOutliveTheAppUntilTheConnectionIsRemoved() = runTest {
        val cards = KeptCards(backgroundScope, app).also { it.load() }
        val ask = KeptCard("a", null, 3, away = true)
        cards.keep("m", "chat", listOf(question(1), question(2, away = true), ask))
        cards.keep("n", "chat", listOf(question(1)))
        wait { store.all.size == 2 }
        val again = KeptCards(backgroundScope, app)
        assertEquals(false, again.ready)
        again.load()
        assertEquals(true, again.ready)
        assertEquals(
            listOf(question(1), question(2, away = true), ask),
            again.on("m", "chat"),
        )
        again.forget("m")
        wait { store.all.size == 1 }
        assertEquals(emptyList<KeptCard>(), again.on("m", "chat"))
        assertEquals(listOf(question(1)), again.on("n", "chat"))
        again.keep("n", "chat", emptyList())
        wait { store.all.isEmpty() }
    }

    @Test
    fun whatGaveACardItsPlaceOutlivesTheApp() = runTest {
        val old =
            """{"at":1,"cards":[{"id":"r4","session":"s","at":4,"seq":7,"thread":"part",""" +
                """"question":true,"away":false}]}"""
        store.edit().putString("m\nold", old).commit()
        val all = listOf(question(1).copy(told = 0), question(2).copy(told = 12), question(3))
        KeptCards(backgroundScope, app).also { it.load() }.keep("m", "chat", all)
        wait { store.all.size == 2 }
        val again = KeptCards(backgroundScope, app).also { it.load() }
        assertEquals(all, again.on("m", "chat"))
        assertEquals(listOf(question(4)), again.on("m", "old"))
    }

    @Test
    fun brokenCardsAreMissing() = runTest {
        val whole = """{"at":1,"cards":[{"id":"r","session":"s"}]}"""
        store.edit().putString("m\na", "{").putString("m\nb", whole).putInt("m\nc", 4).commit()
        val cards = KeptCards(backgroundScope, app).also { it.load() }
        for (chat in listOf("a", "b", "c")) assertEquals(emptyList<KeptCard>(), cards.on("m", chat))
        wait { store.all.isEmpty() }
    }

    @Test
    fun theOldestCardsAndChatsGoFirst() = runTest {
        var time = 0L
        val cards = KeptCards(backgroundScope, app) { time++ }.also { it.load() }
        cards.keep("m", "many", (1..60).map(::question))
        assertEquals((11..60).map(::question), cards.on("m", "many"))
        repeat(MOST_CARD_CHATS - 1) { cards.keep("m", "c$it", listOf(question(it))) }
        cards.keep("m", "many", listOf(question(1)))
        cards.keep("m", "last", listOf(question(2)))
        assertEquals(emptyList<KeptCard>(), cards.on("m", "c0"))
        assertEquals(listOf(question(1)), cards.on("m", "many"))
        wait { store.all.size == MOST_CARD_CHATS && "m\nc0" !in store.all }
    }
}
