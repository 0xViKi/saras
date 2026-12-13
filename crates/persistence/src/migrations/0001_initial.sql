-- Settings documents, one JSON object per scope ('global' or a workspace path).
CREATE TABLE settings (
    scope       TEXT PRIMARY KEY NOT NULL,
    json        TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
);

-- Paths the user has opened. Written only by native code when the user
-- grants access, so this table doubles as the persisted access grant list.
CREATE TABLE recent_paths (
    path         TEXT PRIMARY KEY NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('file', 'folder')),
    last_opened  INTEGER NOT NULL
);
CREATE INDEX recent_paths_by_time ON recent_paths (kind, last_opened DESC);

-- The last window session (open tabs, layout). Single row.
CREATE TABLE session (
    id          INTEGER PRIMARY KEY CHECK (id = 1),
    json        TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
);

-- Unsaved editor buffers, kept so they survive a crash or a quit without
-- saving. Rows are removed as soon as the buffer is saved or discarded.
CREATE TABLE recovery (
    doc_id      TEXT PRIMARY KEY NOT NULL,
    path        TEXT,
    content     TEXT NOT NULL,
    meta_json   TEXT NOT NULL,
    updated_at  INTEGER NOT NULL
);
