package io.github.wilsonwan.whaleshark.connection

import org.junit.Assert.fail

inline fun <reified T : Throwable> thrown(block: () -> Any?): T {
    val result =
        try {
            block()
        } catch (e: Throwable) {
            if (e is T) return e
            throw e
        }
    fail("Nothing was thrown, got $result")
    error("unreachable")
}
