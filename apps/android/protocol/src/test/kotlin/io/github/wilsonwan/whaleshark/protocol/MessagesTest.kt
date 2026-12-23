package io.github.wilsonwan.whaleshark.protocol

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MessagesTest {
    private fun parse(json: String) = parseMessage(json.encodeToByteArray())

    private fun known(json: String) = (parse(json) as ParsedMessage.Known).message

    private fun assertInvalid(json: String) {
        val parsed = parse(json)
        assertTrue("$json gave $parsed", parsed is ParsedMessage.Invalid)
    }

    private fun bye(extra: String) = """{"type":"bye","reason":"r","message":"m","x":$extra}"""

    private fun hello(protocol: String = "1", features: String = "[]", name: String = "\"s\"") =
        """{"type":"hello","protocol":$protocol,"features":$features,"app":{"name":$name,"version":"1"}}"""

    private fun requestId(id: String) =
        (known("""{"type":"request","id":$id,"method":"ping"}""") as Request).id

    @Test
    fun readsEachType() {
        assertEquals(
            Hello(1, listOf("a.b"), AppInfo("s", "1")),
            known(hello(features = "[\"a.b\"]")),
        )
        assertEquals(
            Request(3, "ping", JsonObject(mapOf("k" to JsonPrimitive(1)))),
            known("""{"type":"request","id":3,"method":"ping","params":{"k":1}}"""),
        )
        assertEquals(
            Reply.Success(4, JsonObject(emptyMap())),
            known("""{"type":"reply","id":4,"result":{}}"""),
        )
        assertEquals(
            Reply.Failure(5, ReplyError("not_found", "gone")),
            known("""{"type":"reply","id":5,"error":{"code":"not_found","message":"gone"}}"""),
        )
        assertEquals(
            Event("e.f", JsonObject(emptyMap())),
            known("""{"type":"event","name":"e.f","data":{}}"""),
        )
        assertEquals(
            Bye("busy", "full"),
            known("""{"type":"bye","reason":"busy","message":"full"}"""),
        )
    }

    @Test
    fun theTextOfARefusalLeavesOutWhatItSays() {
        assertEquals(
            "Reply.Failure(id=5)",
            Reply.Failure(5, ReplyError("not_found", "gone")).toString(),
        )
    }

    @Test
    fun anUnknownFieldIsDropped() {
        assertEquals(known(hello()), known(hello().dropLast(1) + ""","extra":{"x":[1]}}"""))
        assertEquals(
            Bye("r", "m"),
            known(
                """{"type":"bye","reason":"r","message":"m","__proto__":{"a":1},"constructor":2}"""
            ),
        )
    }

    @Test
    fun aMessageOfAnUnknownTypeIsReportedAsUnknown() {
        assertEquals(
            ParsedMessage.UnknownType("future"),
            parse("""{"type":"future","id":"anything"}"""),
        )
    }

    @Test
    fun aKnownTypeWithABrokenEnvelopeIsInvalid() {
        assertInvalid("""{"type":"hello","protocol":1,"features":[]}""")
        assertInvalid("""{"type":"request","id":"1","method":"ping"}""")
        assertInvalid("""{"type":"request","id":1}""")
        assertInvalid("""{"type":"reply","id":1}""")
        assertInvalid("""{"type":"reply","id":1,"result":{},"error":{"code":"c","message":"m"}}""")
        assertInvalid("""{"type":"reply","id":1,"result":[]}""")
        assertInvalid("""{"type":"reply","id":1,"error":{"code":"c"}}""")
        assertInvalid("""{"type":"event","name":"e","data":[]}""")
        assertInvalid("""{"type":"event","data":{}}""")
        assertInvalid("""{"type":"bye","reason":"r"}""")
        assertInvalid("""{"type":"bye","reason":1,"message":"m"}""")
    }

    @Test
    fun anOptionalFieldThatIsNullIsInvalid() {
        assertInvalid("""{"type":"reply","id":1,"result":null}""")
        assertInvalid("""{"type":"reply","id":1,"result":{},"error":null}""")
    }

    @Test
    fun aRequestsParamsMayBeAnyValue() {
        assertEquals(
            Request(1, "ping", JsonArray(listOf(JsonPrimitive(1)))),
            known("""{"type":"request","id":1,"method":"ping","params":[1]}"""),
        )
        assertEquals(
            Request(1, "ping", JsonNull),
            known("""{"type":"request","id":1,"method":"ping","params":null}"""),
        )
    }

    @Test
    fun aRequestWithoutParamsHasEmptyParams() {
        assertEquals(
            Request(1, "ping", JsonObject(emptyMap())),
            known("""{"type":"request","id":1,"method":"ping"}"""),
        )
    }

    @Test
    fun aProblemNamesThePathAndWhatWasExpected() {
        assertEquals(
            ParsedMessage.Invalid(
                "a hello message is invalid: app.name: expected 1 to 100 characters"
            ),
            parse(hello(name = "\"\"")),
        )
        assertEquals(
            ParsedMessage.Invalid(
                "a hello message is invalid: features[1]: expected 1 to 64 characters"
            ),
            parse(hello(features = "[\"a\",\"\"]")),
        )
    }

    @Test
    fun aBodyThatIsNotUtf8IsInvalid() {
        val bye = """{"type":"bye","reason":"r","message":"""".encodeToByteArray()
        val end = "\"}".encodeToByteArray()
        val broken =
            listOf(
                byteArrayOf(0xff.toByte()),
                byteArrayOf(0xc0.toByte(), 0xaf.toByte()),
                byteArrayOf(0xed.toByte(), 0xa0.toByte(), 0x80.toByte()),
                byteArrayOf(0xe2.toByte(), 0x82.toByte()),
                byteArrayOf(0xf4.toByte(), 0x90.toByte(), 0x80.toByte(), 0x80.toByte()),
            )
        for (bytes in broken) {
            assertEquals(
                ParsedMessage.Invalid("a message is not valid UTF-8"),
                parseMessage(bye + bytes + end),
            )
        }
        assertEquals(
            Bye("r", "€"),
            (parseMessage(bye + "€".encodeToByteArray() + end) as ParsedMessage.Known).message,
        )
    }

    @Test
    fun aByteOrderMarkIsKeptAndFailsAsJson() {
        val body =
            byteArrayOf(0xef.toByte(), 0xbb.toByte(), 0xbf.toByte()) +
                """{"type":"bye","reason":"r","message":"m"}""".encodeToByteArray()
        assertEquals(ParsedMessage.Invalid("a message is not valid JSON"), parseMessage(body))
    }

    @Test
    fun aBodyThatIsNotAJsonObjectWithAStringTypeIsInvalid() {
        assertEquals(ParsedMessage.Invalid("a message is not valid JSON"), parse("{"))
        assertEquals(ParsedMessage.Invalid("a message is not valid JSON"), parse(""))
        for (notObject in listOf("[]", "1", "\"s\"", "null", "true")) {
            assertEquals(ParsedMessage.Invalid("a message is not a JSON object"), parse(notObject))
        }
        for (noType in
            listOf("{}", """{"type":1}""", """{"type":null}""", """{"type":["bye"]}""")) {
            assertEquals(ParsedMessage.Invalid("a message has no string type"), parse(noType))
        }
    }

    @Test
    fun nestingOf64LevelsIsReadAnd65IsRefused() {
        assertEquals(Bye("r", "m"), known(bye("[".repeat(63) + "]".repeat(63))))
        assertEquals(Bye("r", "m"), known(bye("{\"a\":".repeat(62) + "{}" + "}".repeat(62))))
        assertEquals(
            ParsedMessage.Invalid("a message is nested deeper than 64 levels"),
            parse(bye("[".repeat(64) + "]".repeat(64))),
        )
    }

    @Test
    fun bracketsInsideStringsAreNotNesting() {
        assertEquals(Bye("r", "m"), known(bye("\"" + "[{".repeat(100) + "\"")))
        assertEquals(Bye("r", "m"), known(bye("\"\\\"" + "[".repeat(100) + "\"")))
        assertEquals(Bye("r", "m"), known(bye("\"\\\\\"")))
    }

    @Test
    fun valuesThatJavaScriptRefusesAreNotJson() {
        val refused =
            listOf(
                "NaN",
                "Infinity",
                "-Infinity",
                "hello",
                "tru",
                "nul",
                "nullx",
                "True",
                "undefined",
                "01",
                "-01",
                "00",
                "+1",
                ".5",
                "1.",
                "1.e5",
                "1e",
                "1e+",
                "-",
                "--1",
                "0x10",
                "1e5.5",
                "1-2",
                "'x'",
                "[1,]",
                "{\"a\":1,}",
                "[,1]",
                "{'a':1}",
                "/*c*/1",
                "\"\\x41\"",
                "\"\\u12\"",
                "1\u000b",
                "\u00a01",
            )
        for (value in refused) {
            assertEquals(
                value,
                ParsedMessage.Invalid("a message is not valid JSON"),
                parse(bye(value)),
            )
        }
        assertEquals(ParsedMessage.Invalid("a message is not valid JSON"), parse(bye("1") + "//c"))
    }

    @Test
    fun aControlCharacterWrittenRawInAStringIsNotJson() {
        for (char in listOf('\u0000', '\u0001', '\t', '\n', '\r', '\u001f')) {
            assertEquals(
                char.code.toString(),
                ParsedMessage.Invalid("a message is not valid JSON"),
                parse(bye("\"a${char}b\"")),
            )
        }
        assertEquals(
            ParsedMessage.Invalid("a message is not valid JSON"),
            parse("""{"type":"bye","reason":"r","message":"a${'\n'}b"}"""),
        )
    }

    @Test
    fun valuesThatJavaScriptAcceptsAreRead() {
        val accepted =
            listOf(
                "0",
                "-0",
                "1.5",
                "1e5",
                "1E+2",
                "-1.5e-3",
                "1e400",
                "123456789012345678901234567890",
                "true",
                "false",
                "null",
                "\"\\u0001\\n\\/\\ud800\"",
                "\"a\u007fb\"",
                "[]",
                "{}",
                " [ 1 ,\t2 ,\r\n3 ] ",
            )
        for (value in accepted) assertEquals(value, Bye("r", "m"), known(bye(value)))
    }

    @Test
    fun aRepeatedKeyKeepsItsLastValue() {
        assertEquals(
            Bye("r", "last"),
            known("""{"type":"bye","reason":"r","message":"first","message":"last"}"""),
        )
        assertEquals(
            Bye("r", "m"),
            known("""{"type":"future","type":"bye","reason":"r","message":"m"}"""),
        )
    }

    @Test
    fun anIntegerIsAnyWholeJsonNumberUpTo2To53Minus1() {
        assertEquals(5L, requestId("5"))
        assertEquals(5L, requestId("5.0"))
        assertEquals(5L, requestId("5e0"))
        assertEquals(5L, requestId("0.5e1"))
        assertEquals(5L, requestId("50E-1"))
        assertEquals(0L, requestId("-0"))
        assertEquals(9_007_199_254_740_991L, requestId("9007199254740991"))
        for (id in
            listOf(
                "9007199254740992",
                "9007199254740993",
                "1e400",
                "1.5",
                "-1",
                "\"5\"",
                "true",
                "null",
                "[5]",
            )) {
            assertInvalid("""{"type":"request","id":$id,"method":"ping"}""")
        }
    }

    @Test
    fun theHelloProtocolIsAnyIntegerNegativeIncluded() {
        assertEquals(-3L, (known(hello(protocol = "-3")) as Hello).protocol)
        assertEquals(2L, (known(hello(protocol = "2.0")) as Hello).protocol)
        assertEquals(
            -9_007_199_254_740_991L,
            (known(hello(protocol = "-9007199254740991")) as Hello).protocol,
        )
        assertInvalid(hello(protocol = "9007199254740992"))
        assertInvalid(hello(protocol = "1.5"))
        assertInvalid(hello(protocol = "\"1\""))
    }

    @Test
    fun lengthsAreCountedInCodePoints() {
        val astral = "\uD83D\uDE00"
        assertEquals(
            listOf(astral.repeat(64)),
            (known(hello(features = "[\"${astral.repeat(64)}\"]")) as Hello).features,
        )
        assertInvalid(hello(features = "[\"${astral.repeat(65)}\"]"))
        assertInvalid(hello(features = "[\"${"a".repeat(65)}\"]"))
        assertEquals(
            astral.repeat(100),
            (known(hello(name = "\"${astral.repeat(100)}\"")) as Hello).app.name,
        )
        assertInvalid(hello(name = "\"${astral.repeat(101)}\""))
    }

    @Test
    fun aLoneSurrogateCountsAsOneCharacter() {
        val features = "[\"" + "\\ud800".repeat(64) + "\"]"
        assertEquals(
            "\uD800".repeat(64),
            (known(hello(features = features)) as Hello).features.single(),
        )
        assertInvalid(hello(features = "[\"" + "\\ud800".repeat(65) + "\"]"))
    }

    @Test
    fun aHelloAnnouncesAtMost256Features() {
        val features = { count: Int -> (1..count).joinToString(",", "[", "]") { "\"f$it\"" } }
        assertEquals(256, (known(hello(features = features(256))) as Hello).features.size)
        assertInvalid(hello(features = features(257)))
    }

    @Test
    fun encodingWritesCompactJsonInAMessageFrame() {
        assertArrayEquals(
            messageFrame("""{"type":"request","id":0,"method":"ping","params":{}}"""),
            encodeMessage(Request(0, "ping", JsonObject(emptyMap()))),
        )
    }

    @Test
    fun eachTypeReadsBackEqualAfterEncoding() {
        val messages =
            listOf(
                Hello(1, listOf("a", "\uD83D\uDE00"), AppInfo(ANDROID_APP_NAME, "1.0 \"beta\"")),
                Request(9_007_199_254_740_991L, "m", JsonObject(mapOf("n" to JsonPrimitive(1.5)))),
                Reply.Success(1, JsonObject(mapOf("s" to JsonPrimitive("\u0001\\")))),
                Reply.Failure(2, ReplyError("future_code", "m")),
                Event("e", JsonObject(emptyMap())),
                Bye("r", "a\uD800b\uDC00c"),
            )
        for (message in messages) {
            val body = encodeMessage(message).copyOfRange(5, encodeMessage(message).size)
            assertEquals(ParsedMessage.Known(message), parseMessage(body))
        }
    }

    @Test
    fun aLoneSurrogateIsWrittenAsAnEscape() {
        val body =
            encodeMessage(Bye("r", "a\uD800b"))
                .copyOfRange(5, encodeMessage(Bye("r", "a\uD800b")).size)
        assertEquals("""{"type":"bye","reason":"r","message":"a\ud800b"}""", body.decodeToString())
    }
}
