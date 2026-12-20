use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};

use crate::models::{
    AnnotationRecord, AppSettings, AppSettingsPatch, DocumentRecord, DocumentSummary,
    MessageAttachment, MessageRecord, NormalizedRect, UsageSummary,
};

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn current_month_start_ms() -> i64 {
    // Compute first day of current UTC month cleanly without pulling heavy chrono dependency
    let secs = (now_ms() / 1000).max(0);
    let days = secs / 86400;
    // Civil date from days since 1970-01-01 (Howard Hinnant algorithm)
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let mut y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as i64;
    if m <= 2 {
        y += 1;
    }
    // Convert (y, m, 1) back to days since 1970-01-01
    let y_adj = y - if m <= 2 { 1 } else { 0 };
    let era2 = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
    let yoe2 = (y_adj - era2 * 400) as u64;
    let mp2 = (if m > 2 { m - 3 } else { m + 9 }) as u64;
    let doy2 = (153 * mp2 + 2) / 5;
    let doe2 = yoe2 * 365 + yoe2 / 4 - yoe2 / 100 + doy2;
    let first_day = era2 * 146097 + doe2 as i64 - 719468;
    first_day * 86400 * 1000
}

pub struct AppStore {
    pub data_dir: PathBuf,
    pub files_dir: PathBuf,
    pub env_path: PathBuf,
    pub fallback_env_path: Option<PathBuf>,
    conn: Mutex<Connection>,
    cached_key: Mutex<Option<String>>,
}

impl AppStore {
    pub fn open(data_dir: PathBuf, fallback_env_path: Option<PathBuf>) -> Result<Self, String> {
        let files_dir = data_dir.join("files");
        fs::create_dir_all(&files_dir).map_err(|e| format!("Failed to create data dir: {e}"))?;

        let db_path = data_dir.join("gemini-reader.db");
        let conn =
            Connection::open(&db_path).map_err(|e| format!("Failed to open SQLite DB: {e}"))?;

        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;
            PRAGMA cache_size = -2000;
            PRAGMA mmap_size = 0;

            CREATE TABLE IF NOT EXISTS documents (
              id TEXT PRIMARY KEY,
              title TEXT NOT NULL,
              type TEXT NOT NULL,
              source_url TEXT,
              file_path TEXT,
              mime_type TEXT NOT NULL,
              file_size INTEGER NOT NULL DEFAULT 0,
              page_count INTEGER,
              content_html TEXT,
              content_text TEXT,
              byline TEXT,
              site_name TEXT,
              excerpt TEXT,
              gemini_file_uri TEXT,
              gemini_file_name TEXT,
              gemini_file_uploaded_at INTEGER,
              created_at INTEGER NOT NULL,
              updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS messages (
              id TEXT PRIMARY KEY,
              document_id TEXT NOT NULL,
              role TEXT NOT NULL,
              content TEXT NOT NULL,
              model TEXT,
              quote TEXT,
              page_number INTEGER,
              attachments_json TEXT,
              prompt_tokens INTEGER NOT NULL DEFAULT 0,
              output_tokens INTEGER NOT NULL DEFAULT 0,
              cached_tokens INTEGER NOT NULL DEFAULT 0,
              created_at INTEGER NOT NULL,
              FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_messages_doc ON messages(document_id, created_at);

            CREATE TABLE IF NOT EXISTS annotations (
              id TEXT PRIMARY KEY,
              document_id TEXT NOT NULL,
              kind TEXT NOT NULL DEFAULT 'highlight',
              quote TEXT NOT NULL,
              note TEXT NOT NULL DEFAULT '',
              color TEXT NOT NULL DEFAULT 'amber',
              page_number INTEGER,
              rects_json TEXT,
              created_at INTEGER NOT NULL,
              FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_annotations_doc ON annotations(document_id, created_at);

            CREATE TABLE IF NOT EXISTS usage_logs (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              document_id TEXT,
              model TEXT NOT NULL,
              action TEXT NOT NULL,
              prompt_tokens INTEGER NOT NULL DEFAULT 0,
              output_tokens INTEGER NOT NULL DEFAULT 0,
              cached_tokens INTEGER NOT NULL DEFAULT 0,
              estimated_cost_usd REAL NOT NULL DEFAULT 0,
              created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS app_settings (
              key TEXT PRIMARY KEY,
              value TEXT NOT NULL
            );
            ",
        )
        .map_err(|e| format!("Failed to initialize DB schema: {e}"))?;

        // Safe migrations for older DBs
        let mut has_kind = false;
        let mut has_rects = false;
        if let Ok(mut stmt) = conn.prepare("PRAGMA table_info(annotations)") {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(1)) {
                for col in rows.flatten() {
                    if col == "kind" {
                        has_kind = true;
                    } else if col == "rects_json" {
                        has_rects = true;
                    }
                }
            }
        }
        if !has_kind {
            let _ = conn.execute(
                "ALTER TABLE annotations ADD COLUMN kind TEXT NOT NULL DEFAULT 'highlight'",
                [],
            );
        }
        if !has_rects {
            let _ = conn.execute("ALTER TABLE annotations ADD COLUMN rects_json TEXT", []);
        }

        let env_path = data_dir.join(".env.local");
        Ok(Self {
            data_dir,
            files_dir,
            env_path,
            fallback_env_path,
            conn: Mutex::new(conn),
            cached_key: Mutex::new(None),
        })
    }

    fn read_key_from_file(path: &Path) -> Option<String> {
        let content = fs::read_to_string(path).ok()?;
        for line in content.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("GEMINI_API_KEY") {
                let rest = rest.trim_start();
                if let Some(val) = rest.strip_prefix('=') {
                    let cleaned = val.trim().trim_matches('"').trim_matches('\'').trim();
                    if !cleaned.is_empty() {
                        return Some(cleaned.to_string());
                    }
                }
            }
        }
        None
    }

    pub fn get_api_key(&self) -> Option<String> {
        if let Ok(guard) = self.cached_key.lock() {
            if let Some(k) = guard.as_ref() {
                if !k.is_empty() {
                    return Some(k.clone());
                }
            }
        }
        if let Ok(env_k) = std::env::var("GEMINI_API_KEY") {
            let trimmed = env_k.trim().to_string();
            if !trimmed.is_empty() {
                if let Ok(mut guard) = self.cached_key.lock() {
                    *guard = Some(trimmed.clone());
                }
                return Some(trimmed);
            }
        }
        if let Some(k) = Self::read_key_from_file(&self.env_path) {
            if let Ok(mut guard) = self.cached_key.lock() {
                *guard = Some(k.clone());
            }
            return Some(k);
        }
        if let Some(fb) = &self.fallback_env_path {
            if let Some(k) = Self::read_key_from_file(fb) {
                if let Ok(mut guard) = self.cached_key.lock() {
                    *guard = Some(k.clone());
                }
                return Some(k);
            }
        }
        None
    }

    pub fn get_masked_api_key(&self) -> Option<String> {
        let key = self.get_api_key()?;
        let chars: Vec<char> = key.chars().collect();
        if chars.len() <= 8 {
            return Some("••••••••".to_string());
        }
        let prefix: String = chars[..4].iter().collect();
        let suffix: String = chars[chars.len() - 4..].iter().collect();
        Some(format!("{prefix}••••{suffix}"))
    }

    pub fn save_api_key(&self, raw_key: &str) -> Result<(), String> {
        let key = raw_key.trim();
        let mut lines: Vec<String> = if self.env_path.exists() {
            fs::read_to_string(&self.env_path)
                .unwrap_or_default()
                .lines()
                .map(|s| s.to_string())
                .collect()
        } else {
            Vec::new()
        };

        let mut replaced = false;
        for line in &mut lines {
            if line.trim_start().starts_with("GEMINI_API_KEY") && line.contains('=') {
                *line = format!("GEMINI_API_KEY={key}");
                replaced = true;
            }
        }
        if !replaced {
            lines.push(format!("GEMINI_API_KEY={key}"));
        }

        fs::write(&self.env_path, format!("{}\n", lines.join("\n")))
            .map_err(|e| format!("Failed to write .env.local: {e}"))?;

        if let Ok(mut guard) = self.cached_key.lock() {
            *guard = Some(key.to_string());
        }
        Ok(())
    }

    pub fn save_local_file(&self, id: &str, ext: &str, bytes: &[u8]) -> Result<String, String> {
        let clean_ext: String = ext
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '.')
            .collect();
        let norm_ext = if clean_ext.is_empty() {
            ".bin".to_string()
        } else if clean_ext.starts_with('.') {
            clean_ext.to_lowercase()
        } else {
            format!(".{}", clean_ext.to_lowercase())
        };
        let file_name = format!("{id}{norm_ext}");
        let abs = self.files_dir.join(&file_name);
        fs::write(&abs, bytes).map_err(|e| format!("Failed to write file: {e}"))?;
        Ok(file_name)
    }

    pub fn resolve_local_file(&self, stored_path: &str) -> Result<PathBuf, String> {
        let base_name = Path::new(stored_path)
            .file_name()
            .ok_or_else(|| "Invalid stored file path".to_string())?;
        let candidate = self.files_dir.join(base_name);
        Ok(candidate)
    }

    pub fn remove_local_file(&self, stored_path: Option<&str>) {
        if let Some(p) = stored_path {
            if let Ok(abs) = self.resolve_local_file(p) {
                let _ = fs::remove_file(abs);
            }
        }
    }

    pub fn list_documents(&self) -> Result<Vec<DocumentSummary>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let mut stmt = conn
            .prepare(
                "SELECT id, title, type, source_url, file_size, page_count, byline, site_name, excerpt, created_at, updated_at
                 FROM documents
                 ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |r| {
                Ok(DocumentSummary {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    doc_type: r.get(2)?,
                    source_url: r.get(3)?,
                    file_size: r.get(4)?,
                    page_count: r.get(5)?,
                    byline: r.get(6)?,
                    site_name: r.get(7)?,
                    excerpt: r.get(8)?,
                    created_at: r.get(9)?,
                    updated_at: r.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?;

        Ok(rows.flatten().collect())
    }

    pub fn get_document(&self, id: &str, slim_for_client: bool) -> Result<Option<DocumentRecord>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.query_row(
            "SELECT id, title, type, source_url, file_path, mime_type, file_size, page_count,
                    content_html, content_text, byline, site_name, excerpt,
                    gemini_file_uri, gemini_file_name, gemini_file_uploaded_at,
                    created_at, updated_at
             FROM documents WHERE id = ?1",
            params![id],
            |r| {
                let doc_type: String = r.get(2)?;
                let raw_text: Option<String> = r.get(9)?;
                let has_cached = Some(raw_text.as_ref().map(|t| !t.is_empty()).unwrap_or(false));
                // Avoid sending large extracted PDF text into React frontend state
                let content_text = if slim_for_client && doc_type == "pdf" {
                    None
                } else {
                    raw_text
                };
                Ok(DocumentRecord {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    doc_type,
                    source_url: r.get(3)?,
                    file_path: r.get(4)?,
                    mime_type: r.get(5)?,
                    file_size: r.get(6)?,
                    page_count: r.get(7)?,
                    content_html: r.get(8)?,
                    content_text,
                    has_cached_text: has_cached,
                    byline: r.get(10)?,
                    site_name: r.get(11)?,
                    excerpt: r.get(12)?,
                    gemini_file_uri: r.get(13)?,
                    gemini_file_name: r.get(14)?,
                    gemini_file_uploaded_at: r.get(15)?,
                    created_at: r.get(16)?,
                    updated_at: r.get(17)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn insert_document(&self, doc: &DocumentRecord) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute(
            "INSERT INTO documents (
              id, title, type, source_url, file_path, mime_type, file_size, page_count,
              content_html, content_text, byline, site_name, excerpt,
              gemini_file_uri, gemini_file_name, gemini_file_uploaded_at,
              created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
            params![
                doc.id,
                doc.title,
                doc.doc_type,
                doc.source_url,
                doc.file_path,
                doc.mime_type,
                doc.file_size,
                doc.page_count,
                doc.content_html,
                doc.content_text,
                doc.byline,
                doc.site_name,
                doc.excerpt,
                doc.gemini_file_uri,
                doc.gemini_file_name,
                doc.gemini_file_uploaded_at,
                doc.created_at,
                doc.updated_at
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_document_gemini_file(
        &self,
        id: &str,
        uri: &str,
        name: &str,
        uploaded_at: i64,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute(
            "UPDATE documents
             SET gemini_file_uri = ?1, gemini_file_name = ?2, gemini_file_uploaded_at = ?3, updated_at = ?4
             WHERE id = ?5",
            params![uri, name, uploaded_at, now_ms(), id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_document_meta(
        &self,
        id: &str,
        title: Option<&str>,
        page_count: Option<i64>,
        content_text: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let now = now_ms();
        if let Some(t) = title {
            conn.execute(
                "UPDATE documents SET title = ?1, updated_at = ?2 WHERE id = ?3",
                params![t, now, id],
            )
            .map_err(|e| e.to_string())?;
        }
        if let Some(pc) = page_count {
            conn.execute(
                "UPDATE documents SET page_count = ?1, updated_at = ?2 WHERE id = ?3",
                params![pc, now, id],
            )
            .map_err(|e| e.to_string())?;
        }
        if let Some(ct) = content_text {
            conn.execute(
                "UPDATE documents SET content_text = ?1, updated_at = ?2 WHERE id = ?3",
                params![ct, now, id],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn delete_document(&self, id: &str) -> Result<Option<DocumentRecord>, String> {
        let existing = self.get_document(id, true)?;
        if existing.is_none() {
            return Ok(None);
        }
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute("DELETE FROM documents WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(existing)
    }

    pub fn list_messages(&self, document_id: &str) -> Result<Vec<MessageRecord>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let mut stmt = conn
            .prepare(
                "SELECT id, document_id, role, content, model, quote, page_number, attachments_json,
                        prompt_tokens, output_tokens, cached_tokens, created_at
                 FROM messages
                 WHERE document_id = ?1
                 ORDER BY created_at ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![document_id], |r| {
                let att_json: Option<String> = r.get(7)?;
                let attachments: Vec<MessageAttachment> = att_json
                    .as_deref()
                    .and_then(|s| serde_json::from_str(s).ok())
                    .unwrap_or_default();
                Ok(MessageRecord {
                    id: r.get(0)?,
                    document_id: r.get(1)?,
                    role: r.get(2)?,
                    content: r.get(3)?,
                    model: r.get(4)?,
                    quote: r.get(5)?,
                    page_number: r.get(6)?,
                    attachments,
                    prompt_tokens: r.get(8)?,
                    output_tokens: r.get(9)?,
                    cached_tokens: r.get(10)?,
                    created_at: r.get(11)?,
                })
            })
            .map_err(|e| e.to_string())?;

        Ok(rows.flatten().collect())
    }

    pub fn insert_message(&self, msg: &MessageRecord) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let att_json = if msg.attachments.is_empty() {
            None
        } else {
            serde_json::to_string(&msg.attachments).ok()
        };
        conn.execute(
            "INSERT INTO messages (
              id, document_id, role, content, model, quote, page_number,
              attachments_json, prompt_tokens, output_tokens, cached_tokens, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                msg.id,
                msg.document_id,
                msg.role,
                msg.content,
                msg.model,
                msg.quote,
                msg.page_number,
                att_json,
                msg.prompt_tokens,
                msg.output_tokens,
                msg.cached_tokens,
                msg.created_at
            ],
        )
        .map_err(|e| e.to_string())?;
        let _ = conn.execute(
            "UPDATE documents SET updated_at = ?1 WHERE id = ?2",
            params![now_ms(), msg.document_id],
        );
        Ok(())
    }

    pub fn clear_messages(&self, document_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute(
            "DELETE FROM messages WHERE document_id = ?1",
            params![document_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_annotations(&self, document_id: &str) -> Result<Vec<AnnotationRecord>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let mut stmt = conn
            .prepare(
                "SELECT id, document_id, kind, quote, note, color, page_number, rects_json, created_at
                 FROM annotations
                 WHERE document_id = ?1
                 ORDER BY created_at DESC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![document_id], |r| {
                let rects_str: Option<String> = r.get(7)?;
                let rects: Vec<NormalizedRect> = rects_str
                    .as_deref()
                    .and_then(|s| serde_json::from_str(s).ok())
                    .unwrap_or_default();
                Ok(AnnotationRecord {
                    id: r.get(0)?,
                    document_id: r.get(1)?,
                    kind: r.get::<_, Option<String>>(2)?.unwrap_or_else(|| "highlight".to_string()),
                    quote: r.get(3)?,
                    note: r.get(4)?,
                    color: r.get(5)?,
                    page_number: r.get(6)?,
                    rects,
                    created_at: r.get(8)?,
                })
            })
            .map_err(|e| e.to_string())?;

        Ok(rows.flatten().collect())
    }

    pub fn insert_annotation(&self, ann: &AnnotationRecord) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let rects_json = if ann.rects.is_empty() {
            None
        } else {
            serde_json::to_string(&ann.rects).ok()
        };
        conn.execute(
            "INSERT INTO annotations (id, document_id, kind, quote, note, color, page_number, rects_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                ann.id,
                ann.document_id,
                ann.kind,
                ann.quote,
                ann.note,
                ann.color,
                ann.page_number,
                rects_json,
                ann.created_at
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_annotation(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute("DELETE FROM annotations WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn log_usage(
        &self,
        document_id: Option<&str>,
        model: &str,
        action: &str,
        prompt_tokens: i64,
        output_tokens: i64,
        cached_tokens: i64,
        estimated_cost_usd: f64,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        conn.execute(
            "INSERT INTO usage_logs (
              document_id, model, action, prompt_tokens, output_tokens, cached_tokens, estimated_cost_usd, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                document_id,
                model,
                action,
                prompt_tokens,
                output_tokens,
                cached_tokens,
                estimated_cost_usd,
                now_ms()
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_app_settings(&self) -> AppSettings {
        let defaults = AppSettings::default();
        let Ok(conn) = self.conn.lock() else {
            return defaults;
        };
        let Ok(mut stmt) = conn.prepare("SELECT key, value FROM app_settings") else {
            return defaults;
        };
        let mut map = HashMap::new();
        if let Ok(rows) = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) {
            for pair in rows.flatten() {
                map.insert(pair.0, pair.1);
            }
        }

        let parse_pos_f64 = |k: &str, fb: f64| -> f64 {
            map.get(k)
                .and_then(|v| v.parse::<f64>().ok())
                .filter(|n| n.is_finite() && *n > 0.0)
                .unwrap_or(fb)
        };

        AppSettings {
            llama_enabled: map
                .get("llamaEnabled")
                .map(|v| v == "true")
                .unwrap_or(defaults.llama_enabled),
            llama_base_url: map
                .get("llamaBaseUrl")
                .cloned()
                .filter(|s| !s.is_empty())
                .unwrap_or(defaults.llama_base_url),
            llama_api_key: map.get("llamaApiKey").cloned().unwrap_or_default(),
            budget_limit_eur: parse_pos_f64("budgetLimitEur", defaults.budget_limit_eur),
            usd_to_eur_rate: parse_pos_f64("usdToEurRate", defaults.usd_to_eur_rate),
        }
    }

    pub fn save_app_settings(&self, patch: AppSettingsPatch) -> Result<AppSettings, String> {
        let current = self.get_app_settings();
        let cleaned_url = patch
            .llama_base_url
            .unwrap_or(current.llama_base_url)
            .trim()
            .trim_end_matches('/')
            .to_string();
        let next = AppSettings {
            llama_enabled: patch.llama_enabled.unwrap_or(current.llama_enabled),
            llama_base_url: if cleaned_url.is_empty() {
                "http://127.0.0.1:8080".to_string()
            } else {
                cleaned_url
            },
            llama_api_key: patch
                .llama_api_key
                .unwrap_or(current.llama_api_key)
                .trim()
                .to_string(),
            budget_limit_eur: patch
                .budget_limit_eur
                .filter(|n| n.is_finite() && *n > 0.0)
                .unwrap_or(current.budget_limit_eur),
            usd_to_eur_rate: patch
                .usd_to_eur_rate
                .filter(|n| n.is_finite() && *n > 0.0)
                .unwrap_or(current.usd_to_eur_rate),
        };

        let conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let pairs = [
            ("llamaEnabled", next.llama_enabled.to_string()),
            ("llamaBaseUrl", next.llama_base_url.clone()),
            ("llamaApiKey", next.llama_api_key.clone()),
            ("budgetLimitEur", next.budget_limit_eur.to_string()),
            ("usdToEurRate", next.usd_to_eur_rate.to_string()),
        ];
        for (k, v) in pairs {
            conn.execute(
                "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![k, v],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(next)
    }

    pub fn get_usage_summary(&self) -> UsageSummary {
        let settings = self.get_app_settings();
        let Ok(conn) = self.conn.lock() else {
            return UsageSummary {
                total_requests: 0,
                total_prompt_tokens: 0,
                total_output_tokens: 0,
                total_cached_tokens: 0,
                estimated_cost_usd: 0.0,
                estimated_cost_eur: 0.0,
                month_requests: 0,
                month_estimated_cost_usd: 0.0,
                month_estimated_cost_eur: 0.0,
                budget_limit_eur: settings.budget_limit_eur,
                budget_exceeded: false,
            };
        };

        let (total_req, total_prompt, total_output, total_cached, total_usd): (i64, i64, i64, i64, f64) =
            conn.query_row(
                "SELECT COUNT(*), COALESCE(SUM(prompt_tokens), 0), COALESCE(SUM(output_tokens), 0),
                        COALESCE(SUM(cached_tokens), 0), COALESCE(SUM(estimated_cost_usd), 0.0)
                 FROM usage_logs",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .unwrap_or((0, 0, 0, 0, 0.0));

        let month_start = current_month_start_ms();
        let (month_req, month_usd): (i64, f64) = conn
            .query_row(
                "SELECT COUNT(*), COALESCE(SUM(estimated_cost_usd), 0.0)
                 FROM usage_logs WHERE created_at >= ?1",
                params![month_start],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or((0, 0.0));

        let total_eur = total_usd * settings.usd_to_eur_rate;
        let month_eur = month_usd * settings.usd_to_eur_rate;

        UsageSummary {
            total_requests: total_req,
            total_prompt_tokens: total_prompt,
            total_output_tokens: total_output,
            total_cached_tokens: total_cached,
            estimated_cost_usd: total_usd,
            estimated_cost_eur: total_eur,
            month_requests: month_req,
            month_estimated_cost_usd: month_usd,
            month_estimated_cost_eur: month_eur,
            budget_limit_eur: settings.budget_limit_eur,
            budget_exceeded: month_eur >= settings.budget_limit_eur,
        }
    }

    pub fn import_bundle_atomic(
        &self,
        doc: &DocumentRecord,
        annotations: &[AnnotationRecord],
        messages: &[MessageRecord],
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned")?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        tx.execute(
            "INSERT INTO documents (
              id, title, type, source_url, file_path, mime_type, file_size, page_count,
              content_html, content_text, byline, site_name, excerpt,
              gemini_file_uri, gemini_file_name, gemini_file_uploaded_at,
              created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
            params![
                doc.id,
                doc.title,
                doc.doc_type,
                doc.source_url,
                doc.file_path,
                doc.mime_type,
                doc.file_size,
                doc.page_count,
                doc.content_html,
                doc.content_text,
                doc.byline,
                doc.site_name,
                doc.excerpt,
                doc.gemini_file_uri,
                doc.gemini_file_name,
                doc.gemini_file_uploaded_at,
                doc.created_at,
                doc.updated_at
            ],
        )
        .map_err(|e| e.to_string())?;

        for ann in annotations {
            let rects_json = if ann.rects.is_empty() {
                None
            } else {
                serde_json::to_string(&ann.rects).ok()
            };
            tx.execute(
                "INSERT INTO annotations (id, document_id, kind, quote, note, color, page_number, rects_json, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    ann.id,
                    ann.document_id,
                    ann.kind,
                    ann.quote,
                    ann.note,
                    ann.color,
                    ann.page_number,
                    rects_json,
                    ann.created_at
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        for msg in messages {
            let att_json = if msg.attachments.is_empty() {
                None
            } else {
                serde_json::to_string(&msg.attachments).ok()
            };
            tx.execute(
                "INSERT INTO messages (
                  id, document_id, role, content, model, quote, page_number,
                  attachments_json, prompt_tokens, output_tokens, cached_tokens, created_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    msg.id,
                    msg.document_id,
                    msg.role,
                    msg.content,
                    msg.model,
                    msg.quote,
                    msg.page_number,
                    att_json,
                    msg.prompt_tokens,
                    msg.output_tokens,
                    msg.cached_tokens,
                    msg.created_at
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }
}
