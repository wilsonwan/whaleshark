package io.github.wilsonwan.whaleshark.setup

import org.junit.Assert.*
import org.junit.Test

internal const val DATE = "20240229T235959Z"
private const val PAIR = """"from":"2.0.0","to":"1.0.0""""
internal const val PREVIEW = """{$PAIR,"restoresBackupFrom":"$DATE"}"""
internal const val ROLLED =
    """{$PAIR,"restoredBackup":"$DATE","keptDatabase":"server.db.rolled-back-$DATE"}"""

class RollbackTest {
    private fun read(
        preview: Boolean,
        text: String,
        code: Int = 0,
        diagnostic: String = "",
    ): RunResult<*> {
        val out = Output(if (preview) Operation.PREVIEW else Operation.ROLLBACK) {}
        out.read((MARKER + text).encodeToByteArray())
        out.stderr.read((MARKER + diagnostic).encodeToByteArray())
        return if (preview) out.preview(code) else out.rollback(code)
    }

    @Test
    fun checksOneCompleteObjectAndEveryNullableField() {
        assertEquals(
            RunResult.Success(Preview("2.0.0", "1.0.0", DATE)),
            read(true, PREVIEW.padEnd(4096)),
        )
        assertEquals(
            RunResult.Success(Preview("2.0.0", "1.0.0", null)),
            read(true, PREVIEW.replace("\"$DATE\"", "null")),
        )
        val noBackup = """{$PAIR,"restoredBackup":null,"keptDatabase":null}"""
        assertEquals(
            RunResult.Success(Rollback("2.0.0", "1.0.0", null, null)),
            read(false, noBackup),
        )
        assertTrue(read(false, ROLLED.padEnd(4096)) is RunResult.Success)
        for (preview in listOf(true, false)) {
            val good = if (preview) PREVIEW else ROLLED
            for (bad in
                listOf(
                    "",
                    "null",
                    "[]",
                    "{",
                    "{}",
                    "{$PAIR}",
                    good + good,
                    good.padEnd(4097),
                    good.padStart(4097),
                    good.replace("2.0.0", "1.0.0+x"),
                    good.replace("2.0.0", "0.0.0"),
                    good.replace("1.0.0", "bad"),
                    good.replace("2.0.0", "2.0.0+" + "a".repeat(59)),
                    good.replace("from", "other"),
                    good.replace("to", "other"),
                    good.replace("\"$DATE\"", "false"),
                    good.replaceFirst("{", "{\"extra\":NaN,"),
                    good.replaceFirst("{", "{\"extra\":\"\n\","),
                )) {
                assertTrue(bad, read(preview, bad) is RunResult.Failure)
            }
            for (time in
                listOf(
                    "20230229T000000Z",
                    "20240101T240000Z",
                    "20241301T000000Z",
                    "20240101T000060Z",
                    "20240000T000000Z",
                    "20240101T000000",
                    "20240101T000000z",
                    "bad",
                )) {
                assertTrue(read(preview, good.replaceFirst(DATE, time)) is RunResult.Failure)
            }
        }
        for (bad in
            listOf(
                ROLLED.replace("server.db", "../server.db"),
                ROLLED.replace("server.db.rolled-back-", ""),
                ROLLED.replace("rolled-back-$DATE", "rolled-back-20240230T000000Z"),
                ROLLED.replace("keptDatabase", "other"),
                ROLLED.replace("restoredBackup", "other"),
                ROLLED.replace("\"server.db.rolled-back-$DATE\"", "1"),
            )) assertTrue(read(false, bad) is RunResult.Failure)
    }

    @Test
    fun failureKeepsTheChangeButNeverOffersAPlan() {
        for ((code, reason) in
            mapOf(
                1 to "service",
                2 to "installed",
                3 to "locked",
                4 to "usable",
                10 to "No matching backup",
                11 to "Check the installed version",
            )) {
            for (preview in listOf(true, false)) {
                val result =
                    read(
                        preview,
                        if (preview) PREVIEW else ROLLED,
                        code,
                        "hidden\nfirst" + "é".repeat(256) + "  \n",
                    )
                        as RunResult.Failure
                assertEquals(code, result.exit)
                assertTrue(result.message.contains(reason))
                assertTrue(result.message.contains("é".repeat(256)))
                assertFalse(result.message.contains("first"))
                assertFalse(result.message.contains("hidden"))
                assertEquals(!preview, result.message.contains("Rolled back"))
                assertEquals(!preview, result.change != null)
                assertNull((read(preview, ROLLED.padEnd(4097), code) as RunResult.Failure).change)
            }
        }
    }

    @Test
    fun trailingByteOrderMarksDoNotHideTheLastDiagnostic() {
        for (preview in listOf(true, false)) {
            val result = read(preview, "", 3, "first\nuseful\n \ufeff\n").failure()
            assertTrue(result.message.endsWith("useful"))
        }
    }

    @Test
    fun onlyTheLastLineAndItsFinal512BytesAreShown() {
        for (preview in listOf(true, false)) {
            val short = read(preview, "", 3, "hidden\nuseful\n").failure()
            assertFalse(short.message.contains("hidden"))
            assertTrue(short.message.endsWith("useful"))
            val tail = "é".repeat(256)
            val long = read(preview, "", 3, "X" + tail).failure()
            assertTrue(long.message.endsWith(" " + tail))
        }
    }
}
