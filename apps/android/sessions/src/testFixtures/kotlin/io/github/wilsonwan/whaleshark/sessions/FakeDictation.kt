package io.github.wilsonwan.whaleshark.sessions

import kotlinx.serialization.json.*

class FakeDictation {
    var begin = buildJsonObject {
        put("dictation", "d")
        put("model", "nano")
        put("liveText", true)
    }
    var state = buildJsonObject {
        put("model", "nano")
        put("dictating", false)
        put("cleanUp", false)
        put("device", "auto")
        put("using", JsonNull)
        putJsonObject("engine") { put("state", "ready") }
        putJsonObject("gpu") { put("state", "none") }
        putJsonArray("models") {
            addJsonObject {
                put("id", "nano")
                put("name", "Nano")
                put("languages", "English")
                put("licence", "test")
                put("bytes", 1234)
                put("wordList", true)
                put("liveText", true)
                putJsonObject("download") { put("state", "ready") }
            }
        }
    }
}
