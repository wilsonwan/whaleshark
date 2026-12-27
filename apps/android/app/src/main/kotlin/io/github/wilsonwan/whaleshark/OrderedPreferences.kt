package io.github.wilsonwan.whaleshark

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The preferences file [name], read and changed in the background, in the order of the calls.
 * Without a [context] it holds nothing; without a [scope] it keeps no change.
 */
internal class OrderedPreferences(
    private val name: String,
    private val scope: CoroutineScope?,
    private val context: Context?,
    io: CoroutineDispatcher = Dispatchers.IO,
) {
    private val storage = io.limitedParallelism(1)

    private fun file() = context?.getSharedPreferences(name, Context.MODE_PRIVATE)

    suspend fun <T> read(values: (SharedPreferences) -> T): T? =
        withContext(storage) { file()?.let(values) }

    fun save(change: SharedPreferences.Editor.() -> Unit) {
        scope?.launch(storage) { file()?.edit(action = change) }
    }

    fun saveChecked(result: (Boolean) -> Unit, change: SharedPreferences.Editor.() -> Unit): Job? {
        val owner = scope ?: return null
        return owner.launch(storage) {
            val editor = file()?.edit() ?: return@launch
            editor.change()
            val saved = editor.commit()
            owner.launch { result(saved) }.join()
        }
    }

    /** Returns once the change is stored. */
    suspend fun write(change: SharedPreferences.Editor.() -> Unit) {
        withContext(storage) { file()?.edit(commit = true, action = change) }
    }

    /** Puts the text kept as [from] under [to] instead. Without such a text it changes nothing. */
    fun move(from: String, to: String) {
        scope?.launch(storage) {
            val file = file() ?: return@launch
            val value = file.getString(from, null) ?: return@launch
            file.edit {
                putString(to, value)
                remove(from)
            }
        }
    }
}
