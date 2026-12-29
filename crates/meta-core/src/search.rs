use serde_json::{Value, json};

#[derive(Debug, Clone)]
pub struct SearchCandidate {
    pub product: String,
    pub product_name_zh: String,
    pub version: String,
    pub api_name: String,
    pub tool_key: String,
    pub description_zh: String,
    pub importance_score: f64,
    pub readonly: bool,
    pub required_params: Vec<String>,
}

/// 领域级中英文同义词别名表（与本地实战验证的检索策略保持一致）
const DOMAIN_SYNONYMS: &[(&str, &[&str])] = &[
    ("容器组", &["containergroup"]),
    ("容器", &["container"]),
    ("实例", &["instance"]),
    ("虚拟机", &["instance"]),
    ("交换机", &["vswitch"]),
    ("安全组", &["securitygroup"]),
    ("磁盘", &["disk"]),
    ("云盘", &["disk"]),
    ("快照", &["snapshot"]),
    ("镜像", &["image"]),
    ("负载均衡", &["loadbalancer", "slb"]),
    ("数据库", &["database", "dbcluster", "dbinstance"]),
    ("标签", &["tag"]),
    ("指标", &["metric"]),
    ("日志", &["log"]),
    ("事件", &["event"]),
    ("网络", &["network", "vpc"]),
    ("网关", &["natgateway", "gateway"]),
    ("弹性网卡", &["eni", "networkinterface"]),
    ("带宽", &["bandwidth"]),
    ("地域", &["region"]),
    ("可用区", &["zone"]),
    ("桶", &["bucket"]),
    ("角色", &["role"]),
    ("权限", &["policy"]),
    ("令牌", &["token"]),
    ("密钥", &["key"]),
    ("证书", &["certificate", "cert"]),
    ("域名", &["domain"]),
    ("文件", &["file"]),
    ("知识库", &["index"]),
    ("提示词", &["prompt"]),
    ("模型", &["model"]),
    ("集群", &["cluster"]),
    ("配置", &["config"]),
];

fn term_alternatives(term: &str) -> Vec<String> {
    let mut out = vec![term.to_string()];
    for (zh, ens) in DOMAIN_SYNONYMS {
        if term == *zh {
            for e in *ens {
                out.push((*e).to_string());
            }
        } else {
            for e in *ens {
                if *e == term.to_ascii_lowercase() {
                    out.push((*zh).to_string());
                }
            }
        }
    }
    out
}

fn match_score(action_l: &str, tool_l: &str, desc_compact: &str, pname_l: &str, pname_zh: &str, term: &str) -> Option<usize> {
    let alts = term_alternatives(term);
    let mut best: Option<usize> = None;
    for a in &alts {
        let al = a.to_ascii_lowercase();
        let sc = if action_l.contains(&al) || tool_l.contains(&al) {
            12
        } else if desc_compact.contains(&al) || pname_zh.contains(a.as_str()) {
            6
        } else if pname_l.contains(&al) {
            2
        } else {
            0
        };
        if sc > 0 {
            best = Some(best.map_or(sc, |b| b.max(sc)));
        }
    }
    best
}

pub fn search_candidates(
    candidates: &[SearchCandidate],
    query: &str,
    product_filter: Option<&str>,
    limit: usize,
    allow_write: bool,
) -> (usize, Vec<Value>) {
    let query = query.trim().to_string();
    let pf = product_filter.map(|p| p.trim().to_ascii_lowercase()).filter(|p| !p.is_empty());

    let mut expanded = query.to_ascii_lowercase();
    for stop in ["查询", "列表", "信息", "详情", "获取", "查看", "接口", "批量", "帮我", "一下", "的", "describe", "list", "get", "query"] {
        expanded = expanded.replace(stop, " ");
    }
    let mut terms: Vec<String> = expanded
        .split_whitespace()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .collect();
    if terms.is_empty() && !query.trim().is_empty() {
        terms.push(query.trim().to_ascii_lowercase());
    }
    let compact_query: String = query.to_ascii_lowercase().chars().filter(|c| !c.is_whitespace()).collect();

    let score_one = |c: &SearchCandidate, relaxed: bool| -> Option<(usize, bool)> {
        if let Some(p) = &pf {
            if c.product.to_ascii_lowercase() != *p && c.product.to_lowercase() != p.to_lowercase() {
                return None;
            }
        }
        if !allow_write && !c.readonly {
            return None;
        }
        if terms.is_empty() && pf.is_some() {
            return Some((1, true));
        }
        let action_l = format!("{} {}", c.api_name, c.tool_key).to_ascii_lowercase();
        let desc_compact: String = c.description_zh.to_ascii_lowercase().chars().filter(|ch| !ch.is_whitespace()).collect();
        let pname_l = c.product.to_ascii_lowercase();
        let mut score = 0usize;
        let mut all_match = true;
        for term in &terms {
            match match_score(&action_l, &action_l, &desc_compact, &pname_l, &c.product_name_zh, term) {
                Some(sc) => score += sc,
                None => all_match = false,
            }
        }
        if !compact_query.is_empty() {
            if action_l.replace(' ', "").contains(&compact_query) {
                score += 40;
                all_match = true;
            } else if desc_compact.contains(&compact_query) {
                score += 20;
            }
        }
        if relaxed {
            if score > 0 { Some((score, false)) } else { None }
        } else if all_match {
            Some((score, true))
        } else {
            None
        }
    };

    let mut scored: Vec<(usize, &SearchCandidate)> = Vec::new();
    for c in candidates {
        if let Some((mut sc, _)) = score_one(c, false) {
            // 官方 importance_score 作为轻微权重参与排序
            sc = sc * 10 + (c.importance_score * 10.0).round() as usize;
            scored.push((sc, c));
        }
    }

    // AND 为 0 且关键词多于 1 个时，自动降级宽松匹配
    if scored.is_empty() && terms.len() > 1 {
        for c in candidates {
            if let Some((sc, _)) = score_one(c, true) {
                let sc2 = sc * 10 + (c.importance_score * 10.0).round() as usize;
                scored.push((sc2, c));
            }
        }
    }

    scored.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.api_name.len().cmp(&b.1.api_name.len()))
            .then_with(|| a.1.api_name.cmp(&b.1.api_name))
    });
    let total = scored.len();
    let lim = limit.clamp(1, 50);
    let items: Vec<Value> = scored
        .into_iter()
        .take(lim)
        .map(|(_, c)| {
            json!({
                "tool_key": c.tool_key,
                "product": c.product,
                "version": c.version,
                "action": c.api_name,
                "readonly": c.readonly,
                "description_zh": c.description_zh,
                "required_params": c.required_params,
                "importance_score": c.importance_score,
            })
        })
        .collect();
    (total, items)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cand(product: &str, pname: &str, name: &str, desc: &str, imp: f64, ro: bool) -> SearchCandidate {
        SearchCandidate {
            product: product.into(),
            product_name_zh: pname.into(),
            version: "2020-01-01".into(),
            api_name: name.into(),
            tool_key: format!("{}_{}", product, name.to_ascii_lowercase()),
            description_zh: desc.into(),
            importance_score: imp,
            readonly: ro,
            required_params: vec![],
        }
    }

    #[test]
    fn chinese_synonym_and_compact_search() {
        let list = vec![
            cand("eci", "弹性容器实例", "DescribeContainerGroups", "查询 ECI 容器组列表信息", 0.8, true),
            cand("eci", "弹性容器实例", "DescribeContainerGroupEvents", "查询容器组事件", 0.3, true),
            cand("ecs", "云服务器ECS", "DescribeSecurityGroups", "查询安全组列表", 0.9, true),
            cand("ecs", "云服务器ECS", "DeleteInstance", "删除实例", 0.5, false),
        ];
        let (total, items) = search_candidates(&list, "ECI 实例", None, 10, true);
        assert!(total >= 1);
        assert_eq!(items[0]["action"], "DescribeContainerGroups", "短接口名应排在子资源前: {items:?}");

        let (_, sg) = search_candidates(&list, "安全组", None, 10, true);
        assert_eq!(sg[0]["action"], "DescribeSecurityGroups");

        // 只读过滤
        let (_, del) = search_candidates(&list, "删除实例", None, 10, false);
        assert!(del.iter().all(|x| x["action"] != "DeleteInstance"));

        // 精确英文名高权重
        let (_, exact) = search_candidates(&list, "DescribeSecurityGroups", None, 10, true);
        assert_eq!(exact[0]["action"], "DescribeSecurityGroups");
    }
}