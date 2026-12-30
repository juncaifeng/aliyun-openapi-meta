use crate::config::ProfileConfig;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::RwLock;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionInfo {
    pub session_key: String,
    pub profile_id: String,
    pub client_name: String,
    pub client_version: String,
    pub connected_at_ms: i64,
    pub last_seen_ms: i64,
    pub last_synced_version: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryEntry {
    pub id: String,
    pub version: u64,
    pub timestamp_ms: i64,
    pub action: String,
    pub profile_id: Option<String>,
    pub profile_name: Option<String>,
    pub diff_summary: Vec<String>,
    pub profiles_snapshot: Vec<ProfileConfig>,
}

pub struct HistoryStore {
    path: PathBuf,
    items: RwLock<Vec<HistoryEntry>>,
}

impl HistoryStore {
    pub fn new(data_dir: &Path, initial_profiles: &[ProfileConfig], initial_version: u64) -> Self {
        let path = data_dir.join("config_history.json");
        let mut items: Vec<HistoryEntry> = if path.is_file() {
            std::fs::read_to_string(&path)
                .ok()
                .and_then(|t| serde_json::from_str::<Vec<HistoryEntry>>(&t).ok())
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let store = Self {
            path,
            items: RwLock::new(Vec::new()),
        };
        if items.is_empty() {
            items.push(HistoryEntry {
                id: uuid::Uuid::new_v4().to_string(),
                version: initial_version,
                timestamp_ms: chrono::Utc::now().timestamp_millis(),
                action: "baseline".into(),
                profile_id: None,
                profile_name: None,
                diff_summary: vec!["初始配置基线快照".to_string()],
                profiles_snapshot: initial_profiles.to_vec(),
            });
            store.save_items(&items);
        }
        *store.items.write().unwrap_or_else(|e| e.into_inner()) = items;
        store
    }

    fn save_items(&self, items: &[HistoryEntry]) {
        if let Ok(txt) = serde_json::to_string_pretty(items) {
            let _ = std::fs::write(&self.path, txt);
        }
    }

    pub fn list(&self, current_profiles: &[ProfileConfig]) -> Vec<serde_json::Value> {
        let items = self.items.read().unwrap_or_else(|e| e.into_inner());
        items
            .iter()
            .map(|e| {
                let matches_current = match &e.profile_id {
                    Some(pid) => {
                        let a = e.profiles_snapshot.iter().find(|p| &p.id == pid);
                        let b = current_profiles.iter().find(|p| &p.id == pid);
                        match (a, b) {
                            (Some(x), Some(y)) => serde_json::to_string(x).ok() == serde_json::to_string(y).ok(),
                            (None, None) => true,
                            _ => false,
                        }
                    }
                    None => {
                        // 基线 / 全局快照：比对配置档全集是否一致（忽略顺序与第三方密钥掩码差异）
                        let mut ids_a: Vec<&str> = e.profiles_snapshot.iter().map(|p| p.id.as_str()).collect();
                        let mut ids_b: Vec<&str> = current_profiles.iter().map(|p| p.id.as_str()).collect();
                        ids_a.sort();
                        ids_b.sort();
                        if ids_a != ids_b {
                            false
                        } else {
                            e.profiles_snapshot.iter().all(|pa| {
                                current_profiles.iter().find(|pb| pb.id == pa.id).map(|pb| {
                                    let sa = serde_json::to_string(&crate::config::mask_profile_auth(pa)).ok();
                                    let sb = serde_json::to_string(&crate::config::mask_profile_auth(pb)).ok();
                                    sa == sb
                                }).unwrap_or(false)
                            })
                        }
                    }
                };
                let masked_snap: Vec<ProfileConfig> = e.profiles_snapshot.iter().map(crate::config::mask_profile_auth).collect();
                let has_snap = e.profiles_snapshot.iter().any(|p| Some(&p.id) == e.profile_id.as_ref())
                    || (!e.profiles_snapshot.is_empty() && e.profile_id.is_none());
                serde_json::json!({
                    "id": e.id,
                    "version": e.version,
                    "timestamp_ms": e.timestamp_ms,
                    "action": e.action,
                    "profile_id": e.profile_id,
                    "profile_name": e.profile_name,
                    "diff_summary": e.diff_summary,
                    "profiles_snapshot": masked_snap,
                    "has_profile_snapshot": has_snap,
                    "matches_current": matches_current,
                })
            })
            .collect()
    }

    pub fn find_snapshot_profile(&self, history_id: &str, profile_id: &str) -> Result<ProfileConfig, String> {
        let items = self.items.read().unwrap_or_else(|e| e.into_inner());
        let entry = items.iter().find(|e| e.id == history_id).ok_or_else(|| "未找到该审计记录".to_string())?;
        entry
            .profiles_snapshot
            .iter()
            .find(|p| p.id == profile_id)
            .cloned()
            .ok_or_else(|| format!("该历史快照中不包含配置档 '{profile_id}'（不支持单档回滚）"))
    }

    pub fn record(
        &self,
        action: &str,
        profile_id: Option<String>,
        profile_name: Option<String>,
        diff_summary: Vec<String>,
        version: u64,
        snapshot: Vec<ProfileConfig>,
    ) {
        let entry = HistoryEntry {
            id: uuid::Uuid::new_v4().to_string(),
            version,
            timestamp_ms: chrono::Utc::now().timestamp_millis(),
            action: action.to_string(),
            profile_id,
            profile_name,
            diff_summary,
            profiles_snapshot: snapshot,
        };
        let mut guard = self.items.write().unwrap_or_else(|e| e.into_inner());
        guard.insert(0, entry);
        if guard.len() > 50 {
            guard.truncate(50);
        }
        let snapshot_copy = guard.clone();
        drop(guard);
        self.save_items(&snapshot_copy);
    }
}

pub fn action_label(a: &str) -> String {
    match a {
        "save_profile" => "保存配置档",
        "create_profile" => "新建配置档",
        "clone_profile" => "克隆配置档",
        "delete_profile" => "删除配置档",
        "rollback" => "回滚配置",
        "settings" => "安全设置",
        _ => a,
    }
    .to_string()
}

fn summarize_single_profile_diff(old: Option<&ProfileConfig>, new: &ProfileConfig) -> Vec<String> {
    let mut out = Vec::new();
    match old {
        None => out.push(format!("新增配置档「{}」（ID: {}）", new.name, new.id)),
        Some(o) => {
            if o.name != new.name {
                out.push(format!("名称：{} → {}", o.name, new.name));
            }
            if o.enabled != new.enabled {
                out.push(format!("启用状态：{} → {}", if o.enabled { "启用" } else { "停用" }, if new.enabled { "启用" } else { "停用" }));
            }
            if o.readonly != new.readonly {
                out.push(format!("只读安全闸：{} → {}", if o.readonly { "开启" } else { "关闭" }, if new.readonly { "开启" } else { "关闭" }));
            }
            if o.expose_mode != new.expose_mode {
                out.push(format!("工具暴露模式：{} → {}", o.expose_mode, new.expose_mode));
            }
            if o.hybrid_flat_count != new.hybrid_flat_count {
                out.push(format!("平铺上限：{} → {}", o.hybrid_flat_count, new.hybrid_flat_count));
            }
            if o.default_region != new.default_region {
                out.push(format!("默认地域：{} → {}", o.default_region.as_deref().unwrap_or("自动"), new.default_region.as_deref().unwrap_or("自动")));
            }
            if o.credential_id != new.credential_id {
                out.push("绑定凭证发生变化".to_string());
            }
            if o.max_output_kb != new.max_output_kb {
                out.push(format!("单次返回上限：{} KB → {} KB", o.max_output_kb, new.max_output_kb));
            }
            if o.products.len() != new.products.len() {
                out.push(format!("产品规则数量：{} → {}", o.products.len(), new.products.len()));
            } else if serde_json::to_string(&o.products).ok() != serde_json::to_string(&new.products).ok() {
                let changed: Vec<String> = new
                    .products
                    .iter()
                    .filter_map(|np| {
                        let op = o.products.iter().find(|x| x.product == np.product);
                        match op {
                            None => Some(format!("新增产品 {}", np.product)),
                            Some(op) if serde_json::to_string(op).ok() != serde_json::to_string(np).ok() => Some(format!("调整产品 {} 白名单规则", np.product)),
                            _ => None,
                        }
                    })
                    .collect();
                if changed.is_empty() {
                    out.push("产品白名单规则顺序或配置已调整".to_string());
                } else {
                    out.extend(changed);
                }
            }
            if out.is_empty() {
                out.push("配置内容微调（描述等）".to_string());
            }
        }
    }
    out
}

pub fn summarize_profiles_change(old_profiles: &[ProfileConfig], action: &str, target_id: Option<&str>, new_profiles: &[ProfileConfig]) -> Vec<String> {
    if action == "rollback" {
        if let Some(id) = target_id {
            let o = old_profiles.iter().find(|p| p.id == id);
            let n = new_profiles.iter().find(|p| p.id == id);
            if let Some(n) = n {
                let mut d = summarize_single_profile_diff(o, n);
                d.insert(0, "执行配置回滚（版本号向前递增，生成新快照）".to_string());
                return d;
            }
        }
    }
    if action == "delete_profile" {
        if let Some(id) = target_id {
            if let Some(op) = old_profiles.iter().find(|p| p.id == id) {
                return vec![format!("删除配置档「{}」（ID: {}）", op.name, op.id)];
            }
        }
        return vec!["删除配置档".to_string()];
    }
    if let Some(id) = target_id {
        let o = old_profiles.iter().find(|p| p.id == id);
        let n = new_profiles.iter().find(|p| p.id == id);
        if let Some(n) = n {
            return summarize_single_profile_diff(o, n);
        }
    }
    vec!["全局设置或批量配置更新".to_string()]
}