package com.myeco.app

import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteStatement
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap

class DbManager {
    private val dbs = ConcurrentHashMap<String, SQLiteDatabase>()

    fun open(alias: String, path: String) {
        require(alias.isNotBlank()) { "Alias is required" }
        require(path.isNotBlank()) { "Path is required" }

        dbs[alias]?.let {
            if (it.isOpen) it.close()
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
        dbs[alias] = db
    }

    fun close(alias: String) {
        dbs.remove(alias)?.let {
            if (it.isOpen) it.close()
        }
    }

    fun closeAll() {
        dbs.values.forEach { if (it.isOpen) it.close() }
        dbs.clear()
    }

    private fun getDb(alias: String): SQLiteDatabase {
        return dbs[alias]?.takeIf { it.isOpen }
            ?: throw IllegalStateException("Database '$alias' is not open")
    }

    fun query(alias: String, sql: String, params: JSONArray?): JSONArray {
        val db = getDb(alias)
        val args = Array(params?.length() ?: 0) { i ->
            if (params!!.isNull(i)) "" else params.get(i).toString()
        }
        val rows = JSONArray()
        db.rawQuery(sql, args).use { cursor ->
            val colCount = cursor.columnCount
            while (cursor.moveToNext()) {
                val obj = JSONObject()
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
                rows.put(obj)
            }
        }
        return rows
    }

    fun execute(alias: String, sql: String, params: JSONArray?): JSONObject {
        val db = getDb(alias)
        return executeOnDb(db, sql, params)
    }

    fun transaction(alias: String, statements: JSONArray): JSONArray {
        val db = getDb(alias)
        val results = JSONArray()
        db.beginTransaction()
        try {
            for (i in 0 until statements.length()) {
                val st = statements.getJSONObject(i)
                val sql = st.getString("sql")
                val params = st.optJSONArray("params")
                results.put(executeOnDb(db, sql, params))
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return results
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
