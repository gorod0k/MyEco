export class TagDb {
  constructor(native, dbPath) {
    this.native = native;
    this.dbPath = dbPath;
    this.alias = 'main';
    this.ready = false;
  }

  async init() {
    if (this.ready) return;
    await this.native.call('db.open', { alias: this.alias, path: this.dbPath });
    await this.native.call('db.transaction', {
      alias: this.alias,
      statements: [
        {
          sql: `CREATE TABLE IF NOT EXISTS tags (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE COLLATE NOCASE,
            created_at INTEGER NOT NULL
          )`
        },
        {
          sql: `CREATE TABLE IF NOT EXISTS file_tags (
            file_path TEXT NOT NULL,
            tag_id INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            PRIMARY KEY (file_path, tag_id),
            FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
          )`
        },
        { sql: `CREATE INDEX IF NOT EXISTS idx_file_tags_tag ON file_tags(tag_id)` }
      ]
    });
    this.ready = true;
  }

  async getAllTags() {
    await this.init();
    const res = await this.native.call('db.query', {
      alias: this.alias,
      sql: 'SELECT id, name FROM tags ORDER BY name COLLATE NOCASE ASC'
    });
    return res.rows || [];
  }

  async getTagsForFiles(paths) {
    await this.init();
    const map = new Map();
    if (!paths.length) return map;

    const chunkSize = 300;
    for (let i = 0; i < paths.length; i += chunkSize) {
      const chunk = paths.slice(i, i + chunkSize);
      const placeholders = chunk.map(() => '?').join(',');
      const res = await this.native.call('db.query', {
        alias: this.alias,
        sql: `SELECT ft.file_path, t.id, t.name
              FROM file_tags ft
              JOIN tags t ON t.id = ft.tag_id
              WHERE ft.file_path IN (${placeholders})
              ORDER BY t.name COLLATE NOCASE ASC`,
        params: chunk
      });
      for (const row of res.rows || []) {
        if (!map.has(row.file_path)) map.set(row.file_path, []);
        map.get(row.file_path).push({ id: row.id, name: row.name });
      }
    }
    return map;
  }

  async ensureTag(name) {
    await this.init();
    const clean = name.trim();
    if (!clean) throw new Error('Empty tag');

    const existing = await this.native.call('db.query', {
      alias: this.alias,
      sql: 'SELECT id, name FROM tags WHERE name = ? LIMIT 1',
      params: [clean]
    });
    if (existing.rows && existing.rows.length > 0) return existing.rows[0];

    const ins = await this.native.call('db.execute', {
      alias: this.alias,
      sql: 'INSERT INTO tags (name, created_at) VALUES (?, ?)',
      params: [clean, Date.now()]
    });
    return { id: ins.lastInsertRowId, name: clean };
  }

  async addTagToFiles(paths, tagName) {
    const tag = await this.ensureTag(tagName);
    const now = Date.now();
    const statements = paths.map((p) => ({
      sql: 'INSERT OR IGNORE INTO file_tags (file_path, tag_id, created_at) VALUES (?, ?, ?)',
      params: [p, tag.id, now]
    }));
    await this.native.call('db.transaction', { alias: this.alias, statements });
    return tag;
  }

  async removeTagFromFiles(paths, tagId) {
    await this.init();
    const statements = paths.map((p) => ({
      sql: 'DELETE FROM file_tags WHERE file_path = ? AND tag_id = ?',
      params: [p, tagId]
    }));
    await this.native.call('db.transaction', { alias: this.alias, statements });
  }
}
