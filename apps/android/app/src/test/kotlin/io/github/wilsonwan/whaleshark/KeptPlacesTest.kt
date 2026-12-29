package io.github.wilsonwan.whaleshark

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = ScriptedApp::class)
class KeptPlacesTest {
    private val app
        get() = RuntimeEnvironment.getApplication() as ScriptedApp

    private val store
        get() = app.getSharedPreferences("seen-places", 0)

    private fun wait(done: () -> Boolean) {
        val deadline = System.currentTimeMillis() + 5000
        while (!done() && System.currentTimeMillis() < deadline) Thread.sleep(10)
        assertTrue(done())
    }

    @Test
    fun placesOutliveTheAppUntilTheConnectionIsRemoved() = runTest {
        val places = KeptPlaces(backgroundScope, app).also { it.load() }
        places.keep("m", "s", 4)
        places.keep("m", "s", 7)
        places.keep("n", "s", 2)
        wait { store.all.size == 2 && "7" in store.all["m\ns"].toString() }
        val again = KeptPlaces(backgroundScope, app).also { it.load() }
        assertEquals(7L, again.on("m", "s"))
        again.forget("m")
        wait { store.all.size == 1 }
        assertNull(again.on("m", "s"))
        assertEquals(2L, again.on("n", "s"))
    }

    @Test
    fun brokenPlacesAreMissingAndTheOldestGoFirst() = runTest {
        var time = 0L
        store
            .edit()
            .putString("m\nbroken", "{")
            .putString("m\nword", "{\"at\":1,\"seq\":\"x\"}")
            .commit()
        val places = KeptPlaces(backgroundScope, app) { time++ }.also { it.load() }
        assertNull(places.on("m", "broken"))
        assertNull(places.on("m", "word"))
        repeat(500) { places.keep("m", "s$it", it.toLong()) }
        places.keep("m", "s0", 1000)
        places.keep("m", "last", 1)
        assertEquals(1000L, places.on("m", "s0"))
        assertNull(places.on("m", "s1"))
        wait { store.all.size == 500 && "m\ns1" !in store.all }
    }
}
