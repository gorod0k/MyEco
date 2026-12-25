package com.myeco.app

import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteStatement
import android.util.Base64
import kotlinx.coroutines.ExecutorCoroutineDispatcher
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

class DbManager {
    companion object {
        val shared = DbManager()
    }
    private class DbEntry(val db: SQLiteDatabase, val path: String)

    private val dispatchers = ConcurrentHashMap<String, ExecutorCoroutineDispatcher>()
    private val dbs = ConcurrentHashMap<String, DbEntry>()

    private fun dispatcherFor(alias: String): ExecutorCoroutineDispatcher {
        require(alias.isNotBlank()) { "Alias is required" }
        return dispatchers.computeIfAbsent(alias) {
            Executors.newSingleThreadExecutor().asCoroutineDispatcher()
        }
    }

    suspend fun ensureOpen(alias: String, path: String) = withContext(dispatcherFor(alias)) {
        require(path.isNotBlank()) { "Path is required" }
        val existing = dbs[alias]
        if (existing != null && existing.db.isOpen) {
            val same = try {
                File(existing.path).canonicalFile == File(path).canonicalFile
            } catch (_: Exception) {
                existing.path == path
            }
            if (same) return@withContext
        }
        openInternal(alias, path)
    }

    private fun openInternal(alias: String, path: String) {
        dbs.remove(alias)?.let { old ->
            if (old.db.isOpen) {
                while (old.db.inTransaction()) old.db.endTransaction()
                old.db.close()
            }
        }
        val file = File(path)
        file.parentFile?.let { if (!it.exists()) it.mkdirs() }

        val db = SQLiteDatabase.openDatabase(
            file.absolutePath,
            null,
            SQLiteDatabase.OPEN_READWRITE or SQLiteDatabase.CREATE_IF_NECESSARY
        )
        db.enableWriteAheadLogging()
        db.execSQL("PRAGMA foreign_keys = ON;")
        dbs[alias] = DbEntry(db, file.absolutePath)
    }

    suspend fun open(alias: String, path: String) = withContext(dispatcherFor(alias)) {
        require(path.isNotBlank()) { "Path is required" }
        dbs.remove(alias)?.let { old ->
            if (old.db.isOpen) {
                while (old.db.inTransaction()) old.db.endTransaction()
                old.db.close()
            }
        }
        val file = File(path)
        file.parentFile?.let { if (!it.exists()) it.mkdirs() }

        val db = SQLiteDatabase.openDatabase(
            file.absolutePath,
            null,
            SQLiteDatabase.OPEN_READWRITE or SQLiteDatabase.CREATE_IF_NECESSARY
        )
        db.enableWriteAheadLogging()
        db.execSQL("PRAGMA foreign_keys = ON;")
        dbs[alias] = DbEntry(db, file.absolutePath)
    }

    suspend fun close(alias: String) = withContext(dispatcherFor(alias)) {
        dbs.remove(alias)?.let { entry ->
            if (entry.db.isOpen) {
                while (entry.db.inTransaction()) entry.db.endTransaction()
                entry.db.close()
            }
        }
    }

    suspend fun rollbackAll() {
        for (alias in dbs.keys.toList()) {
            withContext(dispatcherFor(alias)) {
                dbs[alias]?.db?.let { db ->
                    while (db.isOpen && db.inTransaction()) db.endTransaction()
                }
            }
        }
    }

    fun closeAllSync() {
        dbs.values.forEach { entry ->
            try {
                if (entry.db.isOpen) {
                    while (entry.db.inTransaction()) entry.db.endTransaction()
                    entry.db.close()
                }
            } catch (_: Exception) {}
        }
        dbs.clear()
        dispatchers.values.forEach {
            try { it.close() } catch (_: Exception) {}
        }
        dispatchers.clear()
    }

    private fun getEntry(alias: String): DbEntry {
        return dbs[alias]?.takeIf { it.db.isOpen }
            ?: throw IllegalStateException("Database '$alias' is not open")
    }

    suspend fun begin(alias: String): JSONObject = withContext(dispatcherFor(alias)) {
        val db = getEntry(alias).db
        db.beginTransaction()
        JSONObject().put("inTransaction", db.inTransaction())
    }

    suspend fun commit(alias: String): JSONObject = withContext(dispatcherFor(alias)) {
        val db = getEntry(alias).db
        if (!db.inTransaction()) throw IllegalStateException("No active transaction for '$alias'")
        db.setTransactionSuccessful()
        db.endTransaction()
        JSONObject().put("inTransaction", db.inTransaction())
    }

    suspend fun rollback(alias: String): JSONObject = withContext(dispatcherFor(alias)) {
        val db = getEntry(alias).db
        if (db.inTransaction()) db.endTransaction()
        JSONObject().put("inTransaction", db.inTransaction())
    }

    suspend fun inTransaction(alias: String): JSONObject = withContext(dispatcherFor(alias)) {
        val db = getEntry(alias).db
        JSONObject().put("inTransaction", db.inTransaction())
    }

    suspend fun query(alias: String, sql: String, params: JSONArray?): JSONArray =
        withContext(dispatcherFor(alias)) {
            val db = getEntry(alias).db
            queryInternal(db, sql, params)
        }

    suspend fun searchText(
        alias: String,
        sql: String,
        params: JSONArray?,
        column: String,
        query: String,
        limit: Int,
        offset: Int,
        stripHtml: Boolean
    ): JSONArray = withContext(dispatcherFor(alias)) {
        val db = getEntry(alias).db
        val args = Array(params?.length() ?: 0) { i ->
            if (params!!.isNull(i)) "" else params.get(i).toString()
        }
        val needle = query.lowercase(Locale.ROOT)
        val htmlRegex = if (stripHtml) Regex("<[^>]+>") else null
        val rows = JSONArray()
        var matched = 0

        db.rawQuery(sql, args).use { cursor ->
            val colIdx = cursor.getColumnIndex(column)
            require(colIdx >= 0) { "Column '$column' not found in query result" }
            while (cursor.moveToNext()) {
                val rawText = cursor.getString(colIdx) ?: ""
                val text = if (htmlRegex != null) htmlRegex.replace(rawText, " ") else rawText
                if (text.lowercase(Locale.ROOT).contains(needle)) {
                    if (matched >= offset) {
                        rows.put(cursorRowToJson(cursor))
                        if (rows.length() >= limit) break
                    }
                    matched++
                }
            }
        }
        rows
    }

    suspend fun execute(alias: String, sql: String, params: JSONArray?): JSONObject =
        withContext(dispatcherFor(alias)) {
            val db = getEntry(alias).db
            executeOnDb(db, sql, params)
        }

    suspend fun transaction(alias: String, statements: JSONArray): JSONArray =
        withContext(dispatcherFor(alias)) {
            val db = getEntry(alias).db
            val results = JSONArray()
            db.beginTransaction()
            try {
                for (i in 0 until statements.length()) {
                    val st = statements.getJSONObject(i)
                    results.put(executeOnDb(db, st.getString("sql"), st.optJSONArray("params")))
                }
                db.setTransactionSuccessful()
            } finally {
                db.endTransaction()
            }
            results
        }

    suspend fun backup(alias: String, destPath: String): JSONObject =
        withContext(dispatcherFor(alias)) {
            val entry = getEntry(alias)
            if (entry.db.inTransaction()) {
                throw IllegalStateException("Finish active transaction before backup")
            }
            entry.db.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null).use { it.moveToFirst() }
            val dest = File(destPath)
            dest.parentFile?.let { if (!it.exists()) it.mkdirs() }
            File(entry.path).copyTo(dest, overwrite = true)
            JSONObject()
                .put("ok", true)
                .put("path", dest.absolutePath)
                .put("size", dest.length())
        }

    suspend fun schema(alias: String): JSONObject = withContext(dispatcherFor(alias)) {
        val db = getEntry(alias).db
        val objects = queryInternal(
            db,
            "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
            null
        )
        val tables = JSONObject()
        for (i in 0 until objects.length()) {
            val obj = objects.getJSONObject(i)
            if (obj.optString("type") == "table") {
                val tName = obj.getString("name").replace("\"", "\"\"")
                tables.put(obj.getString("name"), queryInternal(db, "PRAGMA table_info(\"$tName\")", null))
            }
        }
        JSONObject().put("objects", objects).put("columns", tables)
    }

    fun listOpen(): JSONArray {
        val arr = JSONArray()
        dbs.forEach { (alias, entry) ->
            if (entry.db.isOpen) {
                arr.put(
                    JSONObject()
                        .put("alias", alias)
                        .put("path", entry.path)
                        .put("inTransaction", entry.db.inTransaction())
                )
            }
        }
        return arr
    }

    private fun cursorRowToJson(cursor: Cursor): JSONObject {
        val obj = JSONObject()
        val colCount = cursor.columnCount
        for (i in 0 until colCount) {
            val name = cursor.getColumnName(i)
            when (cursor.getType(i)) {
                Cursor.FIELD_TYPE_NULL -> obj.put(name, JSONObject.NULL)
                Cursor.FIELD_TYPE_INTEGER -> obj.put(name, cursor.getLong(i))
                Cursor.FIELD_TYPE_FLOAT -> obj.put(name, cursor.getDouble(i))
                Cursor.FIELD_TYPE_STRING -> obj.put(name, cursor.getString(i))
                Cursor.FIELD_TYPE_BLOB -> obj.put(
                    name,
                    Base64.encodeToString(cursor.getBlob(i), Base64.NO_WRAP)
                )
            }
        }
        return obj
    }

    private fun queryInternal(db: SQLiteDatabase, sql: String, params: JSONArray?): JSONArray {
        val args = Array(params?.length() ?: 0) { i ->
            if (params!!.isNull(i)) "" else params.get(i).toString()
        }
        val rows = JSONArray()
        db.rawQuery(sql, args).use { cursor ->
            while (cursor.moveToNext()) {
                rows.put(cursorRowToJson(cursor))
            }
        }
        return rows
    }

    private fun executeOnDb(db: SQLiteDatabase, sql: String, params: JSONArray?): JSONObject {
        val trimmed = sql.trimStart().uppercase()
        val stmt = db.compileStatement(sql)
        return try {
            bindParams(stmt, params)
            when {
                trimmed.startsWith("INSERT") -> {
                    val rowId = stmt.executeInsert()
                    JSONObject().put("lastInsertRowId", rowId).put("changes", if (rowId >= 0) 1 else 0)
                }
                trimmed.startsWith("UPDATE") || trimmed.startsWith("DELETE") -> {
                    val changes = stmt.executeUpdateDelete()
                    JSONObject().put("changes", changes)
                }
                else -> {
                    stmt.execute()
                    JSONObject().put("ok", true)
                }
            }
        } finally {
            stmt.close()
        }
    }

    private fun bindParams(stmt: SQLiteStatement, params: JSONArray?) {
        if (params == null) return
        for (i in 0 until params.length()) {
            val idx = i + 1
            if (params.isNull(i)) {
                stmt.bindNull(idx)
            } else {
                when (val v = params.get(i)) {
                    is Int -> stmt.bindLong(idx, v.toLong())
                    is Long -> stmt.bindLong(idx, v)
                    is Boolean -> stmt.bindLong(idx, if (v) 1L else 0L)
                    is Double -> stmt.bindDouble(idx, v)
                    is Float -> stmt.bindDouble(idx, v.toDouble())
                    else -> stmt.bindString(idx, v.toString())
                }
            }
        }
    }
}
