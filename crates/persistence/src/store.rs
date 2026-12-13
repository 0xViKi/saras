use crate::migrate;
use rusqlite::{params, Connection, OptionalExtension};
use saras_core::{CoreError, CoreResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};
use ts_rs::TS;

/// Upper bound for a settings or session document, to stop a buggy or
/// hostile front-end from filling the disk through these tables.
const MAX_JSON_BYTES: usize = 1024 * 1024;
/// Upper bound for one recovery buffer. Larger buffers belong to large-file
/// mode, which does not use this table.
const MAX_RECOVERY_BYTES: usize = 64 * 1024 * 1024;
/// Recent entries kept per kind.
const RECENT_LIMIT: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum RecentKind {
    File,
    Folder,
}

impl RecentKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::File => "file",
            Self::Folder => "folder",
        }
    }
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RecentPath {
    pub path: String,
    pub kind: RecentKind,
    #[ts(type = "number")]
    pub last_opened: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct RecoveryEntry {
    pub doc_id: String,
    #[ts(optional)]
    pub path: Option<String>,
    pub content: String,
    /// Editor-defined metadata (encoding, language, saved stamp...).
    #[ts(type = "Record<string, unknown>")]
    pub meta: Value,
    #[serde(default)]
    #[ts(type = "number")]
    pub updated_at: i64,
}

pub struct Store {
    conn: Mutex<Connection>,
}

impl Store {
    /// Open (creating if needed) the database at `path` and migrate it.
    pub fn open(path: &Path) -> CoreResult<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| CoreError::io(dir, e))?;
        }
        let conn = Connection::open(path).map_err(db)?;
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(db)?;
        conn.pragma_update(None, "synchronous", "NORMAL")
            .map_err(db)?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> CoreResult<Self> {
        Self::init(Connection::open_in_memory().map_err(db)?)
    }

    fn init(mut conn: Connection) -> CoreResult<Self> {
        conn.pragma_update(None, "foreign_keys", true).map_err(db)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(db)?;
        migrate::migrate(&mut conn).map_err(db)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn conn(&self) -> CoreResult<MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| CoreError::Internal("database lock poisoned".into()))
    }

    pub fn schema_version(&self) -> CoreResult<usize> {
        self.conn()?
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .map_err(db)
    }

    // ---- settings ---------------------------------------------------------

    pub fn settings(&self, scope: &str) -> CoreResult<Option<Value>> {
        let json: Option<String> = self
            .conn()?
            .query_row("SELECT json FROM settings WHERE scope = ?1", [scope], |r| {
                r.get(0)
            })
            .optional()
            .map_err(db)?;
        json.map(|j| parse_json(&j)).transpose()
    }

    pub fn put_settings(&self, scope: &str, value: &Value) -> CoreResult<()> {
        let json = checked_object(value, MAX_JSON_BYTES, "settings")?;
        self.conn()?
            .execute(
                "INSERT INTO settings (scope, json, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(scope) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at",
                params![scope, json, now_ms()],
            )
            .map_err(db)?;
        Ok(())
    }

    // ---- recent paths -----------------------------------------------------

    pub fn touch_recent(&self, path: &str, kind: RecentKind) -> CoreResult<()> {
        let conn = self.conn()?;
        // Strictly increasing, so two opens in the same millisecond still
        // order correctly.
        let latest: Option<i64> = conn
            .query_row("SELECT MAX(last_opened) FROM recent_paths", [], |r| {
                r.get(0)
            })
            .map_err(db)?;
        let stamp = now_ms().max(latest.map_or(0, |l| l + 1));
        conn.execute(
            "INSERT INTO recent_paths (path, kind, last_opened) VALUES (?1, ?2, ?3)
             ON CONFLICT(path) DO UPDATE SET kind = excluded.kind, last_opened = excluded.last_opened",
            params![path, kind.as_str(), stamp],
        )
        .map_err(db)?;
        conn.execute(
            "DELETE FROM recent_paths WHERE kind = ?1 AND path NOT IN
             (SELECT path FROM recent_paths WHERE kind = ?1 ORDER BY last_opened DESC LIMIT ?2)",
            params![kind.as_str(), RECENT_LIMIT as i64],
        )
        .map_err(db)?;
        Ok(())
    }

    pub fn recent(&self, kind: RecentKind, limit: usize) -> CoreResult<Vec<RecentPath>> {
        let conn = self.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT path, last_opened FROM recent_paths WHERE kind = ?1
                 ORDER BY last_opened DESC LIMIT ?2",
            )
            .map_err(db)?;
        let rows = stmt
            .query_map(
                params![kind.as_str(), i64::try_from(limit).unwrap_or(i64::MAX)],
                |r| {
                    Ok(RecentPath {
                        path: r.get(0)?,
                        kind,
                        last_opened: r.get(1)?,
                    })
                },
            )
            .map_err(db)?;
        rows.collect::<Result<_, _>>().map_err(db)
    }

    pub fn remove_recent(&self, path: &str) -> CoreResult<()> {
        self.conn()?
            .execute("DELETE FROM recent_paths WHERE path = ?1", [path])
            .map_err(db)?;
        Ok(())
    }

    // ---- session ----------------------------------------------------------

    pub fn session(&self) -> CoreResult<Option<Value>> {
        let json: Option<String> = self
            .conn()?
            .query_row("SELECT json FROM session WHERE id = 1", [], |r| r.get(0))
            .optional()
            .map_err(db)?;
        json.map(|j| parse_json(&j)).transpose()
    }

    pub fn save_session(&self, value: &Value) -> CoreResult<()> {
        let json = checked_object(value, MAX_JSON_BYTES, "session")?;
        self.conn()?
            .execute(
                "INSERT INTO session (id, json, updated_at) VALUES (1, ?1, ?2)
                 ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at",
                params![json, now_ms()],
            )
            .map_err(db)?;
        Ok(())
    }

    // ---- recovery ---------------------------------------------------------

    pub fn put_recovery(&self, entry: &RecoveryEntry) -> CoreResult<()> {
        if entry.content.len() > MAX_RECOVERY_BYTES {
            return Err(CoreError::InvalidInput("recovery buffer too large".into()));
        }
        if entry.doc_id.is_empty() || entry.doc_id.len() > 128 {
            return Err(CoreError::InvalidInput("invalid document id".into()));
        }
        let meta = checked_object(&entry.meta, 64 * 1024, "recovery metadata")?;
        self.conn()?
            .execute(
                "INSERT INTO recovery (doc_id, path, content, meta_json, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(doc_id) DO UPDATE SET path = excluded.path, content = excluded.content,
                   meta_json = excluded.meta_json, updated_at = excluded.updated_at",
                params![entry.doc_id, entry.path, entry.content, meta, now_ms()],
            )
            .map_err(db)?;
        Ok(())
    }

    pub fn recovery(&self) -> CoreResult<Vec<RecoveryEntry>> {
        let conn = self.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT doc_id, path, content, meta_json, updated_at FROM recovery
                 ORDER BY updated_at",
            )
            .map_err(db)?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)?,
                ))
            })
            .map_err(db)?;
        let mut out = Vec::new();
        for row in rows {
            let (doc_id, path, content, meta, updated_at) = row.map_err(db)?;
            // A corrupt metadata blob must not lose the content itself.
            let meta = parse_json(&meta).unwrap_or(Value::Object(Default::default()));
            out.push(RecoveryEntry {
                doc_id,
                path,
                content,
                meta,
                updated_at,
            });
        }
        Ok(out)
    }

    pub fn delete_recovery(&self, doc_id: &str) -> CoreResult<()> {
        self.conn()?
            .execute("DELETE FROM recovery WHERE doc_id = ?1", [doc_id])
            .map_err(db)?;
        Ok(())
    }
}

fn db(e: rusqlite::Error) -> CoreError {
    CoreError::Database(e.to_string())
}

fn parse_json(s: &str) -> CoreResult<Value> {
    serde_json::from_str(s).map_err(|e| CoreError::Database(format!("corrupt JSON: {e}")))
}

fn checked_object(value: &Value, limit: usize, what: &str) -> CoreResult<String> {
    if !value.is_object() {
        return Err(CoreError::InvalidInput(format!(
            "{what} must be a JSON object"
        )));
    }
    let json = value.to_string();
    if json.len() > limit {
        return Err(CoreError::InvalidInput(format!(
            "{what} exceeds {limit} bytes"
        )));
    }
    Ok(json)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn migrates_to_latest() {
        let s = Store::open_in_memory().unwrap();
        assert_eq!(s.schema_version().unwrap(), migrate::latest_version());
    }

    #[test]
    fn reopening_a_file_database_keeps_data() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("nested/saras.db");
        Store::open(&p)
            .unwrap()
            .put_settings("global", &json!({"theme": "dark"}))
            .unwrap();
        let s = Store::open(&p).unwrap();
        assert_eq!(s.settings("global").unwrap().unwrap()["theme"], "dark");
    }

    #[test]
    fn settings_must_be_bounded_objects() {
        let s = Store::open_in_memory().unwrap();
        assert!(s.put_settings("global", &json!([1, 2])).is_err());
        let huge = json!({ "x": "y".repeat(MAX_JSON_BYTES) });
        assert!(s.put_settings("global", &huge).is_err());
        assert!(s.settings("missing").unwrap().is_none());
    }

    #[test]
    fn recents_are_ordered_deduplicated_and_capped() {
        let s = Store::open_in_memory().unwrap();
        for i in 0..(RECENT_LIMIT + 5) {
            s.touch_recent(&format!("/f{i}"), RecentKind::File).unwrap();
        }
        s.touch_recent("/f0", RecentKind::File).unwrap();
        s.touch_recent("/ws", RecentKind::Folder).unwrap();
        let files = s.recent(RecentKind::File, 1000).unwrap();
        assert_eq!(files.len(), RECENT_LIMIT);
        assert_eq!(files[0].path, "/f0");
        assert_eq!(s.recent(RecentKind::Folder, 10).unwrap().len(), 1);
        s.remove_recent("/ws").unwrap();
        assert!(s.recent(RecentKind::Folder, 10).unwrap().is_empty());
    }

    #[test]
    fn session_round_trip() {
        let s = Store::open_in_memory().unwrap();
        assert!(s.session().unwrap().is_none());
        s.save_session(&json!({"tabs": ["/a"]})).unwrap();
        s.save_session(&json!({"tabs": ["/b"]})).unwrap();
        assert_eq!(s.session().unwrap().unwrap()["tabs"][0], "/b");
    }

    #[test]
    fn recovery_lifecycle() {
        let s = Store::open_in_memory().unwrap();
        let mut e = RecoveryEntry {
            doc_id: "d1".into(),
            path: None,
            content: "unsaved".into(),
            meta: json!({"language": "rust"}),
            updated_at: 0,
        };
        s.put_recovery(&e).unwrap();
        e.content = "unsaved v2".into();
        s.put_recovery(&e).unwrap();
        let all = s.recovery().unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].content, "unsaved v2");
        s.delete_recovery("d1").unwrap();
        assert!(s.recovery().unwrap().is_empty());
        e.doc_id = String::new();
        assert!(s.put_recovery(&e).is_err());
    }
}
