package io.github.wilsonwan.whaleshark.connection

import java.lang.reflect.Proxy
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MissingKeyScriptTest {
    @get:Rule val temporary = TemporaryFolder()

    private val untouched =
        Proxy.newProxyInstance(
            SshConnection::class.java.classLoader,
            arrayOf(SshConnection::class.java),
        ) { _, method, _ ->
            throw AssertionError("Unexpected ${method.name}")
        } as SshConnection

    @Test
    fun anAppWithoutTheScriptSaysSoAndLeavesTheConnectionAlone() =
        runBlocking<Unit> {
            AttachFixture(temporary).use { phone ->
                val address = Address("workbench.example", 22)
                val outcome =
                    LettingPhoneIn(SshlibClient(), phone.keys, AttachLimits()) { null }
                        .over(
                            untouched,
                            phone.entry(address),
                            address,
                            HostKey("ssh-ed25519", byteArrayOf(1)),
                        )
                assertEquals(
                    "This phone could not be let in on Workbench. A file is missing from this " +
                        "app. Install it again. To add its key by hand, open Settings, Phone key.",
                    (outcome as LetInOutcome.Not).message,
                )
            }
        }
}
