//! Forward-only schema migrations tracked with `PRAGMA user_version`.

use rusqlite::Connection;

/// Ordered migrations. Never edit a released entry; append a new one.
const MIGRATIONS: &[&str] = &[include_str!("migrations/0001_initial.sql")];

pub fn migrate(conn: &mut Connection) -> rusqlite::Result<()> {
    let current: usize = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if current > MIGRATIONS.len() {
        tracing::warn!(
            current,
            known = MIGRATIONS.len(),
            "database is newer than this build"
        );
        return Ok(());
    }
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(current) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", i + 1)?;
        tx.commit()?;
        tracing::info!(version = i + 1, "applied database migration");
    }
    Ok(())
}

#[cfg(test)]
pub fn latest_version() -> usize {
    MIGRATIONS.len()
}
