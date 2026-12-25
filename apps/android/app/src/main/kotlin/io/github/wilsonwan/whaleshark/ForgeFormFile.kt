package io.github.wilsonwan.whaleshark

import io.github.wilsonwan.whaleshark.forge.ForgeWork
import java.io.File
import java.io.IOException
import java.nio.file.Files
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*

private const val SAVE_PAUSE = 300L

/** What the person wrote in the forms of the forge and has not sent, in one file on this phone. */
internal class ForgeFormFile(folder: () -> File) {
    private val file by lazy { folder().resolve("forge-forms.json") }

    suspend fun load(work: ForgeWork) = work.load(withContext(Dispatchers.IO) { read() })

    /** Saves each change from here on, shortly after it was made. Call it after [load]. */
    suspend fun keep(work: ForgeWork) {
        work.changes.conflate().collect {
            val forms = work.kept()
            withContext(Dispatchers.IO) {
                try {
                    write(forms)
                } catch (_: IOException) {}
            }
            delay(SAVE_PAUSE)
        }
    }

    /** Nothing when the file cannot be read. */
    private fun read(): List<JsonObject> =
        try {
            Json.parseToJsonElement(file.readText()).jsonArray.map { it.jsonObject }
        } catch (_: IOException) {
            emptyList()
        } catch (_: IllegalArgumentException) {
            emptyList()
        }

    private fun write(forms: List<JsonObject>) {
        if (forms.isEmpty()) Files.deleteIfExists(file.toPath())
        else file.writeAtOnce(JsonArray(forms).toString())
    }
}
