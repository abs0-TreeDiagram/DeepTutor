package org.deeptutor.lite

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import java.io.File

data class Chat(val id: Long, val title: String, val bookId: String)
data class Turn(val id: Long, val role: String, val text: String, val picture: String = "", val state: String = "done", val bookId: String = "")

internal class ChatDatabase(private val context: Context) : SQLiteOpenHelper(context, "chats.db", null, 1) {
    override fun onConfigure(db: SQLiteDatabase) { db.setForeignKeyConstraintsEnabled(true) }
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE chats(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, book TEXT NOT NULL, updated INTEGER)")
        db.execSQL("CREATE TABLE turns(id INTEGER PRIMARY KEY AUTOINCREMENT, chat INTEGER REFERENCES chats(id) ON DELETE CASCADE, role TEXT, text TEXT, picture TEXT, state TEXT, book TEXT NOT NULL DEFAULT '')")
        db.execSQL("CREATE INDEX by_chat ON turns(chat, id)")
    }
    override fun onUpgrade(db: SQLiteDatabase, old: Int, new: Int) = Unit
    fun interrupted() = writableDatabase.execSQL("UPDATE turns SET state='interrupted' WHERE state='streaming'")
    fun history(): List<Chat> = readableDatabase.rawQuery("SELECT id,title,book FROM chats ORDER BY updated DESC,id DESC", null)
        .use { c -> buildList { while (c.moveToNext()) add(Chat(c.getLong(0),c.getString(1),c.getString(2))) } }
    fun transcript(id: Long): List<Turn> = readableDatabase.rawQuery(
        "SELECT id,role,text,picture,state,book FROM turns WHERE chat=? ORDER BY id", arrayOf(id.toString())
    ).use { c -> buildList { while (c.moveToNext()) add(Turn(c.getLong(0),c.getString(1),c.getString(2),c.getString(3),c.getString(4),c.getString(5))) } }
    fun recent(): String = readableDatabase.rawQuery(
        "SELECT role,substr(text,1,1600) FROM turns WHERE state='done' ORDER BY id DESC LIMIT 18",null
    ).use { c -> buildList { while (c.moveToNext()) add(c.getString(0) + " · " + c.getString(1)) }.asReversed().joinToString("\n").takeLast(12000) }

    fun start(chatId: Long, book: String, question: String?, imageFile: String): Pair<Long,Long> {
        val db = writableDatabase
        // Regenerate in memory. Keep the previously saved reply until a full replacement exists.
        if (question == null) {
            val last = transcript(chatId).last()
            check(last.role == "assistant")
            return chatId to last.id
        }
        db.beginTransaction()
        try {
            val now = System.currentTimeMillis()
            val id = if (chatId != 0L) chatId else db.insertOrThrow("chats", null, ContentValues().apply {
                put("title",question.orEmpty().lineSequence().firstOrNull().orEmpty().take(34).ifBlank { "图片提问" })
                put("book",book); put("updated",now)
            })
            db.execSQL("UPDATE chats SET book=?,updated=? WHERE id=?",arrayOf<Any>(book,now,id))
            db.execSQL("INSERT INTO turns(chat,role,text,picture,state,book) VALUES (?,'user',?,?,'done',?)",arrayOf<Any>(id,question,imageFile,book))
            val turnId = db.insertOrThrow("turns", null, ContentValues().apply {
                put("chat",id); put("role","assistant"); put("text",""); put("picture",""); put("state","streaming")
                put("book",book)
            })
            db.setTransactionSuccessful()
            return id to turnId
        } finally { db.endTransaction() }
    }
    fun update(turn: Turn) = writableDatabase.execSQL("UPDATE turns SET text=?,state=?,book=? WHERE id=?",
        arrayOf<Any>(turn.text, turn.state, turn.bookId, turn.id))
    fun erase(id: Long) {
        val rows = transcript(id)
        writableDatabase.delete("chats","id=?",arrayOf(id.toString()))
        rows.filter { it.picture.isNotEmpty() }.forEach { File(context.filesDir, it.picture).delete() }
    }
}

internal fun contextWindow(rows: List<Turn>, budget: Int = 22000): List<Turn> {
    val kept = mutableListOf<Turn>()
    var left = budget
    for (t in rows.asReversed()) {
        if (t.state != "done") continue
        if (kept.isNotEmpty() && t.text.length > left) break
        kept.add(t)
        left -= t.text.length
    }
    return kept.asReversed().dropWhile { it.role != "user" }
}
