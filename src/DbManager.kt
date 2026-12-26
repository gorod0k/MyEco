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

    suspend fun contactsListTypes(alias: String): JSONObject = withContext(dispatcherFor(alias)) {
        val db = getEntry(alias).db
        val counts = HashMap<String, Int>()
        var totalRows = 0
        var deletedCount = 0
        val splitRe = Regex("[,\\s]+")

        db.rawQuery("SELECT type FROM bab", null).use { cursor ->
            while (cursor.moveToNext()) {
                totalRows++
                val raw = cursor.getString(0) ?: ""
                if (raw.isBlank()) continue
                val tokens = raw.split(splitRe)
                    .map { it.trim().lowercase(Locale.ROOT) }
                    .filter { it.isNotEmpty() }
                    .distinct()
                var hasDel = false
                for (t in tokens) {
                    if (t == "<del>") {
                        hasDel = true
                    } else {
                        counts[t] = (counts[t] ?: 0) + 1
                    }
                }
                if (hasDel) deletedCount++
            }
        }

        val sorted = counts.entries.sortedWith(
            compareByDescending<Map.Entry<String, Int>> { it.value }
                .thenBy { it.key }
        )
        val arr = JSONArray()
        for ((tag, cnt) in sorted) {
            arr.put(JSONObject().put("tag", tag).put("count", cnt))
        }
        JSONObject()
            .put("types", arr)
            .put("totalRows", totalRows)
            .put("deletedCount", deletedCount)
    }

    suspend fun contactsSearch(alias: String, params: JSONObject): JSONObject = withContext(dispatcherFor(alias)) {
        val db = getEntry(alias).db
        val quickQuery = params.optString("quickQuery", "").trim().lowercase(Locale.ROOT)
        val idExpr = params.optString("idExpr", "").trim()
        val nameQ = params.optString("name", "").trim().lowercase(Locale.ROOT)
        val telRaw = params.optString("tel", "").replace(Regex("[^0-9]"), "")
        val telQ = if (telRaw.length == 11 && (telRaw[0] == '7' || telRaw[0] == '8')) telRaw.substring(1) else telRaw
        val siteQ = params.optString("site", "").trim().lowercase(Locale.ROOT)
        val cityQ = params.optString("city", "").trim().lowercase(Locale.ROOT)
        val infoQ = params.optString("info", "").trim().lowercase(Locale.ROOT)
        val showDeleted = params.optBoolean("showDeleted", false)
        val sortMode = params.optString("sort", "id_desc")
        val limit = params.optInt("limit", 50).coerceIn(1, 200)
        val offset = params.optInt("offset", 0).coerceAtLeast(0)

        val reqTypesArr = params.optJSONArray("types")
        val reqTypes = ArrayList<String>()
        if (reqTypesArr != null) {
            for (i in 0 until reqTypesArr.length()) {
                val t = reqTypesArr.optString(i, "").trim().lowercase(Locale.ROOT)
                if (t.isNotEmpty()) reqTypes.add(t)
            }
        }

        val where = StringBuilder(" WHERE 1=1")
        val args = ArrayList<String>()

        if (idExpr.isNotEmpty()) {
            val m = Regex("^(>=|<=|>|<|=)?\\s*(\\d+)$").find(idExpr)
            if (m != null) {
                val op = m.groupValues[1].ifEmpty { "=" }
                where.append(" AND id ").append(op).append(" ?")
                args.add(m.groupValues[2])
            } else {
                val digits = idExpr.replace(Regex("[^0-9]"), "")
                if (digits.isNotEmpty()) {
                    where.append(" AND CAST(id AS TEXT) LIKE ?")
                    args.add("%$digits%")
                }
            }
        }

        if (!showDeleted) {
            where.append(" AND (type IS NULL OR lower(type) NOT LIKE '%<del>%')")
        }

        if (telQ.isNotEmpty()) {
            where.append(" AND tel LIKE ?")
            args.add("%$telQ%")
        }

        val orderBy = when (sortMode) {
            "id_asc" -> "ORDER BY id ASC"
            "upd_desc" -> "ORDER BY upd_at DESC, id DESC"
            else -> "ORDER BY id DESC"
        }

        val sql = "SELECT * FROM bab$where $orderBy"
        val splitRe = Regex("[,\\s]+")
        val rows = JSONArray()
        var totalMatched = 0

        db.rawQuery(sql, args.toTypedArray()).use { cursor ->
            val idxId = cursor.getColumnIndex("id")
            val idxName = cursor.getColumnIndex("name")
            val idxAge = cursor.getColumnIndex("age")
            val idxCity = cursor.getColumnIndex("city")
            val idxMail = cursor.getColumnIndex("mail")
            val idxSite = cursor.getColumnIndex("site")
            val idxType = cursor.getColumnIndex("type")
            val idxInfo = cursor.getColumnIndex("info")
            val idxTel = cursor.getColumnIndex("tel")
            val idxBirth = cursor.getColumnIndex("birth")

            while (cursor.moveToNext()) {
                if (reqTypes.isNotEmpty() && idxType >= 0) {
                    val rawType = cursor.getString(idxType) ?: ""
                    val rowTokens = rawType.split(splitRe)
                        .map { it.trim().lowercase(Locale.ROOT) }
                        .filter { it.isNotEmpty() }
                        .toHashSet()
                    if (!reqTypes.all { rowTokens.contains(it) }) continue
                }

                if (nameQ.isNotEmpty() && idxName >= 0) {
                    val v = (cursor.getString(idxName) ?: "").lowercase(Locale.ROOT)
                    if (!v.contains(nameQ)) continue
                }

                if (siteQ.isNotEmpty() && idxSite >= 0) {
                    val v = (cursor.getString(idxSite) ?: "").lowercase(Locale.ROOT)
                    if (!v.contains(siteQ)) continue
                }

                if (cityQ.isNotEmpty() && idxCity >= 0) {
                    val v = (cursor.getString(idxCity) ?: "").lowercase(Locale.ROOT)
                    if (!v.contains(cityQ)) continue
                }

                if (infoQ.isNotEmpty() && idxInfo >= 0) {
                    val v = (cursor.getString(idxInfo) ?: "").lowercase(Locale.ROOT)
                    if (!v.contains(infoQ)) continue
                }

                if (quickQuery.isNotEmpty()) {
                    val idStr = if (idxId >= 0) cursor.getLong(idxId).toString() else ""
                    val nStr = if (idxName >= 0) (cursor.getString(idxName) ?: "").lowercase(Locale.ROOT) else ""
                    val tStr = if (idxTel >= 0) (cursor.getString(idxTel) ?: "").lowercase(Locale.ROOT) else ""
                    val sStr = if (idxSite >= 0) (cursor.getString(idxSite) ?: "").lowercase(Locale.ROOT) else ""
                    val cStr = if (idxCity >= 0) (cursor.getString(idxCity) ?: "").lowercase(Locale.ROOT) else ""
                    val iStr = if (idxInfo >= 0) (cursor.getString(idxInfo) ?: "").lowercase(Locale.ROOT) else ""
                    val mStr = if (idxMail >= 0) (cursor.getString(idxMail) ?: "").lowercase(Locale.ROOT) else ""
                    val bStr = if (idxBirth >= 0) (cursor.getString(idxBirth) ?: "").lowercase(Locale.ROOT) else ""
                    val aStr = if (idxAge >= 0) (cursor.getString(idxAge) ?: "").lowercase(Locale.ROOT) else ""

                    val quickDigits = quickQuery.replace(Regex("[^0-9]"), "")
                    val telNormQ = if (quickDigits.length == 11 && (quickDigits[0] == '7' || quickDigits[0] == '8')) {
                        quickDigits.substring(1)
                    } else quickDigits

                    val hit = idStr.contains(quickQuery) ||
                        nStr.contains(quickQuery) ||
                        tStr.contains(quickQuery) ||
                        (telNormQ.length >= 4 && tStr.contains(telNormQ)) ||
                        sStr.contains(quickQuery) ||
                        cStr.contains(quickQuery) ||
                        iStr.contains(quickQuery) ||
                        mStr.contains(quickQuery) ||
                        bStr.contains(quickQuery) ||
                        aStr.contains(quickQuery)
                    if (!hit) continue
                }

                if (totalMatched >= offset && rows.length() < limit) {
                    rows.put(cursorRowToJson(cursor))
                }
                totalMatched++
            }
        }

        JSONObject()
            .put("rows", rows)
            .put("total", totalMatched)
    }

    suspend fun contactsFindDuplicates(alias: String, queries: JSONArray): JSONObject = withContext(dispatcherFor(alias)) {
        val db = getEntry(alias).db
        val telIndex = HashMap<String, MutableList<JSONObject>>()
        val siteIndex = HashMap<String, MutableList<JSONObject>>()
        val mailIndex = HashMap<String, MutableList<JSONObject>>()

        fun normPhone10(raw: String): String {
            val d = raw.replace(Regex("[^0-9]"), "")
            return if (d.length == 11 && (d[0] == '7' || d[0] == '8')) d.substring(1) else d
        }

        fun normSiteToken(key: String, rawVal: String): String? {
            var v = rawVal.trim().lowercase(Locale.ROOT)
            if (v.isEmpty()) return null
            v = v.removePrefix("https://").removePrefix("http://").removePrefix("www.").removePrefix("m.")
            v = when (key.lowercase(Locale.ROOT)) {
                "vk" -> v.removePrefix("vk.com/").trimStart('@').trimEnd('/')
                "ig" -> v.removePrefix("instagram.com/").trimStart('@').trimEnd('/')
                "fb" -> v.removePrefix("facebook.com/").trimStart('@').trimEnd('/')
                "tg" -> v.removePrefix("t.me/").removePrefix("tg://user?id=").trimStart('@').trimEnd('/')
                else -> v.trimEnd('/')
            }
            if (v.length < 2) return null
            return "${key.lowercase(Locale.ROOT)}:$v"
        }

        db.rawQuery("SELECT id, name, tel, site, mail, type FROM bab", null).use { cursor ->
            while (cursor.moveToNext()) {
                val id = cursor.getLong(0)
                val name = cursor.getString(1) ?: ""
                val telRaw = cursor.getString(2) ?: ""
                val siteRaw = cursor.getString(3) ?: ""
                val mailRaw = cursor.getString(4) ?: ""
                val type = cursor.getString(5) ?: ""
                val summary = JSONObject()
                    .put("id", id)
                    .put("name", name)
                    .put("tel", telRaw)
                    .put("type", type)

                // Телефоны
                val telItems = try {
                    val arr = JSONArray(telRaw)
                    List(arr.length()) { arr.optString(it, "") }
                } catch (_: Exception) {
                    telRaw.split(Regex("[,;\\s]+"))
                }
                for (t in telItems) {
                    val p10 = normPhone10(t)
                    if (p10.length >= 7) {
                        telIndex.getOrPut(p10) { ArrayList() }.add(summary)
                    }
                }

                // Сайты / соцсети
                try {
                    val sObj = JSONObject(siteRaw)
                    val keys = sObj.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        val v = sObj.opt(k)
                        val vals = when (v) {
                            is JSONArray -> List(v.length()) { v.optString(it, "") }
                            else -> listOf(v?.toString() ?: "")
                        }
                        for (sv in vals) {
                            normSiteToken(k, sv)?.let { tok ->
                                siteIndex.getOrPut(tok) { ArrayList() }.add(summary)
                            }
                        }
                    }
                } catch (_: Exception) {}

                // Почта
                for (m in mailRaw.split(Regex("[,;\\s]+"))) {
                    val cleanM = m.trim().lowercase(Locale.ROOT)
                    if (cleanM.contains("@") && cleanM.length >= 5) {
                        mailIndex.getOrPut(cleanM) { ArrayList() }.add(summary)
                    }
                }
            }
        }

        val matchesOut = JSONArray()
        for (i in 0 until queries.length()) {
            val q = queries.getJSONObject(i)
            val foundById = LinkedHashMap<Long, JSONObject>()

            fun addHit(rowObj: JSONObject, via: String) {
                val id = rowObj.getLong("id")
                val existing = foundById[id]
                if (existing == null) {
                    val copy = JSONObject(rowObj.toString())
                    copy.put("via", JSONArray().put(via))
                    foundById[id] = copy
                } else {
                    val viaArr = existing.getJSONArray("via")
                    var has = false
                    for (k in 0 until viaArr.length()) {
                        if (viaArr.getString(k) == via) { has = true; break }
                    }
                    if (!has) viaArr.put(via)
                }
            }

            q.optJSONArray("tels")?.let { arr ->
                for (j in 0 until arr.length()) {
                    val p10 = normPhone10(arr.getString(j))
                    if (p10.length >= 7) {
                        telIndex[p10]?.forEach { addHit(it, "tel") }
                    }
                }
            }

            q.optJSONObject("site")?.let { sObj ->
                val keys = sObj.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    val arr = sObj.optJSONArray(k) ?: continue
                    for (j in 0 until arr.length()) {
                        normSiteToken(k, arr.getString(j))?.let { tok ->
                            siteIndex[tok]?.forEach { addHit(it, k) }
                        }
                    }
                }
            }

            q.optJSONArray("mails")?.let { arr ->
                for (j in 0 until arr.length()) {
                    val cleanM = arr.getString(j).trim().lowercase(Locale.ROOT)
                    if (cleanM.isNotEmpty()) {
                        mailIndex[cleanM]?.forEach { addHit(it, "mail") }
                    }
                }
            }

            val hitsArr = JSONArray()
            foundById.values.forEach { hitsArr.put(it) }
            matchesOut.put(hitsArr)
        }

        JSONObject().put("matches", matchesOut)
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
