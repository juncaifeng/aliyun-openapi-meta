use crate::config::ObservabilityConfig;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;
use std::sync::{Mutex, RwLock};
use tokio::sync::broadcast;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CallTiming {
    pub precheck_ms: u64,
    pub serialize_ms: u64,
    pub sign_ms: u64,
    pub network_ms: u64,
    pub network_executed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ErrorCodeCount {
    pub code: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CallRecord {
    #[serde(default)]
    pub timing: Option<CallTiming>,
    pub id: String,
    pub timestamp_ms: i64,
    pub profile: String,
    pub tool_name: String,
    pub product: String,
    pub version: String,
    pub action: String,
    pub region: Option<String>,
    pub arguments: Value,
    pub duration_ms: u64,
    pub success: bool,
    pub http_status: Option<u16>,
    pub error_code: Option<String>,
    pub request_id: Option<String>,
    pub truncated: bool,
    pub response_preview: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CallQuery {
    pub limit: Option<usize>,
    pub offset: Option<usize>,
    pub profile: Option<String>,
    pub tool: Option<String>,
    pub success: Option<String>,
    pub error_code: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HourBucket {
    pub label: String,
    pub success: i64,
    pub error: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatsData {
    pub total_calls: i64,
    pub success_calls: i64,
    pub error_calls: i64,
    pub avg_duration_ms: f64,
    pub hourly: Vec<HourBucket>,
}

pub fn redact_value(v: &Value) -> Value {
    match v {
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (k, val) in map {
                let lk = k.to_ascii_lowercase();
                let sensitive = lk.contains("secret")
                    || lk.contains("password")
                    || lk.contains("token")
                    || lk.contains("accesskey")
                    || lk.contains("access_key")
                    || lk.contains("credential");
                if sensitive && !val.is_null() {
                    out.insert(k.clone(), Value::String("******".into()));
                } else {
                    out.insert(k.clone(), redact_value(val));
                }
            }
            Value::Object(out)
        }
        Value::Array(arr) => Value::Array(arr.iter().map(redact_value).collect()),
        other => other.clone(),
    }
}

fn truncate_str(s: &str, max_bytes: usize) -> String {
    if max_bytes == 0 || s.len() <= max_bytes {
        return s.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n... [预览已截断]", &s[..end])
}

pub struct ObservabilityStore {
    conn: Mutex<Connection>,
    tx: broadcast::Sender<CallRecord>,
    config: RwLock<ObservabilityConfig>,
}

impl ObservabilityStore {
    pub fn new(db_path: &Path, cfg: ObservabilityConfig) -> rusqlite::Result<Self> {
        if let Some(parent) = db_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let conn = Connection::open(db_path)?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS calls (
                 id TEXT PRIMARY KEY,
                 ts INTEGER NOT NULL,
                 profile TEXT NOT NULL,
                 tool TEXT NOT NULL,
                 success INTEGER NOT NULL,
                 duration_ms INTEGER NOT NULL,
                 record_json TEXT NOT NULL
             );
             CREATE INDEX IF NOT EXISTS idx_calls_ts ON calls(ts DESC);",
        )?;
        let (tx, _) = broadcast::channel(512);
        Ok(Self {
            conn: Mutex::new(conn),
            tx,
            config: RwLock::new(cfg),
        })
    }

    pub fn update_config(&self, cfg: ObservabilityConfig) {
        *self.config.write().unwrap_or_else(|e| e.into_inner()) = cfg;
    }

    pub fn subscribe(&self) -> broadcast::Receiver<CallRecord> {
        self.tx.subscribe()
    }

    pub fn record(&self, mut rec: CallRecord) {
        let cfg = self
            .config
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if !cfg.record_response {
            rec.response_preview = None;
        } else if let Some(p) = &rec.response_preview {
            rec.response_preview = Some(truncate_str(p, cfg.response_preview_kb.max(1) * 1024));
        }

        if let Ok(json) = serde_json::to_string(&rec) {
            let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
            let _ = conn.execute(
                "INSERT OR REPLACE INTO calls (id, ts, profile, tool, success, duration_ms, record_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![rec.id, rec.timestamp_ms, rec.profile, rec.tool_name, rec.success as i64, rec.duration_ms as i64, json],
            );
            let _ = conn.execute(
                "DELETE FROM calls WHERE ts < (SELECT ts FROM calls ORDER BY ts DESC LIMIT 1 OFFSET ?1)",
                params![cfg.max_records.max(100) as i64],
            );
        }
        let _ = self.tx.send(rec);
    }

    pub fn query(&self, q: &CallQuery) -> (Vec<CallRecord>, i64) {
        let limit = q.limit.unwrap_or(50).min(500).max(1) as i64;
        let offset = q.offset.unwrap_or(0) as i64;

        let mut conds: Vec<String> = Vec::new();
        let mut params_vec: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

        if let Some(p) = &q.profile {
            if !p.is_empty() && p != "__all__" {
                conds.push(format!("profile = ?{}", params_vec.len() + 1));
                params_vec.push(Box::new(p.clone()));
            }
        }
        if let Some(t) = &q.tool {
            if !t.trim().is_empty() {
                conds.push(format!("tool LIKE ?{}", params_vec.len() + 1));
                params_vec.push(Box::new(format!("%{}%", t.trim())));
            }
        }
        if let Some(ec) = &q.error_code {
            if !ec.trim().is_empty() {
                conds.push(format!("json_extract(record_json, '$.error_code') = ?{}", params_vec.len() + 1));
                params_vec.push(Box::new(ec.trim().to_string()));
            }
        }
        if let Some(s) = &q.success {
            if s == "true" || s == "false" {
                conds.push(format!("success = ?{}", params_vec.len() + 1));
                params_vec.push(Box::new(if s == "true" { 1i64 } else { 0i64 }));
            }
        }

        let where_clause = if conds.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", conds.join(" AND "))
        };

        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let count_sql = format!("SELECT COUNT(*) FROM calls{where_clause}");
        let total: i64 = conn
            .query_row(&count_sql, rusqlite::params_from_iter(params_vec.iter().map(|p| p.as_ref())), |r| r.get(0))
            .unwrap_or(0);

        let sql = format!(
            "SELECT record_json FROM calls{where_clause} ORDER BY ts DESC, rowid DESC LIMIT {} OFFSET {}",
            limit, offset
        );
        let mut stmt = match conn.prepare(&sql) {
            Ok(s) => s,
            Err(_) => return (Vec::new(), total),
        };
        let rows = stmt.query_map(rusqlite::params_from_iter(params_vec.iter().map(|p| p.as_ref())), |r| r.get::<_, String>(0));
        let mut items = Vec::new();
        if let Ok(rows) = rows {
            for r in rows.flatten() {
                if let Ok(rec) = serde_json::from_str::<CallRecord>(&r) {
                    items.push(rec);
                }
            }
        }
        (items, total)
    }

    pub fn error_code_counts(&self, limit: usize) -> Vec<ErrorCodeCount> {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let mut map: std::collections::HashMap<String, i64> = std::collections::HashMap::new();
        if let Ok(mut stmt) = conn.prepare("SELECT record_json FROM calls WHERE success = 0 ORDER BY ts DESC LIMIT 2000") {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for r in rows.flatten() {
                    if let Ok(rec) = serde_json::from_str::<CallRecord>(&r) {
                        let code = rec.error_code.filter(|s| !s.is_empty()).unwrap_or_else(|| {
                            rec.http_status.map(|s| format!("HTTP {s}")).unwrap_or_else(|| "UnknownError".into())
                        });
                        *map.entry(code).or_insert(0) += 1;
                    }
                }
            }
        }
        let mut vec: Vec<ErrorCodeCount> = map.into_iter().map(|(code, count)| ErrorCodeCount { code, count }).collect();
        vec.sort_by(|a, b| b.count.cmp(&a.count).then(a.code.cmp(&b.code)));
        vec.truncate(limit);
        vec
    }

    pub fn stats(&self) -> StatsData {
        let conn = self.conn.lock().unwrap_or_else(|e| e.into_inner());
        let (total, succ, avg): (i64, i64, f64) = conn
            .query_row(
                "SELECT COUNT(*), COALESCE(SUM(CASE WHEN success=1 THEN 1 ELSE 0 END),0), COALESCE(AVG(duration_ms),0) FROM calls",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap_or((0, 0, 0.0));

        let now_ms = chrono::Utc::now().timestamp_millis();
        let day_start = now_ms - 24 * 3600 * 1000;

        let mut buckets: std::collections::HashMap<String, (i64, i64)> = std::collections::HashMap::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT strftime('%Y-%m-%d %H', ts/1000, 'unixepoch', 'localtime') as k, success, COUNT(*) FROM calls WHERE ts >= ?1 GROUP BY k, success",
        ) {
            if let Ok(rows) = stmt.query_map(params![day_start], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?))
            }) {
                for (k, s, cnt) in rows.flatten() {
                    let e = buckets.entry(k).or_insert((0, 0));
                    if s == 1 {
                        e.0 += cnt;
                    } else {
                        e.1 += cnt;
                    }
                }
            }
        }

        let now_local = chrono::Local::now();
        let mut hourly = Vec::with_capacity(24);
        for i in (0..24).rev() {
            let t = now_local - chrono::Duration::hours(i);
            let key = t.format("%Y-%m-%d %H").to_string();
            let label = t.format("%H:00").to_string();
            let (s, e) = buckets.get(&key).copied().unwrap_or((0, 0));
            hourly.push(HourBucket { label, success: s, error: e });
        }

        StatsData {
            total_calls: total,
            success_calls: succ,
            error_calls: total - succ,
            avg_duration_ms: (avg * 10.0).round() / 10.0,
            hourly,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redact_sensitive_fields() {
        let v = serde_json::json!({
            "InstanceId": "i-123",
            "AccessKeySecret": "my-secret",
            "nested": {"Password": "123456", "Token": "abc", "name": "ok"}
        });
        let r = redact_value(&v);
        assert_eq!(r["InstanceId"], "i-123");
        assert_eq!(r["AccessKeySecret"], "******");
        assert_eq!(r["nested"]["Password"], "******");
        assert_eq!(r["nested"]["Token"], "******");
        assert_eq!(r["nested"]["name"], "ok");
    }

    #[test]
    fn sqlite_record_and_query() {
        let tmp = std::env::temp_dir().join(format!("aliyun-srv-test-{}.db", uuid::Uuid::new_v4()));
        let store = ObservabilityStore::new(&tmp, ObservabilityConfig::default()).unwrap();
        for i in 0..5 {
            store.record(CallRecord {
                id: format!("r{i}"),
                timestamp_ms: 1000 + i,
                profile: "default".into(),
                tool_name: if i % 2 == 0 { "ecs_describe".into() } else { "sts_get".into() },
                product: "ecs".into(),
                version: "v1".into(),
                action: "A".into(),
                region: Some("cn-hangzhou".into()),
                arguments: serde_json::json!({}),
                duration_ms: 10 + i as u64,
                success: i % 2 == 0,
                http_status: Some(200),
                error_code: None,
                request_id: None,
                truncated: false,
                response_preview: Some("ok".into()), timing: None,
            });
        }
        let (items, total) = store.query(&CallQuery { limit: None, offset: None, profile: None, tool: None, success: Some("true".into()), error_code: None });
        assert_eq!(total, 3);
        assert_eq!(items.len(), 3);
        let stats = store.stats();
        assert_eq!(stats.total_calls, 5);
        assert_eq!(stats.success_calls, 3);
        drop(store);
        let _ = std::fs::remove_file(tmp);
    }
}