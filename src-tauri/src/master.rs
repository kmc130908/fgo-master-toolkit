use crate::db::Database;
use crate::models::{
    BuffTag, CharaGraphEntry, ClassBoardBundle, ClassBoardCostItem, ClassBoardData, ClassBoardLine,
    ClassBoardSquare, EquipBondRule, EventBondPreset, EventServantBonus, GachaBannerBundle,
    GachaBannerInfo, MasterCommandCode, MasterData, MasterEquip, MasterItem, MasterQuest,
    MasterServant, MaterialCostItem, MaterialStageCost, NpFormSummary, NpSpecialTarget,
    ServantDetail, ServantFormProfile, ServantNpDetail, ServantPassiveDetail, ServantSkillDetail,
    SkillEffectScaling, StageTraitVariant,
};
use anyhow::Result;
use chrono::Local;
use flate2::read::GzDecoder;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

const TRAIT_NAMES_JSON: &str = include_str!("../data/trait_names.json");
const SVT_TRUE_NAMES_JSON: &str = include_str!("../data/svt_true_names.json");
const QUESTS_CN_JSON: &str = include_str!("../data/quests_cn.json");
const JP_NAMES_JSON: &str = include_str!("../data/jp_names.json");
/// Embedded gzip-compressed CN+JP master snapshot (~1 MB) so first launch works 100% offline without any proxy.
const EMBEDDED_MASTER_SEED: &[u8] = include_bytes!("../data/master_bundle_seed.fgomaster.gz");
/// Exact `updated_at` timestamp of `EMBEDDED_MASTER_SEED` (enforced by unit test to prevent drift).
pub const EMBEDDED_MASTER_SEED_UPDATED_AT: &str = "2027-01-02 11:59:11";
const ATLAS_CN_SERVANTS_URL: &str = "https://api.atlasacademy.io/export/CN/nice_servant.json";
const ATLAS_CN_EQUIPS_URL: &str = "https://api.atlasacademy.io/export/CN/nice_equip.json";
const ATLAS_CN_ITEMS_URL: &str = "https://api.atlasacademy.io/export/CN/nice_item.json";
const ATLAS_CN_COMMAND_CODES_URL: &str =
    "https://api.atlasacademy.io/export/CN/nice_command_code.json";
const ATLAS_CN_ENUMS_URL: &str = "https://api.atlasacademy.io/export/CN/nice_enums.json";
const ATLAS_CN_WARS_URL: &str = "https://api.atlasacademy.io/export/CN/nice_war.json";
const ATLAS_CN_SHOPS_URL: &str = "https://api.atlasacademy.io/export/CN/nice_shop.json";
const ATLAS_JP_SERVANTS_URL: &str = "https://api.atlasacademy.io/export/JP/nice_servant.json";
const ATLAS_JP_EQUIPS_URL: &str = "https://api.atlasacademy.io/export/JP/nice_equip.json";
const ATLAS_CN_BASIC_SERVANTS_URL: &str =
    "https://api.atlasacademy.io/export/CN/basic_servant.json";
const ATLAS_JP_BASIC_SERVANTS_URL: &str =
    "https://api.atlasacademy.io/export/JP/basic_servant.json";
const ATLAS_CN_CLASS_BOARD_URL: &str = "https://api.atlasacademy.io/export/CN/nice_class_board.json";
const ATLAS_JP_CLASS_BOARD_URL: &str = "https://api.atlasacademy.io/export/JP/nice_class_board.json";
const ATLAS_CN_GACHA_URL: &str = "https://api.atlasacademy.io/export/CN/nice_gacha.json";
const ATLAS_JP_GACHA_URL: &str = "https://api.atlasacademy.io/export/JP/nice_gacha.json";
/// Cloud hot-reload JP -> CN proper-name dictionary (falls back silently to embedded `jp_names.json`).
const REMOTE_JP_NAMES_URL: &str =
    "https://raw.githubusercontent.com/kmc130908/fgo-master-toolkit/main/src-tauri/data/jp_names.json";
/// FGO uses 2145888000 (2037-12-31) as a placeholder/disabled timestamp for inactive entries.
const PLACEHOLDER_FUTURE_TS: i64 = 2_100_000_000;

#[derive(Debug, Default, Clone, serde::Serialize, serde::Deserialize)]
struct JpNamesCatalog {
    #[serde(default)]
    servants: HashMap<String, String>,
    #[serde(default)]
    equips: HashMap<String, String>,
    #[serde(default)]
    skills: HashMap<String, String>,
    #[serde(default)]
    nps: HashMap<String, String>,
    #[serde(default)]
    costumes: HashMap<String, String>,
    #[serde(default)]
    gacha_terms: HashMap<String, String>,
    #[serde(default)]
    items: HashMap<String, String>,
}

impl JpNamesCatalog {
    fn merge_from(&mut self, other: JpNamesCatalog) {
        for (k, v) in other.servants {
            if !v.trim().is_empty() {
                self.servants.insert(k, v);
            }
        }
        for (k, v) in other.equips {
            if !v.trim().is_empty() {
                self.equips.insert(k, v);
            }
        }
        for (k, v) in other.skills {
            if !v.trim().is_empty() {
                self.skills.insert(k, v);
            }
        }
        for (k, v) in other.nps {
            if !v.trim().is_empty() {
                self.nps.insert(k, v);
            }
        }
        for (k, v) in other.costumes {
            if !v.trim().is_empty() {
                self.costumes.insert(k, v);
            }
        }
        for (k, v) in other.gacha_terms {
            if !v.trim().is_empty() {
                self.gacha_terms.insert(k, v);
            }
        }
        for (k, v) in other.items {
            if !v.trim().is_empty() {
                self.items.insert(k, v);
            }
        }
    }
}

#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawGift {
    #[serde(default, rename = "type")]
    gift_type: String,
    #[serde(default)]
    object_id: u64,
}

#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawWarQuest {
    #[serde(default)]
    id: u32,
    #[serde(default)]
    opened_at: i64,
    #[serde(default)]
    gifts: Vec<RawGift>,
}

#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawWarSpot {
    #[serde(default)]
    quests: Vec<RawWarQuest>,
}

#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawWar {
    #[serde(default)]
    spots: Vec<RawWarSpot>,
}

#[derive(Debug, Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawShop {
    #[serde(default)]
    shop_type: String,
    #[serde(default)]
    purchase_type: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    opened_at: i64,
    #[serde(default)]
    target_ids: Vec<u64>,
    #[serde(default)]
    gifts: Vec<RawGift>,
}

#[derive(Debug, Clone)]
struct CostumeOpenInfo {
    opened_at: i64,
    label: Option<String>,
}

const MASTER_JSON_PREFIX: &str = "master_cn_v16";

fn legacy_cache_path(app_data_dir: &PathBuf) -> PathBuf {
    app_data_dir.join(format!("{}.json", MASTER_JSON_PREFIX))
}

fn sanitize_revision_filename(revision: &str) -> String {
    let clean: String = revision
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if clean.is_empty() {
        "default".to_string()
    } else {
        clean
    }
}

pub fn revision_cache_path(app_data_dir: &PathBuf, revision: &str) -> PathBuf {
    let safe_rev = sanitize_revision_filename(revision);
    app_data_dir.join(format!("{}_{}.json", MASTER_JSON_PREFIX, safe_rev))
}

fn revision_tmp_path(app_data_dir: &PathBuf, revision: &str) -> PathBuf {
    let safe_rev = sanitize_revision_filename(revision);
    app_data_dir.join(format!(
        "{}_{}.{}.tmp",
        MASTER_JSON_PREFIX,
        safe_rev,
        std::process::id()
    ))
}

pub fn save_master_json(app_data_dir: &PathBuf, data: &MasterData) -> Result<()> {
    std::fs::create_dir_all(app_data_dir)?;
    let path = revision_cache_path(app_data_dir, &data.revision);
    let tmp_path = revision_tmp_path(app_data_dir, &data.revision);
    let serialized = serde_json::to_string(data)?;
    std::fs::write(&tmp_path, serialized)?;
    if let Err(e) = std::fs::rename(&tmp_path, &path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(e.into());
    }
    Ok(())
}

fn cleanup_old_master_json_files(app_data_dir: &PathBuf, active_revision: &str) {
    let active_file = revision_cache_path(app_data_dir, active_revision);
    let Ok(entries) = std::fs::read_dir(app_data_dir) else {
        return;
    };
    let prefix = format!("{}_", MASTER_JSON_PREFIX);
    let legacy = format!("{}.json", MASTER_JSON_PREFIX);
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_file() || p == active_file {
            continue;
        }
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str == legacy || (name_str.starts_with(&prefix) && name_str.ends_with(".json")) {
            let _ = std::fs::remove_file(&p);
        }
    }
}

/// Atomically stage versioned SQLite details, write versioned summary JSON, and switch active revision ONLY if both succeed (R06/R07).
/// On any failure (DB stage, JSON write/rename, OR SQLite activation), cleans up ONLY the failed revision's artifacts and leaves
/// the previous active revision + summary JSON 100% intact for offline cold starts!
pub fn commit_master_update(
    db: &Database,
    app_data_dir: &PathBuf,
    data: &MasterData,
    details: &[ServantDetail],
) -> Result<()> {
    db.stage_servant_details(&data.revision, details)?;
    if let Err(e) = save_master_json(app_data_dir, data) {
        let _ = db.discard_staged_revision(&data.revision);
        return Err(e);
    }
    if let Err(e) = db.activate_master_revision(&data.revision) {
        let _ = db.discard_staged_revision(&data.revision);
        let _ = std::fs::remove_file(revision_cache_path(app_data_dir, &data.revision));
        return Err(e);
    }
    cleanup_old_master_json_files(app_data_dir, &data.revision);
    Ok(())
}

fn load_embedded_quests() -> Vec<MasterQuest> {
    serde_json::from_str(QUESTS_CN_JSON).unwrap_or_default()
}

fn read_master_file(path: &PathBuf) -> Result<Option<MasterData>> {
    if !path.exists() {
        return Ok(None);
    }
    let content = std::fs::read_to_string(path)?;
    let mut data: MasterData = serde_json::from_str(&content)?;
    // Always sync embedded quests so new app releases immediately get cleaned quests_cn.json
    data.quests = load_embedded_quests();
    Ok(Some(data))
}

/// Load the cached MasterData matching a specific active SQLite revision (R07).
/// Falls back to legacy `master_cn_v16.json` if it matches the revision.
pub fn load_cached_master_for_revision(
    app_data_dir: &PathBuf,
    revision: &str,
) -> Result<Option<MasterData>> {
    if !revision.is_empty() {
        let rev_path = revision_cache_path(app_data_dir, revision);
        if let Some(data) = read_master_file(&rev_path)? {
            if data.revision == revision {
                return Ok(Some(data));
            }
        }
    }
    if let Some(legacy) = read_master_file(&legacy_cache_path(app_data_dir))? {
        if revision.is_empty() || legacy.revision == revision {
            return Ok(Some(legacy));
        }
    }
    Ok(None)
}

#[allow(dead_code)]
pub fn load_cached_master(app_data_dir: &PathBuf) -> Result<Option<MasterData>> {
    if let Some(legacy) = read_master_file(&legacy_cache_path(app_data_dir))? {
        return Ok(Some(legacy));
    }
    let prefix = format!("{}_", MASTER_JSON_PREFIX);
    if let Ok(entries) = std::fs::read_dir(app_data_dir) {
        let mut candidates: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let name = entry.file_name();
            let s = name.to_string_lossy();
            if s.starts_with(&prefix) && s.ends_with(".json") {
                let mtime = entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .unwrap_or(std::time::UNIX_EPOCH);
                candidates.push((mtime, p));
            }
        }
        candidates.sort_by(|a, b| b.0.cmp(&a.0));
        for (_, p) in candidates {
            if let Ok(Some(data)) = read_master_file(&p) {
                return Ok(Some(data));
            }
        }
    }
    Ok(None)
}

fn load_trait_names() -> HashMap<String, String> {
    let mut map: HashMap<String, String> =
        serde_json::from_str(TRAIT_NAMES_JSON).unwrap_or_default();
    map.entry("hasCostume".to_string())
        .or_insert_with(|| "持有灵衣".to_string());
    map.entry("livingHuman".to_string())
        .or_insert_with(|| "活在当下的人类".to_string());
    map.entry("havingAnimalsCharacteristics".to_string())
        .or_insert_with(|| "兽科从者".to_string());
    map.entry("mechanical".to_string())
        .or_insert_with(|| "机械".to_string());
    map
}

fn load_true_names() -> HashMap<String, String> {
    serde_json::from_str(SVT_TRUE_NAMES_JSON).unwrap_or_default()
}

fn load_jp_names() -> JpNamesCatalog {
    serde_json::from_str(JP_NAMES_JSON).unwrap_or_default()
}

fn load_jp_names_with_overlay(
    app_data_dir: &Path,
    remote_opt: Option<JpNamesCatalog>,
) -> JpNamesCatalog {
    let mut catalog = load_jp_names();
    let cache_path = app_data_dir.join("jp_names_cache.json");

    if let Ok(cached_str) = fs::read_to_string(&cache_path) {
        if let Ok(cached_cat) = serde_json::from_str::<JpNamesCatalog>(&cached_str) {
            catalog.merge_from(cached_cat);
        }
    }

    if let Some(remote_cat) = remote_opt {
        if let Ok(serialized) = serde_json::to_string_pretty(&remote_cat) {
            let _ = fs::create_dir_all(app_data_dir);
            let _ = fs::write(&cache_path, serialized);
        }
        catalog.merge_from(remote_cat);
    }

    catalog
}

fn extract_bracket_costume_label(shop_name: &str) -> Option<String> {
    let start = shop_name.find('「')?;
    let rest = &shop_name[start + '「'.len_utf8()..];
    let end = rest.find('」')?;
    let inner = rest[..end].trim();
    if inner.is_empty() {
        None
    } else {
        Some(inner.to_string())
    }
}

fn record_costume_open(
    map: &mut HashMap<(u32, u32), CostumeOpenInfo>,
    target_id: u64,
    opened_at: i64,
    label: Option<String>,
) {
    if target_id < 10_000_000 || opened_at <= 0 {
        return;
    }
    let svt_id = (target_id / 100) as u32;
    let costume_id = (target_id % 100) as u32;
    let key = (svt_id, costume_id);
    match map.get_mut(&key) {
        Some(existing) => {
            if opened_at < existing.opened_at {
                existing.opened_at = opened_at;
            }
            if existing.label.is_none() && label.is_some() {
                existing.label = label;
            }
        }
        None => {
            map.insert(key, CostumeOpenInfo { opened_at, label });
        }
    }
}

fn build_open_timestamp_maps(
    wars_opt: Option<Vec<RawWar>>,
    shops_opt: Option<Vec<RawShop>>,
) -> (HashMap<u32, i64>, HashMap<(u32, u32), CostumeOpenInfo>) {
    let mut quest_open_map: HashMap<u32, i64> = HashMap::new();
    let mut costume_open_map: HashMap<(u32, u32), CostumeOpenInfo> = HashMap::new();

    if let Some(wars) = wars_opt {
        for w in wars {
            for sp in w.spots {
                for q in sp.quests {
                    if q.id > 0 && q.opened_at > 0 {
                        quest_open_map
                            .entry(q.id)
                            .and_modify(|prev| {
                                if q.opened_at < *prev {
                                    *prev = q.opened_at;
                                }
                            })
                            .or_insert(q.opened_at);
                    }
                    for g in q.gifts {
                        if g.gift_type == "costumeRelease" {
                            record_costume_open(&mut costume_open_map, g.object_id, q.opened_at, None);
                        }
                    }
                }
            }
        }
    }

    if let Some(shops) = shops_opt {
        for sh in shops {
            let lbl = extract_bracket_costume_label(&sh.name);
            if sh.purchase_type == "costumeRelease" || sh.shop_type == "svtCostume" {
                for tid in &sh.target_ids {
                    record_costume_open(&mut costume_open_map, *tid, sh.opened_at, lbl.clone());
                }
            }
            for g in &sh.gifts {
                if g.gift_type == "costumeRelease" {
                    record_costume_open(&mut costume_open_map, g.object_id, sh.opened_at, lbl.clone());
                }
            }
        }
    }

    (quest_open_map, costume_open_map)
}

fn resolve_costume_id(
    svt_id: u32,
    cid_str: &str,
    costume_meta: Option<&serde_json::Map<String, Value>>,
) -> Option<u32> {
    if let Some(id) = costume_meta
        .and_then(|m| m.get(cid_str))
        .and_then(|c| c.get("id"))
        .and_then(|v| v.as_u64())
        .filter(|&v| v > 0)
    {
        return Some(id as u32);
    }
    let cid_int = cid_str.parse::<u32>().ok()?;
    if cid_int > 0 && cid_int < 100 {
        return Some(cid_int);
    }
    if cid_int >= svt_id + 30 && (cid_int - svt_id) % 10 == 0 {
        return Some(((cid_int - svt_id) / 10) + 8);
    }
    None
}

fn raw_has_costume_trait(raw: &Value) -> bool {
    raw.get("traits")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter().any(|t| {
                let tid = val_u32(t.get("id"));
                let tn = val_str(t.get("name"));
                tn == "hasCostume" || tid == 2780 || tid == 2690
            })
        })
        .unwrap_or(false)
}

fn classify_quest_availability(
    cond_quest_id: u32,
    quest_open_map: &HashMap<u32, i64>,
    now_ts: i64,
) -> (String, Option<i64>) {
    if cond_quest_id > 0 {
        if let Some(&opened_at) = quest_open_map.get(&cond_quest_id) {
            if opened_at > now_ts {
                let open_at = if opened_at < PLACEHOLDER_FUTURE_TS {
                    Some(opened_at)
                } else {
                    None
                };
                return ("cn_upcoming".to_string(), open_at);
            }
        }
    }
    ("cn".to_string(), None)
}

fn val_u32(v: Option<&Value>) -> u32 {
    v.and_then(|x| x.as_u64()).unwrap_or(0) as u32
}

fn val_u64(v: Option<&Value>) -> u64 {
    v.and_then(|x| x.as_u64()).unwrap_or(0)
}

fn val_str(v: Option<&Value>) -> String {
    v.and_then(|x| x.as_str()).unwrap_or("").to_string()
}

fn normalize_card(v: Option<&Value>) -> &'static str {
    if let Some(s) = v.and_then(|x| x.as_str()) {
        match s.to_lowercase().as_str() {
            "arts" | "1" => "arts",
            "buster" | "2" => "buster",
            "quick" | "3" => "quick",
            "extra" | "4" => "extra",
            _ => "arts",
        }
    } else if let Some(n) = v.and_then(|x| x.as_u64()) {
        match n {
            1 => "arts",
            2 => "buster",
            3 => "quick",
            4 => "extra",
            _ => "arts",
        }
    } else {
        "arts"
    }
}

fn format_special_target_label(key: &str, trait_names: &HashMap<String, String>) -> String {
    match key {
        "weakToEnumaElish" => "从者(EA特攻)".to_string(),
        "attributeHuman" => "人之力".to_string(),
        "attributeSky" => "天之力".to_string(),
        "attributeEarth" => "地之力".to_string(),
        "attributeStar" => "星之力".to_string(),
        "attributeBeast" => "兽之力".to_string(),
        "alignmentLawful" => "秩序".to_string(),
        "alignmentChaotic" => "混沌".to_string(),
        "alignmentNeutral" => "中立".to_string(),
        "alignmentGood" => "善".to_string(),
        "alignmentEvil" => "恶".to_string(),
        "alignmentBalanced" => "中庸".to_string(),
        "alignmentMadness" => "狂".to_string(),
        "genderMale" => "男性".to_string(),
        "genderFemale" => "女性".to_string(),
        "buffNegativeEffect" => "弱化状态".to_string(),
        "buffPositiveEffect" => "强化状态".to_string(),
        "buffPoison" => "毒".to_string(),
        "buffBurn" => "灼伤".to_string(),
        "buffCurse" => "诅咒".to_string(),
        "buffCharm" => "魅惑".to_string(),
        "buffStun" => "眩晕".to_string(),
        "buffMentalEffect" => "精神异常".to_string(),
        "buffEvade" => "回避".to_string(),
        "buffInvincible" => "无敌".to_string(),
        "buffGuts" => "毅力".to_string(),
        "buffSureHit" => "必中".to_string(),
        "havingAnimalsCharacteristics" => "兽科".to_string(),
        "servantsWithSkyAttribute" => "天之力从者".to_string(),
        "skyOrEarthServant" => "天地从者".to_string(),
        "threatToHumanity" => "人类威胁".to_string(),
        "livingHuman" => "活在当下的人类".to_string(),
        "divineOrDemonOrUndead" => "神性/恶魔/死灵".to_string(),
        "undeadOrDemon" => "死灵/恶魔".to_string(),
        "saberClassServant" => "剑阶从者".to_string(),
        "demonicBeastServant" => "魔兽型从者".to_string(),
        _ => {
            let raw = trait_names
                .get(key)
                .cloned()
                .unwrap_or_else(|| key.to_string());
            raw.replace("属性:", "")
                .replace("性别:", "")
                .replace("副属性:", "")
                .replace("职阶:", "")
                .trim_start_matches("buff")
                .trim()
                .to_string()
        }
    }
}

fn push_unique_target(
    out: &mut Vec<NpSpecialTarget>,
    seen: &mut HashSet<(String, String)>,
    key: String,
    kind: &str,
    trait_names: &HashMap<String, String>,
) {
    if key.is_empty() || key == "unknown" || key == "canBeInBattle" {
        return;
    }
    let k = (key.clone(), kind.to_string());
    if seen.insert(k) {
        let label = format_special_target_label(&key, trait_names);
        out.push(NpSpecialTarget {
            key,
            label,
            kind: kind.to_string(),
        });
    }
}

fn extract_func_special_targets(
    func: &Value,
    kind_override: Option<&str>,
    trait_id_map: &HashMap<u32, String>,
    trait_names: &HashMap<String, String>,
    out: &mut Vec<NpSpecialTarget>,
    seen: &mut HashSet<(String, String)>,
) {
    let ftype = val_str(func.get("funcType"));

    if matches!(
        ftype.as_str(),
        "damageNpIndividual" | "damageNpIndividualSum" | "damageNpStateIndividualFix"
    ) {
        let kind = kind_override.unwrap_or("np_damage");
        if let Some(s0) = func
            .get("svals")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
        {
            if let Some(tid) = s0.get("Target").and_then(|x| x.as_u64()) {
                if tid > 0 {
                    let key = trait_id_map
                        .get(&(tid as u32))
                        .cloned()
                        .unwrap_or_else(|| format!("trait:{}", tid));
                    push_unique_target(out, seen, key, kind, trait_names);
                }
            }
            if let Some(tlist) = s0.get("TargetList").and_then(|x| x.as_array()) {
                for item in tlist {
                    if let Some(tid) = item.as_u64() {
                        if tid > 0 {
                            let key = trait_id_map
                                .get(&(tid as u32))
                                .cloned()
                                .unwrap_or_else(|| format!("trait:{}", tid));
                            push_unique_target(out, seen, key, kind, trait_names);
                        }
                    }
                }
            }
        }
        if let Some(ftvals) = func.get("functvals").and_then(|v| v.as_array()) {
            for t in ftvals {
                let tn = val_str(t.get("name"));
                if !tn.is_empty() && tn != "unknown" {
                    push_unique_target(out, seen, tn, kind, trait_names);
                }
            }
        }
    }

    if let Some(buffs) = func.get("buffs").and_then(|v| v.as_array()) {
        for b in buffs {
            let bt = val_str(b.get("type"));
            if matches!(
                bt.as_str(),
                "upDamage"
                    | "upDamageSpecial"
                    | "upDamageIndividuality"
                    | "upDamageIndividualityActiveonly"
            ) {
                let kind = kind_override.unwrap_or("np_pre_buff");
                if let Some(ops) = b.get("ckOpIndv").and_then(|v| v.as_array()) {
                    for op in ops {
                        let name = val_str(op.get("name"));
                        let key = if !name.is_empty() && name != "unknown" {
                            name
                        } else if let Some(id) = op.get("id").and_then(|x| x.as_u64()) {
                            trait_id_map
                                .get(&(id as u32))
                                .cloned()
                                .unwrap_or_else(|| format!("trait:{}", id))
                        } else {
                            String::new()
                        };
                        if !key.is_empty() {
                            push_unique_target(out, seen, key, kind, trait_names);
                        }
                    }
                }
            }
        }
    }
}

fn describe_func_scaling_label(func: &Value, trait_names: &HashMap<String, String>) -> Option<(String, &'static str)> {
    let ftype = val_str(func.get("funcType"));
    match ftype.as_str() {
        "gainNp" => return Some(("NP增加".to_string(), "np")),
        "gainStar" => return Some(("获得暴击星".to_string(), "int")),
        "gainHp" => return Some(("HP回复".to_string(), "int")),
        "damageNp" | "damageNpPierce" | "damageNpRare" | "damageNpStateIndividualFix"
        | "damageNpIndividual" | "damageNpIndividualSum" | "damageNpHpratioLow"
        | "damageNpHpratioHigh" | "damageNpAndCheckIndv" => {
            return Some(("宝具倍率".to_string(), "permille"));
        }
        _ => {}
    }
    if let Some(buffs) = func.get("buffs").and_then(|v| v.as_array()) {
        if let Some(b) = buffs.first() {
            let bt = val_str(b.get("type"));
            let lbl: Option<String> = match bt.as_str() {
                "upAtk" => Some("攻击力提升".to_string()),
                "downAtk" => Some("攻击力下降".to_string()),
                "upDefence" => Some("防御力提升".to_string()),
                "downDefence" => Some("防御力下降".to_string()),
                "upNpdamage" => Some("宝具威力提升".to_string()),
                "upCriticaldamage" => Some("暴击威力提升".to_string()),
                "upCriticalrate" => Some("暴击发生率提升".to_string()),
                "upDropnp" => Some("NP获得量提升".to_string()),
                "upStarweight" => Some("暴击星集中度提升".to_string()),
                "upDamage"
                | "upDamageSpecial"
                | "upDamageIndividuality"
                | "upDamageIndividualityActiveonly" => {
                    let targets: Vec<String> = b
                        .get("ckOpIndv")
                        .and_then(|v| v.as_array())
                        .map(|a| {
                            a.iter()
                                .filter_map(|x| x.get("name").and_then(|n| n.as_str()))
                                .map(|k| format_special_target_label(k, trait_names))
                                .collect()
                        })
                        .unwrap_or_default();
                    if targets.is_empty() {
                        Some("特攻状态".to_string())
                    } else {
                        Some(format!("对〔{}〕特攻", targets.join("/")))
                    }
                }
                "upCommandall" => {
                    let ck: Vec<String> = b
                        .get("ckSelfIndv")
                        .and_then(|v| v.as_array())
                        .map(|a| {
                            a.iter()
                                .filter_map(|x| x.get("name").and_then(|n| n.as_str()).map(|s| s.to_string()))
                                .collect()
                        })
                        .unwrap_or_default();
                    let has_b = ck.iter().any(|t| t == "cardBuster");
                    let has_a = ck.iter().any(|t| t == "cardArts");
                    let has_q = ck.iter().any(|t| t == "cardQuick");
                    if has_b && !has_a && !has_q {
                        Some("红卡性能提升".to_string())
                    } else if has_a && !has_b && !has_q {
                        Some("蓝卡性能提升".to_string())
                    } else if has_q && !has_b && !has_a {
                        Some("绿卡性能提升".to_string())
                    } else {
                        Some("指令卡性能提升".to_string())
                    }
                }
                "downDefencecommandall" => {
                    let ck: Vec<String> = b
                        .get("ckOpIndv")
                        .and_then(|v| v.as_array())
                        .map(|a| {
                            a.iter()
                                .filter_map(|x| {
                                    x.get("name")
                                        .and_then(|n| n.as_str())
                                        .map(|s| s.to_string())
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    let has_b = ck.iter().any(|t| t == "cardBuster");
                    let has_a = ck.iter().any(|t| t == "cardArts");
                    let has_q = ck.iter().any(|t| t == "cardQuick");
                    if has_b && !has_a && !has_q {
                        Some("红卡耐性下降".to_string())
                    } else if has_a && !has_b && !has_q {
                        Some("蓝卡耐性下降".to_string())
                    } else if has_q && !has_b && !has_a {
                        Some("绿卡耐性下降".to_string())
                    } else {
                        Some("指令卡耐性下降".to_string())
                    }
                }
                "downCommandall" | "downTolerance" => Some("耐性下降".to_string()),
                "regainNp" => return Some(("每回合NP获得".to_string(), "np")),
                "regainStar" => return Some(("每回合产星".to_string(), "int")),
                "regainHp" => return Some(("每回合HP回复".to_string(), "int")),
                "guts" => return Some(("毅力回复HP".to_string(), "int")),
                "upFuncPower" => Some("宝具威力提升效果倍率增幅".to_string()),
                _ => None,
            };
            if let Some(l) = lbl {
                return Some((l, "permille"));
            }
        }
    }
    None
}

fn format_scaling_value(raw: i64, unit: &str) -> String {
    match unit {
        "np" => {
            let np = (raw as f64) / 100.0;
            if (np - np.round()).abs() < 1e-6 {
                format!("{}%", np.round() as i64)
            } else {
                format!("{:.1}%", np)
            }
        }
        "int" => raw.abs().to_string(),
        _ => format_permille(raw.abs()),
    }
}

fn extract_skill_scalings(
    functions: &[Value],
    trait_names: &HashMap<String, String>,
) -> Vec<SkillEffectScaling> {
    let gain_np_count = functions
        .iter()
        .filter(|f| val_str(f.get("funcType")) == "gainNp")
        .count();
    let mut out = Vec::new();
    for func in functions {
        let Some((mut label, unit)) = describe_func_scaling_label(func, trait_names) else {
            continue;
        };
        if gain_np_count >= 2 && val_str(func.get("funcType")) == "gainNp" {
            let tgt = val_str(func.get("funcTargetType"));
            let prefix = match tgt.as_str() {
                "self" => Some("自身"),
                "ptAll" | "ptFull" | "ptAllIndiv" => Some("全队"),
                "ptOne" => Some("单体"),
                "ptOther" | "ptOtherFull" => Some("除己外"),
                _ => None,
            };
            if let Some(p) = prefix {
                label = format!("{}·{}", p, label);
            }
        }
        let Some(svals) = func.get("svals").and_then(|v| v.as_array()) else {
            continue;
        };
        if svals.is_empty() {
            continue;
        }
        let nums: Vec<i64> = svals
            .iter()
            .take(10)
            .map(|s| {
                s.get("Value")
                    .and_then(|x| x.as_i64())
                    .or_else(|| s.get("RateCount").and_then(|x| x.as_i64()))
                    .unwrap_or(0)
            })
            .collect();
        if nums.iter().all(|&x| x == 0) {
            continue;
        }
        let all_same = nums.iter().all(|&x| x == nums[0]);
        let values = if all_same {
            vec![format_scaling_value(nums[0], unit)]
        } else {
            nums.iter().map(|&x| format_scaling_value(x, unit)).collect()
        };
        out.push(SkillEffectScaling { label, values });
    }
    out
}

fn extract_np_oc_scalings(
    functions: &[Value],
    trait_names: &HashMap<String, String>,
) -> Vec<SkillEffectScaling> {
    let mut out = Vec::new();
    for func in functions {
        let ftype = val_str(func.get("funcType"));
        let is_dmg = ftype.starts_with("damageNp");
        if is_dmg {
            // Check special damage Correction scaling (OC1..OC5 or Lv1..Lv5)
            if matches!(
                ftype.as_str(),
                "damageNpIndividual" | "damageNpIndividualSum" | "damageNpStateIndividualFix"
            ) {
                let oc_corrs = extract_np_special_oc_values(func);
                if !oc_corrs.is_empty() && oc_corrs.iter().any(|&v| v > 0) {
                    let all_same = oc_corrs.iter().all(|&x| x == oc_corrs[0]);
                    let values = if all_same {
                        vec![format_permille(oc_corrs[0] as i64)]
                    } else {
                        oc_corrs
                            .iter()
                            .map(|&v| format_permille(v as i64))
                            .collect()
                    };
                    out.push(SkillEffectScaling {
                        label: "宝具特攻倍率(OC)".to_string(),
                        values,
                    });
                }
            }
            continue;
        }
        let Some((label, unit)) = describe_func_scaling_label(func, trait_names) else {
            continue;
        };
        // Check OC1..OC5 via svals[0], svals2[0], svals3[0], svals4[0], svals5[0]
        let oc_keys = ["svals", "svals2", "svals3", "svals4", "svals5"];
        let mut oc_nums: Vec<i64> = Vec::new();
        for k in oc_keys {
            if let Some(v) = func
                .get(k)
                .and_then(|x| x.as_array())
                .and_then(|a| a.first())
                .and_then(|s| s.get("Value").and_then(|n| n.as_i64()))
            {
                oc_nums.push(v);
            }
        }
        if oc_nums.is_empty() || oc_nums.iter().all(|&x| x == 0) {
            continue;
        }
        let all_same = oc_nums.iter().all(|&x| x == oc_nums[0]);
        let values = if all_same {
            vec![format_scaling_value(oc_nums[0], unit)]
        } else {
            oc_nums
                .iter()
                .map(|&x| format_scaling_value(x, unit))
                .collect()
        };
        out.push(SkillEffectScaling { label, values });
    }
    out
}

fn extract_np_special_oc_values(func: &Value) -> Vec<u32> {
    let oc_keys = ["svals", "svals2", "svals3", "svals4", "svals5"];
    let mut oc_vals: Vec<u32> = Vec::new();
    for k in oc_keys {
        if let Some(c) = func
            .get(k)
            .and_then(|x| x.as_array())
            .and_then(|a| a.first())
            .and_then(|s| s.get("Correction").and_then(|n| n.as_u64()))
        {
            if c > 0 {
                oc_vals.push(c as u32);
            }
        }
    }
    // Some NPs (like Archetype: Earth) scale special attack Correction with NP Lv (svals[0..5]) instead of OC
    if let Some(svals) = func.get("svals").and_then(|x| x.as_array()) {
        let lv_vals: Vec<u32> = svals
            .iter()
            .take(5)
            .filter_map(|s| s.get("Correction").and_then(|n| n.as_u64()).map(|n| n as u32))
            .filter(|&c| c > 0)
            .collect();
        let oc_varies = oc_vals.len() >= 2 && oc_vals.iter().any(|&v| v != oc_vals[0]);
        let lv_varies = lv_vals.len() >= 2 && lv_vals.iter().any(|&v| v != lv_vals[0]);
        if !oc_varies && lv_varies {
            return lv_vals;
        }
    }
    oc_vals
}

fn parse_single_np_detail(
    np: &Value,
    trait_id_map: &HashMap<u32, String>,
    trait_names: &HashMap<String, String>,
    availability: String,
    cond_quest_id: u32,
    open_at: Option<i64>,
) -> ServantNpDetail {
    let id = val_u32(np.get("id"));
    let num = val_u32(np.get("num"));
    let priority = val_u32(np.get("priority"));
    let strength_status = val_u32(np.get("strengthStatus"));
    let name = val_str(np.get("name"));
    let ruby = val_str(np.get("ruby"));
    let rank = val_str(np.get("rank"));
    let np_type = val_str(np.get("type"));
    let detail = val_str(np.get("detail"));
    let card = normalize_card(np.get("card")).to_string();
    let hits = np
        .get("npDistribution")
        .and_then(|v| v.as_array())
        .map(|a| a.len() as u32)
        .unwrap_or(0);

    let mut target_type = "support".to_string();
    let mut np_damage_values: Vec<u32> = Vec::new();
    let mut special_oc_values: Vec<u32> = Vec::new();
    let mut special_targets: Vec<NpSpecialTarget> = Vec::new();
    let mut seen_targets: HashSet<(String, String)> = HashSet::new();
    let mut oc_scalings: Vec<SkillEffectScaling> = Vec::new();

    if let Some(fns) = np.get("functions").and_then(|v| v.as_array()) {
        for f in fns {
            let ft = val_str(f.get("funcType"));
            if ft.starts_with("damageNp") {
                let tgt = val_str(f.get("funcTargetType"));
                target_type = match tgt.as_str() {
                    "enemyAll" | "enemyFull" | "enemyAllIndiv" => "aoe".to_string(),
                    _ => "single".to_string(),
                };
                if let Some(svals) = f.get("svals").and_then(|v| v.as_array()) {
                    let vals: Vec<u32> = svals
                        .iter()
                        .take(5)
                        .filter_map(|s| s.get("Value").and_then(|n| n.as_u64()).map(|n| n as u32))
                        .collect();
                    if !vals.is_empty() {
                        np_damage_values = vals;
                    }
                }
                let oc = extract_np_special_oc_values(f);
                if !oc.is_empty() {
                    special_oc_values = oc;
                }
            }
            extract_func_special_targets(
                f,
                None,
                trait_id_map,
                trait_names,
                &mut special_targets,
                &mut seen_targets,
            );
        }
        oc_scalings = extract_np_oc_scalings(fns, trait_names);
    }

    let is_strengthened = strength_status >= 2 || detail.contains('▲');
    let is_switchable = num >= 90;

    ServantNpDetail {
        id,
        num,
        priority,
        is_strengthened,
        is_switchable,
        name,
        ruby,
        rank,
        np_type,
        card,
        target_type,
        hits,
        detail,
        special_targets,
        np_damage_values,
        special_oc_values,
        oc_scalings,
        availability,
        cond_quest_id,
        open_at,
    }
}

fn select_best_np_forms(details: &[ServantNpDetail]) -> Vec<NpFormSummary> {
    let mut best_by_form: HashMap<(String, String), (usize, ServantNpDetail)> = HashMap::new();
    for (idx, d) in details.iter().enumerate() {
        let key = (d.card.clone(), d.target_type.clone());
        let dmg_score = d.np_damage_values.first().copied().unwrap_or(0);
        match best_by_form.get(&key) {
            Some((_, prev)) => {
                let prev_dmg = prev.np_damage_values.first().copied().unwrap_or(0);
                let replace = (d.priority > prev.priority)
                    || (d.priority == prev.priority && d.is_strengthened && !prev.is_strengthened)
                    || (d.priority == prev.priority
                        && d.is_strengthened == prev.is_strengthened
                        && dmg_score > prev_dmg)
                    || (d.priority == prev.priority
                        && d.is_strengthened == prev.is_strengthened
                        && dmg_score == prev_dmg
                        && d.id > prev.id);
                if replace {
                    best_by_form.insert(key, (idx, d.clone()));
                }
            }
            None => {
                best_by_form.insert(key, (idx, d.clone()));
            }
        }
    }

    let mut chosen: Vec<(usize, ServantNpDetail)> = best_by_form.into_values().collect();
    chosen.sort_by_key(|(idx, d)| (if d.is_switchable { 1 } else { 0 }, *idx));

    chosen
        .into_iter()
        .enumerate()
        .map(|(i, (_, d))| NpFormSummary {
            id: d.id,
            name: d.name,
            card: d.card,
            target_type: d.target_type,
            is_switchable: d.is_switchable || i > 0,
            is_strengthened: d.is_strengthened,
            special_targets: d.special_targets,
            np_damage_values: d.np_damage_values,
            special_oc_values: d.special_oc_values,
        })
        .collect()
}

fn parse_servant_nps_with_availability(
    raw: &Value,
    trait_id_map: &HashMap<u32, String>,
    trait_names: &HashMap<String, String>,
    quest_open_map: &HashMap<u32, i64>,
    now_ts: i64,
    forced_availability: Option<&str>,
) -> (Vec<NpFormSummary>, Vec<ServantNpDetail>, bool) {
    let Some(nps) = raw.get("noblePhantasms").and_then(|v| v.as_array()) else {
        return (vec![], vec![], false);
    };

    let mut all_details: Vec<ServantNpDetail> = Vec::new();
    let mut has_upcoming = false;

    for np in nps {
        let cond_quest_id = val_u32(np.get("condQuestId"));
        let (availability, open_at) = if let Some(forced) = forced_availability {
            (forced.to_string(), None)
        } else {
            let (av, oa) = classify_quest_availability(cond_quest_id, quest_open_map, now_ts);
            if av == "cn_upcoming" {
                has_upcoming = true;
            }
            (av, oa)
        };
        all_details.push(parse_single_np_detail(
            np,
            trait_id_map,
            trait_names,
            availability,
            cond_quest_id,
            open_at,
        ));
    }

    // For CN current active forms, exclude cn_upcoming NPs (unless ALL NPs are upcoming)
    let active_pool: Vec<ServantNpDetail> = if forced_availability.is_none() {
        let open_only: Vec<ServantNpDetail> = all_details
            .iter()
            .filter(|d| d.availability == "cn")
            .cloned()
            .collect();
        if open_only.is_empty() {
            all_details.clone()
        } else {
            open_only
        }
    } else {
        all_details.clone()
    };

    let np_forms = select_best_np_forms(&active_pool);

    all_details.sort_by(|a, b| {
        (if a.is_switchable { 1 } else { 0 })
            .cmp(&(if b.is_switchable { 1 } else { 0 }))
            .then(b.priority.cmp(&a.priority))
            .then(b.is_strengthened.cmp(&a.is_strengthened))
            .then(b.id.cmp(&a.id))
    });

    (np_forms, all_details, has_upcoming)
}

#[cfg(test)]
fn parse_servant_nps(
    raw: &Value,
    trait_id_map: &HashMap<u32, String>,
    trait_names: &HashMap<String, String>,
) -> (Vec<NpFormSummary>, Vec<ServantNpDetail>) {
    let empty = HashMap::new();
    let (forms, details, _) =
        parse_servant_nps_with_availability(raw, trait_id_map, trait_names, &empty, 0, Some("cn"));
    (forms, details)
}

fn map_target(raw_target: &str) -> &'static str {
    match raw_target {
        "self" => "self",
        "ptAll" | "ptFull" | "ptAllIndiv" | "ptAllNoRes" | "ptFullNoRes" => "pt_all",
        "ptOne"
        | "ptOneOther"
        | "ptOneHpLowestValue"
        | "ptOneHpLowestRate"
        | "ptselectOneSub"
        | "ptOneAnotherRandom" => "pt_one",
        "ptOther" | "ptOtherFull" => "pt_other",
        "enemyAll" | "enemyFull" | "enemyAllIndiv" | "enemyAllNoRes" => "enemy_all",
        "enemy" | "enemyOne" | "enemyRandom" => "enemy_one",
        "field" => "field",
        _ => "self",
    }
}

fn format_permille(v: i64) -> String {
    let pct = (v as f64) / 10.0;
    if (pct - pct.round()).abs() < 1e-6 {
        format!("{}%", pct.round() as i64)
    } else {
        format!("{:.1}%", pct)
    }
}

fn extract_sval_value(func: &Value) -> i64 {
    if let Some(svals) = func.get("svals").and_then(|v| v.as_array()) {
        if let Some(last) = svals.last() {
            if let Some(v) = last.get("Value").and_then(|x| x.as_i64()) {
                return v;
            }
            if let Some(v) = last.get("RateCount").and_then(|x| x.as_i64()) {
                return v;
            }
        }
    }
    0
}

fn extract_event_title_from_detail(detail: &str) -> Option<String> {
    let start = detail.find('『')?;
    let rest = &detail[start + '『'.len_utf8()..];
    let end = rest.find('』')?;
    let title = rest[..end].trim();
    if title.is_empty() {
        None
    } else {
        Some(title.to_string())
    }
}

#[derive(Default)]
struct SelfFieldSources {
    skill_fields: HashSet<String>,
    np_fields: HashSet<String>,
}

impl SelfFieldSources {
    fn provides_in(set: &HashSet<String>, field_trait: &str) -> bool {
        if set.contains(field_trait) {
            return true;
        }
        if field_trait == "fieldShoreOrImaginarySpace" {
            return set.contains("fieldShore") || set.contains("fieldImaginarySpace");
        }
        false
    }

    fn format_field_condition(&self, field_trait: &str, compact_cn: &str) -> String {
        let from_skill = Self::provides_in(&self.skill_fields, field_trait);
        let from_np = Self::provides_in(&self.np_fields, field_trait);
        match (from_skill, from_np) {
            (true, true) => format!("{}(技能/宝具自带)", compact_cn),
            (true, false) => format!("{}(技能自带)", compact_cn),
            (false, true) => format!("{}(宝具自带)", compact_cn),
            (false, false) => format!("需{}场地", compact_cn),
        }
    }
}

fn collect_granted_fields_from_functions(
    functions: &[Value],
    trait_id_map: &HashMap<u32, String>,
    out: &mut HashSet<String>,
) {
    for func in functions {
        let ftype = val_str(func.get("funcType"));
        let is_field_func = ftype == "addFieldChangeToField";
        let mut has_field_buff = is_field_func;
        if let Some(buffs) = func.get("buffs").and_then(|v| v.as_array()) {
            for b in buffs {
                let btype = val_str(b.get("type"));
                if is_field_func || btype == "fieldIndividuality" || btype == "toFieldChangeField" {
                    has_field_buff = true;
                    if let Some(vals) = b.get("vals").and_then(|v| v.as_array()) {
                        for t in vals {
                            let tn = val_str(t.get("name"));
                            if !tn.is_empty() && tn != "unknown" && tn != "buffChangeField" {
                                out.insert(tn);
                            }
                        }
                    }
                }
            }
        }
        if has_field_buff {
            if let Some(svals) = func.get("svals").and_then(|v| v.as_array()) {
                for sv in svals {
                    for key in ["FieldIndividuality", "Value"] {
                        if let Some(tid) = sv.get(key).and_then(|x| x.as_u64()) {
                            if let Some(name) = trait_id_map.get(&(tid as u32)) {
                                if !name.is_empty()
                                    && name != "unknown"
                                    && name != "buffChangeField"
                                {
                                    out.insert(name.clone());
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

fn extract_func_condition_text(
    func: &Value,
    trait_names: &HashMap<String, String>,
    self_fields: &SelfFieldSources,
) -> String {
    let mut labels: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    if let Some(ftvals) = func.get("functvals").and_then(|v| v.as_array()) {
        for t in ftvals {
            let tn = val_str(t.get("name"));
            if tn.is_empty() || tn == "unknown" || tn == "servant" {
                continue;
            }
            let cn = trait_names
                .get(&tn)
                .cloned()
                .unwrap_or_else(|| tn.clone());
            // Shorten common verbose trait prefixes for compact badge display
            let compact = cn
                .replace("属性:", "")
                .replace("性别:", "")
                .replace("副属性:", "")
                .replace("职阶:", "");
            if seen.insert(compact.clone()) {
                labels.push(compact);
            }
        }
    }

    if let Some(fqvals) = func.get("funcquestTvals").and_then(|v| v.as_array()) {
        for t in fqvals {
            let tn = val_str(t.get("name"));
            if tn.is_empty() || tn == "unknown" {
                continue;
            }
            let cn = trait_names
                .get(&tn)
                .cloned()
                .unwrap_or_else(|| tn.clone());
            let compact = cn.replace("场地:", "");
            let formatted = self_fields.format_field_condition(&tn, &compact);
            if seen.insert(formatted.clone()) {
                labels.push(formatted);
            }
        }
    }

    labels.join("·")
}

fn parse_functions_into_buffs(
    functions: &[Value],
    source: &str,
    skill_num: Option<u32>,
    skill_name: &str,
    trait_names: &HashMap<String, String>,
    self_fields: &SelfFieldSources,
    out: &mut Vec<BuffTag>,
    seen: &mut HashSet<String>,
) -> f64 {
    let mut bond_aura = 0.0_f64;

    for func in functions {
        let func_type = val_str(func.get("funcType"));
        let target_raw = val_str(func.get("funcTargetType"));
        let target = map_target(&target_raw);
        let sval = extract_sval_value(func);
        let cond_text = extract_func_condition_text(func, trait_names, self_fields);

        if func_type == "servantFriendshipUp" {
            let rate = func
                .get("svals")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
                .and_then(|x| x.get("RateCount"))
                .and_then(|x| x.as_f64())
                .unwrap_or(0.0);
            if rate > 0.0 {
                bond_aura += rate / 1000.0;
                let key = format!("bond_aura|{}|{}|{}", source, target, cond_text);
                if seen.insert(key) {
                    out.push(BuffTag {
                        category: "bond_aura".to_string(),
                        label: "牵绊加成光环".to_string(),
                        source: source.to_string(),
                        target: "pt_all".to_string(),
                        skill_num,
                        skill_name: skill_name.to_string(),
                        value_text: format!("+{}%", (rate / 10.0).round() as i64),
                        condition_text: cond_text.clone(),
                    });
                }
            }
            continue;
        }

        if func_type == "gainNp" && sval > 0 {
            let np = (sval as f64) / 100.0;
            let key = format!("np_charge|{}|{}|{:?}|{}", source, target, skill_num, cond_text);
            if seen.insert(key) {
                out.push(BuffTag {
                    category: "np_charge".to_string(),
                    label: "充能".to_string(),
                    source: source.to_string(),
                    target: target.to_string(),
                    skill_num,
                    skill_name: skill_name.to_string(),
                    value_text: format!("+{}NP", np.round() as i64),
                    condition_text: cond_text.clone(),
                });
            }
            continue;
        }

        if func_type == "gainStar" && sval >= 10 {
            let key = format!("star_gen|{}|{}|{:?}|{}", source, target, skill_num, cond_text);
            if seen.insert(key) {
                out.push(BuffTag {
                    category: "star_gen".to_string(),
                    label: "产星".to_string(),
                    source: source.to_string(),
                    target: "pt_all".to_string(),
                    skill_num,
                    skill_name: skill_name.to_string(),
                    value_text: format!("+{}星", sval),
                    condition_text: cond_text.clone(),
                });
            }
            continue;
        }

        if matches!(
            func_type.as_str(),
            "damageNpIndividual" | "damageNpIndividualSum" | "damageNpStateIndividualFix"
        ) {
            let key = format!("special_atk|{}|self|{:?}|{}", source, skill_num, cond_text);
            if seen.insert(key) {
                out.push(BuffTag {
                    category: "special_atk".to_string(),
                    label: "特攻".to_string(),
                    source: source.to_string(),
                    target: "self".to_string(),
                    skill_num,
                    skill_name: skill_name.to_string(),
                    value_text: String::new(),
                    condition_text: cond_text.clone(),
                });
            }
            continue;
        }

        if let Some(buffs) = func.get("buffs").and_then(|v| v.as_array()) {
            for b in buffs {
                let btype = val_str(b.get("type"));
                let ck_tvals: Vec<String> = b
                    .get("ckSelfIndv")
                    .and_then(|v| v.as_array())
                    .map(|a| {
                        a.iter()
                            .filter_map(|x| {
                                x.get("name")
                                    .and_then(|n| n.as_str())
                                    .map(|s| s.to_string())
                            })
                            .collect()
                    })
                    .unwrap_or_default();

                let mapped: Option<(&str, &str)> = match btype.as_str() {
                    "upAtk" => Some(("atk_up", "加攻")),
                    "upNpdamage" => Some(("np_dmg_up", "宝威")),
                    "upCriticaldamage" => Some(("crit_up", "暴威")),
                    "upDamage"
                    | "upDamageSpecial"
                    | "upDamageIndividuality"
                    | "upDamageIndividualityActiveonly" => Some(("special_atk", "特攻")),
                    "downDefence" => Some(("def_down", "降防")),
                    "downDefencecommandall" => {
                        let ck_op: Vec<String> = b
                            .get("ckOpIndv")
                            .and_then(|v| v.as_array())
                            .map(|a| {
                                a.iter()
                                    .filter_map(|x| {
                                        x.get("name")
                                            .and_then(|n| n.as_str())
                                            .map(|s| s.to_string())
                                    })
                                    .collect()
                            })
                            .unwrap_or_default();
                        let has_b = ck_op.iter().any(|t| t == "cardBuster");
                        let has_a = ck_op.iter().any(|t| t == "cardArts");
                        let has_q = ck_op.iter().any(|t| t == "cardQuick");
                        if has_b && !has_a && !has_q {
                            Some(("card_res_down", "降红耐性"))
                        } else if has_a && !has_b && !has_q {
                            Some(("card_res_down", "降蓝耐性"))
                        } else if has_q && !has_b && !has_a {
                            Some(("card_res_down", "降绿耐性"))
                        } else {
                            Some(("card_res_down", "降耐性"))
                        }
                    }
                    "downCommandall" => Some(("card_res_down", "降耐性")),
                    "upCommandall" => {
                        let has_b = ck_tvals.iter().any(|t| t == "cardBuster");
                        let has_a = ck_tvals.iter().any(|t| t == "cardArts");
                        let has_q = ck_tvals.iter().any(|t| t == "cardQuick");
                        if has_b && !has_a && !has_q {
                            Some(("buster_up", "红魔放"))
                        } else if has_a && !has_b && !has_q {
                            Some(("arts_up", "蓝魔放"))
                        } else if has_q && !has_b && !has_a {
                            Some(("quick_up", "绿魔放"))
                        } else {
                            None
                        }
                    }
                    _ => None,
                };

                if btype == "upCommandall" && mapped.is_none() {
                    for (tkey, cat, lbl) in [
                        ("cardBuster", "buster_up", "红魔放"),
                        ("cardArts", "arts_up", "蓝魔放"),
                        ("cardQuick", "quick_up", "绿魔放"),
                    ] {
                        if ck_tvals.iter().any(|t| t == tkey) || ck_tvals.is_empty() {
                            let key = format!("{}|{}|{}|{:?}|{}", cat, source, target, skill_num, cond_text);
                            if seen.insert(key) {
                                out.push(BuffTag {
                                    category: cat.to_string(),
                                    label: lbl.to_string(),
                                    source: source.to_string(),
                                    target: target.to_string(),
                                    skill_num,
                                    skill_name: skill_name.to_string(),
                                    value_text: if sval > 0 {
                                        format_permille(sval)
                                    } else {
                                        String::new()
                                    },
                                    condition_text: cond_text.clone(),
                                });
                            }
                        }
                    }
                    continue;
                }

                if let Some((cat, lbl)) = mapped {
                    let key = format!("{}|{}|{}|{:?}|{}", cat, source, target, skill_num, cond_text);
                    if seen.insert(key) {
                        out.push(BuffTag {
                            category: cat.to_string(),
                            label: lbl.to_string(),
                            source: source.to_string(),
                            target: target.to_string(),
                            skill_num,
                            skill_name: skill_name.to_string(),
                            value_text: if sval != 0 {
                                format_permille(sval.abs())
                            } else {
                                String::new()
                            },
                            condition_text: cond_text.clone(),
                        });
                    }
                }
            }
        }
    }

    bond_aura
}

fn parse_condition_groups(func: &Value) -> Vec<Vec<String>> {
    let mut groups: Vec<Vec<String>> = Vec::new();
    let name_of = |t: &Value| -> Option<String> {
        if let Some(n) = t.get("name").and_then(|x| x.as_str()) {
            if !n.is_empty() && n != "unknown" {
                return Some(n.to_string());
            }
        }
        if let Some(id) = t.get("id").and_then(|x| x.as_u64()) {
            if id > 0 {
                return Some(format!("svt:{}", id));
            }
        }
        None
    };

    if let Some(functvals) = func.get("functvals").and_then(|v| v.as_array()) {
        if !functvals.is_empty() {
            for t in functvals {
                if let Some(n) = name_of(t) {
                    groups.push(vec![n]);
                }
            }
            return groups;
        }
    }

    let overwrite = func
        .get("overWriteTvalsList")
        .and_then(|v| v.as_array())
        .filter(|a| !a.is_empty())
        .or_else(|| {
            func.get("script")
                .and_then(|s| s.get("overwriteTvals"))
                .and_then(|v| v.as_array())
        });

    if let Some(ow) = overwrite {
        for group in ow {
            if let Some(arr) = group.as_array() {
                let names: Vec<String> = arr.iter().filter_map(name_of).collect();
                if !names.is_empty() {
                    groups.push(names);
                }
            }
        }
    }

    groups
}

fn is_event_limited_detail(detail: &str) -> bool {
    let low = detail.to_lowercase();
    detail.contains("活动限定")
        || detail.contains("活动期间")
        || low.contains("event only")
        || low.contains("event limited")
        || detail.contains("イベント限定")
}

fn parse_act_individuality(sk: &Value) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(arr) = sk.get("actIndividuality").and_then(|v| v.as_array()) {
        for t in arr {
            if let Some(n) = t.get("name").and_then(|x| x.as_str()) {
                if !n.is_empty() && n != "unknown" {
                    out.push(n.to_string());
                    continue;
                }
            }
            if let Some(id) = t.get("id").and_then(|x| x.as_u64()) {
                if id > 0 {
                    out.push(format!("svt:{}", id));
                }
            }
        }
    }
    out
}

fn parse_equip(equip: &Value) -> Option<MasterEquip> {
    if val_str(equip.get("type")) != "servantEquip" {
        return None;
    }
    let id = val_u32(equip.get("id"));
    let collection_no = val_u32(equip.get("collectionNo"));
    let name = val_str(equip.get("name"));
    let rarity = val_u32(equip.get("rarity"));
    let cost = val_u32(equip.get("cost"));
    let atk_base = val_u32(equip.get("atkBase"));
    let atk_max = val_u32(equip.get("atkMax"));
    let hp_base = val_u32(equip.get("hpBase"));
    let hp_max = val_u32(equip.get("hpMax"));
    let flag = val_str(equip.get("flag"));
    let is_servant_bond_ce = flag == "svtEquipFriendShip";

    let face = equip
        .get("extraAssets")
        .and_then(|ea| ea.get("faces"))
        .and_then(|f| f.get("equip"))
        .and_then(|m| m.as_object())
        .and_then(|obj| obj.values().next())
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let chara_graph = equip
        .get("extraAssets")
        .and_then(|ea| ea.get("charaGraph"))
        .and_then(|f| f.get("equip"))
        .and_then(|m| m.as_object())
        .and_then(|obj| obj.values().next())
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let mut main_detail = String::new();
    let mut base_detail = String::new();
    let mut event_detail = String::new();
    let mut effect_set: HashSet<String> = HashSet::new();
    let mut initial_np: u32 = 0;

    // Collect every servantFriendshipUp rule grouped by (skill.num, func_idx)
    // so base (condLimitCount < 4) and MLB (condLimitCount >= 4) pair cleanly without losing multi-effect rules!
    #[derive(Default)]
    struct RuleAccum {
        base_rate: Option<f64>,
        mlb_rate: Option<f64>,
        base_follower: Option<f64>,
        mlb_follower: Option<f64>,
        base_flat: Option<u64>,
        mlb_flat: Option<u64>,
        target: String,
        event_id: Option<u32>,
        is_event_limited: bool,
        support_invalid: bool,
        equipper_traits: Vec<String>,
        trigger_trait_groups: Vec<Vec<String>>,
        quest_scope: String,
    }
    let mut rule_map: HashMap<(u32, usize), RuleAccum> = HashMap::new();
    let mut rule_order: Vec<(u32, usize)> = Vec::new();

    if let Some(skills) = equip.get("skills").and_then(|v| v.as_array()) {
        for sk in skills {
            let det = val_str(sk.get("detail"));
            let ev_lim = is_event_limited_detail(&det);
            let sk_num = val_u32(sk.get("num"));
            let cond_lc = val_u32(sk.get("condLimitCount"));
            let is_mlb_skill = det.contains("最大解放") || cond_lc >= 4;
            let act_traits = parse_act_individuality(sk);
            if ev_lim {
                if is_mlb_skill || event_detail.is_empty() {
                    if event_detail.is_empty() {
                        event_detail = det.clone();
                    } else if is_mlb_skill && !event_detail.contains(&det) {
                        event_detail = format!("{} / {}", event_detail, det);
                    }
                }
                if main_detail.is_empty() {
                    main_detail = det.clone();
                }
            } else {
                if !is_mlb_skill && base_detail.is_empty() {
                    base_detail = det.clone();
                }
                if is_mlb_skill || main_detail.is_empty() {
                    main_detail = det.clone();
                }
            }

            if let Some(funcs) = sk.get("functions").and_then(|v| v.as_array()) {
                for (fidx, func) in funcs.iter().enumerate() {
                    let ftype = val_str(func.get("funcType"));

                    if ftype == "servantFriendshipUp" {
                        let first_sval = func
                            .get("svals")
                            .and_then(|v| v.as_array())
                            .and_then(|a| a.first());
                        let normal_rate = first_sval
                            .and_then(|x| x.get("RateCount"))
                            .and_then(|x| x.as_f64())
                            .unwrap_or(0.0);
                        let flat_val = first_sval
                            .and_then(|x| x.get("AddCount").or_else(|| x.get("Value")))
                            .and_then(|x| x.as_u64())
                            .unwrap_or(0);
                        let event_id_val = first_sval
                            .and_then(|x| x.get("EventId"))
                            .and_then(|x| x.as_u64())
                            .map(|x| x as u32)
                            .filter(|&x| x > 0);
                        let apply_support_svt = first_sval
                            .and_then(|x| x.get("ApplySupportSvt"))
                            .and_then(|x| x.as_i64());
                        let follower_rate = func
                            .get("followerVals")
                            .and_then(|v| v.as_array())
                            .and_then(|a| a.first())
                            .and_then(|x| x.get("RateCount"))
                            .and_then(|x| x.as_f64())
                            .unwrap_or(0.0);
                        let raw_tgt = val_str(func.get("funcTargetType"));
                        // All permanent flat-bond CEs (e.g. all 10 Heroic Spirit Portraits including Darius 9401060
                        // whose raw funcTargetType is "self") grant +50 bond to the entire party in FGO.
                        let mapped_bond_target = if flat_val > 0 && !ev_lim {
                            "pt_all"
                        } else if raw_tgt == "self" {
                            "self"
                        } else {
                            "pt_all"
                        };
                        let support_invalid = apply_support_svt == Some(0)
                            || det.contains("作为助战时无效")
                            || det.contains("サポート時は無効");

                        if normal_rate > 0.0 || follower_rate > 0.0 || flat_val > 0 {
                            effect_set.insert("bond_up".to_string());
                            let key = (sk_num, fidx);
                            if !rule_map.contains_key(&key) {
                                rule_order.push(key);
                            }
                            let acc = rule_map.entry(key).or_default();
                            acc.target = mapped_bond_target.to_string();
                            if acc.event_id.is_none() {
                                acc.event_id = event_id_val;
                            }
                            acc.is_event_limited = acc.is_event_limited || ev_lim;
                            acc.support_invalid = acc.support_invalid || support_invalid;
                            if acc.equipper_traits.is_empty() && !act_traits.is_empty() {
                                acc.equipper_traits = act_traits.clone();
                            }
                            let groups = parse_condition_groups(func);
                            if acc.trigger_trait_groups.is_empty() && !groups.is_empty() {
                                acc.trigger_trait_groups = groups;
                            }
                            if ev_lim
                                && (det.contains("主线关卡")
                                    || det.contains("团体战")
                                    || det.contains("メインクエスト")
                                    || det.contains("レイド"))
                            {
                                acc.quest_scope = "event_main_or_raid".to_string();
                            } else if acc.quest_scope.is_empty() {
                                acc.quest_scope = "any".to_string();
                            }
                            if is_mlb_skill {
                                acc.mlb_rate = Some(normal_rate / 1000.0);
                                acc.mlb_follower = Some(follower_rate / 1000.0);
                                acc.mlb_flat = Some(flat_val);
                            } else {
                                acc.base_rate = Some(normal_rate / 1000.0);
                                acc.base_follower = Some(follower_rate / 1000.0);
                                acc.base_flat = Some(flat_val);
                            }
                        }
                        continue;
                    }

                    if ev_lim {
                        continue;
                    }

                    if ftype == "qpDropUp" {
                        effect_set.insert("qp_up".to_string());
                    } else if ftype == "expUp" || ftype == "userEquipExpUp" {
                        effect_set.insert("exp_up".to_string());
                    } else if ftype == "gainNp" {
                        let v = extract_sval_value(func);
                        let np = (v / 100).max(0) as u32;
                        if np > initial_np {
                            initial_np = np;
                        }
                        if np > 0 {
                            effect_set.insert("initial_np".to_string());
                        }
                        if np >= 50 {
                            effect_set.insert("initial_np_50".to_string());
                        }
                    }

                    if let Some(buffs) = func.get("buffs").and_then(|v| v.as_array()) {
                        for b in buffs {
                            let bt = val_str(b.get("type"));
                            match bt.as_str() {
                                "upAtk" => {
                                    effect_set.insert("atk_up".to_string());
                                }
                                "upNpdamage" => {
                                    effect_set.insert("np_dmg_up".to_string());
                                }
                                "upCriticaldamage" => {
                                    effect_set.insert("crit_up".to_string());
                                }
                                "upDropnp" => {
                                    effect_set.insert("np_gain_up".to_string());
                                }
                                "upDamage"
                                | "upDamageSpecial"
                                | "upDamageIndividuality"
                                | "upDamageIndividualityActiveonly" => {
                                    effect_set.insert("special_atk".to_string());
                                }
                                "regainStar" => {
                                    effect_set.insert("star_gen".to_string());
                                }
                                "pierceInvincible" => {
                                    effect_set.insert("invul_pierce".to_string());
                                }
                                "avoidance" | "invincible" => {
                                    effect_set.insert("defensive".to_string());
                                }
                                "upHate" => {
                                    effect_set.insert("taunt".to_string());
                                }
                                "guts" => {
                                    effect_set.insert("guts".to_string());
                                }
                                "upCommandall" => {
                                    let ck: Vec<String> = b
                                        .get("ckSelfIndv")
                                        .and_then(|v| v.as_array())
                                        .map(|a| {
                                            a.iter()
                                                .filter_map(|x| {
                                                    x.get("name")
                                                        .and_then(|n| n.as_str())
                                                        .map(|s| s.to_string())
                                                })
                                                .collect()
                                        })
                                        .unwrap_or_default();
                                    if ck.iter().any(|t| t == "cardBuster") {
                                        effect_set.insert("buster_up".to_string());
                                    }
                                    if ck.iter().any(|t| t == "cardArts") {
                                        effect_set.insert("arts_up".to_string());
                                    }
                                    if ck.iter().any(|t| t == "cardQuick") {
                                        effect_set.insert("quick_up".to_string());
                                    }
                                }
                                _ => {}
                            }
                        }
                    }
                }
            }
        }
    }

    if main_detail.contains("必中") {
        effect_set.insert("sure_hit".to_string());
    }
    if main_detail.contains("无敌贯通") || main_detail.contains("無敵貫通") {
        effect_set.insert("invul_pierce".to_string());
    }
    if main_detail.contains("特攻") {
        effect_set.insert("special_atk".to_string());
    }

    let mut bond_rules: Vec<EquipBondRule> = Vec::new();
    for key in rule_order {
        if let Some(acc) = rule_map.remove(&key) {
            let mlb_val = acc.mlb_rate.or(acc.base_rate).unwrap_or(0.0);
            let base_val = acc.base_rate.unwrap_or(mlb_val);
            let mlb_fol = acc.mlb_follower.or(acc.base_follower).unwrap_or(0.0);
            let base_fol = acc.base_follower.unwrap_or(mlb_fol);
            let mlb_fl = acc.mlb_flat.or(acc.base_flat).unwrap_or(0);
            let base_fl = acc.base_flat.unwrap_or(mlb_fl);
            bond_rules.push(EquipBondRule {
                base_value: base_val,
                mlb_value: mlb_val,
                support_base_value: base_fol,
                support_mlb_value: mlb_fol,
                base_flat_bonus: base_fl,
                mlb_flat_bonus: mlb_fl,
                target: acc.target,
                event_id: acc.event_id,
                is_event_limited: acc.is_event_limited,
                support_invalid: acc.support_invalid,
                equipper_traits: acc.equipper_traits,
                trigger_trait_groups: acc.trigger_trait_groups,
                quest_scope: if acc.quest_scope.is_empty() {
                    "any".to_string()
                } else {
                    acc.quest_scope
                },
            });
        }
    }

    let found_bond = !bond_rules.is_empty();
    let has_perm_rule = bond_rules.iter().any(|r| !r.is_event_limited);
    let bond_is_event_only = found_bond && !has_perm_rule;

    // Pick primary summary rule for legacy display fields (prefer permanent rules over event-only)
    let primary_rule = bond_rules
        .iter()
        .filter(|r| !has_perm_rule || !r.is_event_limited)
        .max_by(|a, b| {
            a.mlb_value
                .partial_cmp(&b.mlb_value)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(a.mlb_flat_bonus.cmp(&b.mlb_flat_bonus))
                .then(
                    a.support_mlb_value
                        .partial_cmp(&b.support_mlb_value)
                        .unwrap_or(std::cmp::Ordering::Equal),
                )
        });

    let base_bonus_value = primary_rule.map(|r| r.base_value).unwrap_or(0.0);
    let bonus_value = primary_rule.map(|r| r.mlb_value).unwrap_or(0.0);
    let base_support_bonus = primary_rule.map(|r| r.support_base_value).unwrap_or(0.0);
    let support_bonus = primary_rule.map(|r| r.support_mlb_value).unwrap_or(0.0);
    let base_flat_bonus = primary_rule.map(|r| r.base_flat_bonus).unwrap_or(0);
    let flat_bonus = primary_rule.map(|r| r.mlb_flat_bonus).unwrap_or(0);
    let best_groups = primary_rule
        .map(|r| r.trigger_trait_groups.clone())
        .unwrap_or_default();
    let best_bond_target = primary_rule
        .map(|r| r.target.clone())
        .unwrap_or_else(|| "none".to_string());
    let best_bond_event_id = primary_rule.and_then(|r| r.event_id);
    let best_bond_support_invalid = primary_rule.map(|r| r.support_invalid).unwrap_or(false);

    let bonus_type = if !found_bond {
        "none"
    } else if !best_groups.is_empty() {
        "trait"
    } else if bonus_value <= 0.0 && support_bonus > 0.0 {
        "support_only"
    } else {
        "universal"
    };

    let mut effect_tags: Vec<String> = effect_set.into_iter().collect();
    effect_tags.sort();

    Some(MasterEquip {
        id,
        collection_no,
        name,
        rarity,
        cost,
        face,
        chara_graph,
        atk_base,
        atk_max,
        hp_base,
        hp_max,
        base_detail,
        detail: main_detail,
        flag,
        event_detail,
        valentine_svt_id: None,
        is_event_limited: bond_is_event_only,
        is_servant_bond_ce,
        is_bond_ce: found_bond,
        bonus_type: bonus_type.to_string(),
        base_bonus_value,
        bonus_value,
        base_support_bonus,
        support_bonus,
        base_flat_bonus,
        flat_bonus,
        bond_target: best_bond_target,
        bond_event_id: best_bond_event_id,
        bond_support_invalid: best_bond_support_invalid,
        bond_rules,
        trigger_trait_groups: best_groups,
        effect_tags,
        initial_np,
        server_status: "cn".to_string(),
    })
}

fn classify_item_category(id: u32, item_type: &str, background: &str) -> Option<&'static str> {
    if item_type == "svtCoin" || item_type == "eventItem" || item_type == "eventPoint" {
        return None;
    }
    if matches!(
        item_type,
        "apRecover" | "apAdd" | "tradeAp"
    ) || (100..=104).contains(&id)
    {
        return Some("apple");
    }
    if matches!(
        id,
        1 | 2 | 3 | 16 | 17 | 18 | 46 | 48 | 49 | 4001
    ) || matches!(
        item_type,
        "qp" | "stone"
            | "stoneFragments"
            | "anonymous"
            | "purePri"
            | "rarePri"
            | "revivalItem"
            | "stormpod"
            | "gachaTicket"
            | "mana"
    ) {
        return Some("currency");
    }
    if matches!(id, 1000 | 6999 | 7999 | 70)
        || matches!(item_type, "commandCardPrmUp" | "classBoardResetItem")
    {
        return Some("rare");
    }
    if (50..=69).contains(&id) {
        return Some("class_score");
    }
    if item_type == "skillLvUp" {
        if (6000..6300).contains(&id) {
            return Some("gem");
        }
        if (6500..6999).contains(&id) {
            return match background {
                "gold" => Some("mat_gold"),
                "silver" => Some("mat_silver"),
                _ => Some("mat_bronze"),
            };
        }
    }
    if item_type == "tdLvUp" && (7000..7200).contains(&id) {
        return Some("piece");
    }
    if item_type == "itemSelect" || item_type == "friendshipUpItem" {
        return Some("other");
    }
    None
}

fn extract_skill_self_np(sk: &Value) -> u32 {
    // Sum independent target buckets (`self` + `party/ptOne`) so skills that grant BOTH
    // self-charge and party/single-target charge (e.g. U-Olga Marie 20%+30%=50%, Taigong Wang 30%+20%=50%,
    // Caster Gil 30%+20%=50%, Summer Charlotte 30%+30%=60%) are accurately totaled, while
    // mutually exclusive self-only branches (e.g. Tamamo Rabbit 50%/50% choice, Matsunaga dice)
    // still take max without double-counting.
    let mut self_max: u32 = 0;
    let mut party_max: u32 = 0;
    if let Some(fns) = sk.get("functions").and_then(|v| v.as_array()) {
        for f in fns {
            if val_str(f.get("funcType")) == "gainNp" {
                let tgt = val_str(f.get("funcTargetType"));
                let sv = extract_sval_value(f);
                if sv <= 0 {
                    continue;
                }
                let np = ((sv as f64) / 100.0).round() as u32;
                match tgt.as_str() {
                    "self" => {
                        if np > self_max {
                            self_max = np;
                        }
                    }
                    "ptAll" | "ptFull" | "ptAllIndiv" | "ptOne" => {
                        if np > party_max {
                            party_max = np;
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    self_max.saturating_add(party_max)
}

fn compute_traits_and_stages(
    id: u32,
    raw: &Value,
    extra_raw_for_costumes: Option<&Value>,
    allowed_costume_keys: Option<&HashSet<String>>,
    include_has_costume: bool,
    costume_labels: &HashMap<String, String>,
) -> (Vec<String>, Vec<StageTraitVariant>) {
    // Parse permanent traitAdd entries (mstSvtIndividuality, eventId == 0)
    // - limitCount < 0 (usually -1): applies globally to base AND every ascension / costume stage
    // - limitCount >= 0: applies to specific ascension (0..=3) or costume ID (e.g. 11..=19 for Mash)
    let mut global_trait_adds: Vec<String> = Vec::new();
    let mut lc_trait_adds: HashMap<u32, Vec<String>> = HashMap::new();
    let mut collect_trait_add = |src: &Value| {
        if let Some(arr) = src.get("traitAdd").and_then(|v| v.as_array()) {
            for ta in arr {
                let event_id = val_u32(ta.get("eventId"));
                if event_id != 0 {
                    continue;
                }
                let lc = ta.get("limitCount").and_then(|v| v.as_i64()).unwrap_or(-1);
                if let Some(tlist) = ta.get("trait").and_then(|v| v.as_array()) {
                    for t in tlist {
                        let tn = val_str(t.get("name"));
                        if tn.is_empty() || tn == "unknown" {
                            continue;
                        }
                        if lc < 0 {
                            if !global_trait_adds.contains(&tn) {
                                global_trait_adds.push(tn);
                            }
                        } else {
                            let entry = lc_trait_adds.entry(lc as u32).or_default();
                            if !entry.contains(&tn) {
                                entry.push(tn);
                            }
                        }
                    }
                }
            }
        }
    };
    collect_trait_add(raw);
    if let Some(extra) = extra_raw_for_costumes {
        collect_trait_add(extra);
    }

    let mut base_trait_set: HashSet<String> = HashSet::new();
    base_trait_set.insert(format!("svt:{}", id));
    if let Some(tarr) = raw.get("traits").and_then(|v| v.as_array()) {
        for t in tarr {
            let tn = val_str(t.get("name"));
            if !tn.is_empty() && tn != "unknown" {
                base_trait_set.insert(tn);
            }
        }
    }
    for tn in &global_trait_adds {
        if tn != "hasCostume" || include_has_costume {
            base_trait_set.insert(tn.clone());
        }
    }
    if include_has_costume {
        base_trait_set.insert("hasCostume".to_string());
    } else {
        base_trait_set.remove("hasCostume");
    }

    let mut base_vec: Vec<String> = base_trait_set.iter().cloned().collect();
    base_vec.sort();

    let mut trait_set: HashSet<String> = base_trait_set.clone();
    let mut stage_traits: Vec<StageTraitVariant> = Vec::new();
    let mut has_diff = false;
    let mut asc_sets: Vec<(&str, Vec<String>)> = Vec::new();

    let asc_obj = raw
        .get("ascensionAdd")
        .and_then(|v| v.get("individuality"))
        .and_then(|v| v.get("ascension"))
        .and_then(|v| v.as_object());
    let has_asc_lc_adds = (0u32..=3).any(|lc| lc_trait_adds.contains_key(&lc));

    if asc_obj.is_some() || has_asc_lc_adds {
        for (k, lc_num, lbl) in [
            ("0", 0u32, "初始"),
            ("1", 1u32, "一破"),
            ("2", 2u32, "二破"),
            ("3", 3u32, "三破"),
        ] {
            let raw_ov: Option<HashSet<String>> = asc_obj
                .and_then(|o| o.get(k))
                .and_then(|v| v.as_array())
                .map(|arr| {
                    let mut s: HashSet<String> = HashSet::new();
                    s.insert(format!("svt:{}", id));
                    for t in arr {
                        let tn = val_str(t.get("name"));
                        if !tn.is_empty() && tn != "unknown" {
                            s.insert(tn);
                        }
                    }
                    s
                })
                .filter(|s| s.len() > 2);

            let mut stage_set = raw_ov.unwrap_or_else(|| base_trait_set.clone());
            for tn in &global_trait_adds {
                if tn != "hasCostume" || include_has_costume {
                    stage_set.insert(tn.clone());
                }
            }
            if let Some(lc_adds) = lc_trait_adds.get(&lc_num) {
                for tn in lc_adds {
                    if tn != "hasCostume" || include_has_costume {
                        stage_set.insert(tn.clone());
                    }
                }
            }
            if include_has_costume {
                stage_set.insert("hasCostume".to_string());
            } else {
                stage_set.remove("hasCostume");
            }
            for tn in &stage_set {
                trait_set.insert(tn.clone());
            }
            let mut v: Vec<String> = stage_set.into_iter().collect();
            v.sort();
            asc_sets.push((lbl, v));
        }

        if let Some((_, first_v)) = asc_sets.first() {
            if asc_sets.iter().any(|(_, v)| v != first_v) {
                has_diff = true;
            }
        }
    }

    let mut costume_variants: Vec<(String, Vec<String>)> = Vec::new();
    let mut seen_costume_cids: HashSet<String> = HashSet::new();
    let ref_stage_vec = asc_sets
        .first()
        .map(|(_, v)| v.clone())
        .unwrap_or_else(|| base_vec.clone());

    let collect_costume_variants = |src: &Value,
                                    seen_cids: &mut HashSet<String>,
                                    trait_set: &mut HashSet<String>,
                                    has_diff: &mut bool,
                                    costume_variants: &mut Vec<(String, Vec<String>)>| {
        let costume_meta = src
            .get("profile")
            .and_then(|p| p.get("costume"))
            .and_then(|c| c.as_object());
        if let Some(c_obj) = src
            .get("ascensionAdd")
            .and_then(|v| v.get("individuality"))
            .and_then(|v| v.get("costume"))
            .and_then(|v| v.as_object())
        {
            let mut cids: Vec<&String> = c_obj.keys().collect();
            cids.sort();
            for cid in cids {
                if let Some(allowed) = allowed_costume_keys {
                    if !allowed.contains(cid) {
                        continue;
                    }
                }
                if !seen_cids.insert(cid.clone()) {
                    continue;
                }
                if let Some(items_arr) = c_obj.get(cid).and_then(|v| v.as_array()) {
                    if items_arr.is_empty() {
                        continue;
                    }
                    let mut s: HashSet<String> = HashSet::new();
                    s.insert(format!("svt:{}", id));
                    for t in items_arr {
                        let tn = val_str(t.get("name"));
                        if !tn.is_empty() && tn != "unknown" {
                            s.insert(tn.clone());
                            if tn != "hasCostume" || include_has_costume {
                                trait_set.insert(tn);
                            }
                        }
                    }
                    for tn in &global_trait_adds {
                        if tn != "hasCostume" || include_has_costume {
                            s.insert(tn.clone());
                            trait_set.insert(tn.clone());
                        }
                    }
                    if let Some(cid_num) = resolve_costume_id(id, cid, costume_meta) {
                        if let Some(lc_adds) = lc_trait_adds.get(&cid_num) {
                            for tn in lc_adds {
                                if tn != "hasCostume" || include_has_costume {
                                    s.insert(tn.clone());
                                    trait_set.insert(tn.clone());
                                }
                            }
                        }
                    }
                    if include_has_costume {
                        s.insert("hasCostume".to_string());
                    } else {
                        s.remove("hasCostume");
                    }
                    let mut v: Vec<String> = s.into_iter().collect();
                    v.sort();
                    if v != ref_stage_vec {
                        *has_diff = true;
                    }
                    let cname = costume_labels
                        .get(cid)
                        .cloned()
                        .or_else(|| {
                            costume_meta
                                .and_then(|m| m.get(cid))
                                .and_then(|c| c.get("shortName").or_else(|| c.get("name")))
                                .and_then(|n| n.as_str())
                                .map(|s| format!("灵衣·{}", s))
                        })
                        .unwrap_or_else(|| "灵衣".to_string());
                    costume_variants.push((cname, v));
                }
            }
        }
    };

    collect_costume_variants(
        raw,
        &mut seen_costume_cids,
        &mut trait_set,
        &mut has_diff,
        &mut costume_variants,
    );
    if let Some(extra) = extra_raw_for_costumes {
        collect_costume_variants(
            extra,
            &mut seen_costume_cids,
            &mut trait_set,
            &mut has_diff,
            &mut costume_variants,
        );
    }

    if !include_has_costume {
        trait_set.remove("hasCostume");
    }

    if has_diff {
        if asc_sets.is_empty() {
            asc_sets.push(("默认", base_vec));
        }
        for (lbl, tvec) in asc_sets {
            if let Some(existing) = stage_traits.iter_mut().find(|x| x.traits == tvec) {
                existing.label = format!("{}/{}", existing.label, lbl);
            } else {
                stage_traits.push(StageTraitVariant {
                    label: lbl.to_string(),
                    traits: tvec,
                });
            }
        }
        for (clbl, tvec) in costume_variants {
            if let Some(existing) = stage_traits.iter_mut().find(|x| x.traits == tvec) {
                existing.label = format!("{}/{}", existing.label, clbl);
            } else {
                stage_traits.push(StageTraitVariant {
                    label: clbl,
                    traits: tvec,
                });
            }
        }
    }

    let mut traits: Vec<String> = trait_set.into_iter().collect();
    traits.sort();
    (traits, stage_traits)
}

struct SkillSummaryResult {
    buff_tags: Vec<BuffTag>,
    seen_buffs: HashSet<String>,
    bond_aura_bonus: f64,
    skill_special_targets: Vec<NpSpecialTarget>,
    self_np_charge: u32,
    conditional_self_np_charge: u32,
    conditional_slot_hints: Vec<String>,
}

fn compute_skill_summary(
    skills: &[&Value],
    trait_id_map: &HashMap<u32, String>,
    trait_names: &HashMap<String, String>,
    self_fields: &SelfFieldSources,
) -> SkillSummaryResult {
    let mut latest_skills: HashMap<u32, &Value> = HashMap::new();
    for sk in skills {
        let num = val_u32(sk.get("num"));
        if num == 0 {
            continue;
        }
        let prio = val_u32(sk.get("priority"));
        let sid = val_u32(sk.get("id"));
        match latest_skills.get(&num) {
            Some(prev) => {
                let pp = val_u32(prev.get("priority"));
                let pid = val_u32(prev.get("id"));
                if prio > pp || (prio == pp && sid > pid) {
                    latest_skills.insert(num, sk);
                }
            }
            None => {
                latest_skills.insert(num, sk);
            }
        }
    }

    let mut buff_tags: Vec<BuffTag> = Vec::new();
    let mut seen_buffs: HashSet<String> = HashSet::new();
    let mut bond_aura_bonus = 0.0_f64;
    let mut skill_special_targets: Vec<NpSpecialTarget> = Vec::new();
    let mut seen_skill_sp: HashSet<(String, String)> = HashSet::new();
    let mut self_np_charge: u32 = 0;
    let mut conditional_self_np_charge: u32 = 0;
    let mut conditional_slot_hints: Vec<String> = Vec::new();

    for num in [1u32, 2, 3] {
        let mut slot_latest_np: u32 = 0;
        if let Some(sk) = latest_skills.get(&num) {
            let sname = val_str(sk.get("name"));
            if let Some(fns) = sk.get("functions").and_then(|v| v.as_array()) {
                bond_aura_bonus += parse_functions_into_buffs(
                    fns,
                    "skill",
                    Some(num),
                    &sname,
                    trait_names,
                    self_fields,
                    &mut buff_tags,
                    &mut seen_buffs,
                );
                for f in fns {
                    extract_func_special_targets(
                        f,
                        Some("skill_buff"),
                        trait_id_map,
                        trait_names,
                        &mut skill_special_targets,
                        &mut seen_skill_sp,
                    );
                }
                slot_latest_np = extract_skill_self_np(sk);
            }
        }
        // Check alternate/stage-specific skill variants in the same slot (e.g. Melusine S3 1~2破 100% charge)
        let mut slot_branch_max_np = slot_latest_np;
        let mut slot_branch_name = String::new();
        for sk in skills {
            if val_u32(sk.get("num")) != num {
                continue;
            }
            let np = extract_skill_self_np(sk);
            if np > slot_branch_max_np {
                slot_branch_max_np = np;
                slot_branch_name = val_str(sk.get("name"));
            }
        }
        self_np_charge = self_np_charge.saturating_add(slot_latest_np);
        conditional_self_np_charge = conditional_self_np_charge.saturating_add(slot_branch_max_np);
        if slot_branch_max_np > slot_latest_np {
            conditional_slot_hints.push(format!(
                "技能{}({})分支 {}%",
                num, slot_branch_name, slot_branch_max_np
            ));
        }
    }

    SkillSummaryResult {
        buff_tags,
        seen_buffs,
        bond_aura_bonus,
        skill_special_targets,
        self_np_charge,
        conditional_self_np_charge,
        conditional_slot_hints,
    }
}

fn classify_discovered_material_category(
    id: u32,
    item_type: &str,
    background: &str,
) -> &'static str {
    if let Some(cat) = classify_item_category(id, item_type, background) {
        return cat;
    }
    if matches!(item_type, "eventItem" | "eventPoint" | "svtCoin") {
        return "other";
    }
    if matches!(id, 1000 | 6999 | 7999) {
        return "rare";
    }
    if item_type == "tdLvUp" || (7000..7200).contains(&id) {
        return "piece";
    }
    if (6000..6300).contains(&id) {
        return "gem";
    }
    if item_type == "skillLvUp" || (6500..7000).contains(&id) {
        return match background {
            "gold" => "mat_gold",
            "silver" => "mat_silver",
            _ => "mat_bronze",
        };
    }
    match background {
        "gold" => "mat_gold",
        "silver" => "mat_silver",
        "bronze" => "mat_bronze",
        _ => "other",
    }
}

fn parse_material_stages(
    raw: &Value,
    field: &str,
    stage_keys: &[&str],
    known_item_ids: &HashSet<u32>,
    discovered_items: &mut HashMap<u32, MasterItem>,
    jp_names: &JpNamesCatalog,
    is_jp_source: bool,
) -> Vec<MaterialStageCost> {
    let Some(obj) = raw.get(field).and_then(|v| v.as_object()) else {
        return Vec::new();
    };
    if obj.is_empty() {
        return Vec::new();
    }

    let mut stages = Vec::with_capacity(stage_keys.len());
    for key in stage_keys {
        let Some(stage_val) = obj.get(*key) else {
            continue;
        };
        let qp = val_u64(stage_val.get("qp"));
        let mut stage_items = Vec::new();
        if let Some(arr) = stage_val.get("items").and_then(|v| v.as_array()) {
            for entry in arr {
                let amount = val_u32(entry.get("amount"));
                let item_obj = entry.get("item");
                let item_id = item_obj
                    .map(|io| val_u32(io.get("id")))
                    .filter(|&id| id > 0)
                    .unwrap_or_else(|| val_u32(entry.get("id")));
                if item_id == 0 || amount == 0 {
                    continue;
                }
                stage_items.push(MaterialCostItem {
                    id: item_id,
                    amount,
                });

                if !known_item_ids.contains(&item_id) && !discovered_items.contains_key(&item_id) {
                    if let Some(io) = item_obj {
                        let raw_name = val_str(io.get("name"));
                        let icon = val_str(io.get("icon"));
                        let bg = val_str(io.get("background"));
                        let itype = val_str(io.get("type"));
                        if !raw_name.is_empty() || !icon.is_empty() {
                            let name = if is_jp_source {
                                jp_names
                                    .items
                                    .get(&item_id.to_string())
                                    .cloned()
                                    .unwrap_or_else(|| normalize_jp_kanji_to_sc(&raw_name))
                            } else {
                                raw_name
                            };
                            let cat = classify_discovered_material_category(item_id, &itype, &bg);
                            discovered_items.insert(
                                item_id,
                                MasterItem {
                                    id: item_id,
                                    name,
                                    item_type: itype,
                                    category: cat.to_string(),
                                    icon,
                                    background: bg,
                                    ended_at: 0,
                                },
                            );
                        }
                    }
                }
            }
        }
        stages.push(MaterialStageCost {
            qp,
            items: stage_items,
        });
    }
    stages
}

struct BuildContext<'a> {
    now_ts: i64,
    true_names: &'a HashMap<String, String>,
    jp_names: &'a JpNamesCatalog,
    trait_names: &'a HashMap<String, String>,
    trait_id_map: &'a HashMap<u32, String>,
    quest_open_map: &'a HashMap<u32, i64>,
    costume_open_map: &'a HashMap<(u32, u32), CostumeOpenInfo>,
    equip_by_id: &'a HashMap<u32, &'a Value>,
    parsed_equip_by_id: &'a HashMap<u32, MasterEquip>,
    jp_equip_by_id: &'a HashMap<u32, &'a Value>,
    jp_parsed_equip_by_id: &'a HashMap<u32, MasterEquip>,
    transform_raw_map: &'a HashMap<u32, &'a Value>,
    known_item_ids: &'a HashSet<u32>,
}

fn build_single_servant(
    raw: &Value,
    jp_raw_opt: Option<&Value>,
    is_jp_only_servant: bool,
    ctx: &BuildContext<'_>,
    valentine_owner: &mut HashMap<u32, u32>,
    event_bonus_map: &mut HashMap<u32, (String, HashMap<u32, (f64, bool)>)>,
    discovered_items: &mut HashMap<u32, MasterItem>,
) -> (MasterServant, ServantDetail) {
    let id = val_u32(raw.get("id"));
    let collection_no = val_u32(raw.get("collectionNo"));
    let cn_name = val_str(raw.get("name"));
    let name = if is_jp_only_servant {
        ctx.jp_names
            .servants
            .get(&id.to_string())
            .cloned()
            .or_else(|| ctx.true_names.get(&id.to_string()).cloned())
            .unwrap_or_else(|| cn_name.clone())
    } else {
        ctx.true_names
            .get(&id.to_string())
            .cloned()
            .unwrap_or_else(|| cn_name.clone())
    };
    let class_name = val_str(raw.get("className"));
    let rarity = val_u32(raw.get("rarity"));
    let cost = val_u32(raw.get("cost"));
    let atk_base = val_u32(raw.get("atkBase"));
    let atk_max = val_u32(raw.get("atkMax"));
    let hp_base = val_u32(raw.get("hpBase"));
    let hp_max = val_u32(raw.get("hpMax"));
    let attribute = val_str(raw.get("attribute"));
    let gender = val_str(raw.get("gender"));
    let star_absorb = val_u32(raw.get("starAbsorb"));
    let star_gen = val_u32(raw.get("starGen"));
    let instant_death_chance = val_u32(raw.get("instantDeathChance"));
    let cards: Vec<String> = raw
        .get("cards")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .map(|c| normalize_card(Some(c)).to_string())
                .collect()
        })
        .unwrap_or_default();

    let atk_growth: Vec<u32> = raw
        .get("atkGrowth")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().map(|x| val_u32(Some(x))).collect())
        .unwrap_or_default();
    let hp_growth: Vec<u32> = raw
        .get("hpGrowth")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().map(|x| val_u32(Some(x))).collect())
        .unwrap_or_default();
    let atk_lv90 = atk_growth.get(89).copied().unwrap_or(atk_max);
    let hp_lv90 = hp_growth.get(89).copied().unwrap_or(hp_max);
    let atk_lv100 = atk_growth.get(99).copied().unwrap_or(atk_lv90);
    let hp_lv100 = hp_growth.get(99).copied().unwrap_or(hp_lv90);
    let atk_lv120 = atk_growth.get(119).copied().unwrap_or(atk_lv100);
    let hp_lv120 = hp_growth.get(119).copied().unwrap_or(hp_lv100);

    let mut hits: HashMap<String, u32> = HashMap::new();
    if let Some(hd) = raw.get("hitsDistribution").and_then(|v| v.as_object()) {
        for (k, arr) in hd {
            let cname = match k.as_str() {
                "1" | "arts" => "arts",
                "2" | "buster" => "buster",
                "3" | "quick" => "quick",
                "4" | "extra" => "extra",
                _ => continue,
            };
            let cnt = arr.as_array().map(|a| a.len() as u32).unwrap_or(0);
            hits.insert(cname.to_string(), cnt);
        }
    }

    let mut np_rate: HashMap<String, f64> = HashMap::new();
    if let Some(first_np) = raw
        .get("noblePhantasms")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
    {
        if let Some(ng) = first_np.get("npGain").and_then(|v| v.as_object()) {
            for (k, arr) in ng {
                let key_norm = if k == "defence" { "def" } else { k.as_str() };
                if let Some(v0) = arr
                    .as_array()
                    .and_then(|a| a.first())
                    .and_then(|x| x.as_f64())
                {
                    np_rate.insert(key_norm.to_string(), v0 / 100.0);
                }
            }
        }
    }

    let illustrator = raw
        .get("profile")
        .and_then(|p| p.get("illustrator"))
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let cv = raw
        .get("profile")
        .and_then(|p| p.get("cv"))
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();

    let default_avail = if is_jp_only_servant { "jp_only" } else { "cn" };
    let mut has_upcoming_cn_content = false;
    let mut has_jp_upgrade = false;
    let mut upcoming_costume_open_at: Option<i64> = None;

    // --- Costume classification ---
    let raw_has_hc = raw_has_costume_trait(raw);
    let cmeta = raw
        .get("profile")
        .and_then(|p| p.get("costume"))
        .and_then(|c| c.as_object());
    let jp_cmeta = jp_raw_opt
        .and_then(|j| j.get("profile"))
        .and_then(|p| p.get("costume"))
        .and_then(|c| c.as_object());

    // Collect all costume keys declared on primary raw (charaGraph.costume, profile.costume, ascensionAdd.costume)
    let mut all_primary_costume_keys: Vec<String> = Vec::new();
    let mut primary_costume_key_set: HashSet<String> = HashSet::new();
    let mut push_ckey = |k: &String| {
        if primary_costume_key_set.insert(k.clone()) {
            all_primary_costume_keys.push(k.clone());
        }
    };
    if let Some(costumes) = raw
        .get("extraAssets")
        .and_then(|ea| ea.get("charaGraph"))
        .and_then(|cg| cg.get("costume"))
        .and_then(|v| v.as_object())
    {
        let mut keys: Vec<&String> = costumes.keys().collect();
        keys.sort();
        for k in keys {
            push_ckey(k);
        }
    }
    if let Some(m) = cmeta {
        let mut keys: Vec<&String> = m.keys().collect();
        keys.sort();
        for k in keys {
            push_ckey(k);
        }
    }
    if let Some(c_obj) = raw
        .get("ascensionAdd")
        .and_then(|v| v.get("individuality"))
        .and_then(|v| v.get("costume"))
        .and_then(|v| v.as_object())
    {
        let mut keys: Vec<&String> = c_obj.keys().collect();
        keys.sort();
        for k in keys {
            push_ckey(k);
        }
    }

    let mut costume_status: HashMap<String, (String, Option<i64>)> = HashMap::new();
    let mut costume_labels: HashMap<String, String> = HashMap::new();
    let mut cn_open_costume_keys: HashSet<String> = HashSet::new();

    for cid in &all_primary_costume_keys {
        let cid_num = resolve_costume_id(id, cid, cmeta);
        let open_info = cid_num.and_then(|cn| ctx.costume_open_map.get(&(id, cn)));
        let label = cmeta
            .and_then(|m| m.get(cid))
            .and_then(|c| c.get("shortName").or_else(|| c.get("name")))
            .and_then(|n| n.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| format!("灵衣·{}", s))
            .or_else(|| {
                open_info
                    .and_then(|info| info.label.as_ref())
                    .map(|s| format!("灵衣·{}", s))
            })
            .or_else(|| {
                jp_cmeta
                    .and_then(|m| m.get(cid))
                    .and_then(|c| c.get("shortName").or_else(|| c.get("name")))
                    .and_then(|n| n.as_str())
                    .filter(|s| !s.is_empty())
                    .map(|s| format!("灵衣·{}", s))
            })
            .unwrap_or_else(|| "灵衣".to_string());
        costume_labels.insert(cid.clone(), label);

        if is_jp_only_servant {
            costume_status.insert(cid.clone(), ("jp_only".to_string(), None));
            cn_open_costume_keys.insert(cid.clone());
            continue;
        }

        // Determine CN costume openedAt from: profile.costume.openedAt -> profile.costume.condQuestId -> nice_shop/nice_war map
        let direct_opened = cmeta
            .and_then(|m| m.get(cid))
            .and_then(|c| c.get("openedAt"))
            .and_then(|v| v.as_i64())
            .filter(|&t| t > 0);
        let quest_opened = cmeta
            .and_then(|m| m.get(cid))
            .and_then(|c| c.get("condQuestId"))
            .and_then(|v| v.as_u64())
            .filter(|&q| q > 0)
            .and_then(|q| ctx.quest_open_map.get(&(q as u32)).copied());
        let map_opened = open_info.map(|info| info.opened_at);
        let ts_opt = direct_opened.or(quest_opened).or(map_opened);

        let (av, open_at) = match ts_opt {
            Some(ts) if ts > ctx.now_ts => {
                let oa = if ts < PLACEHOLDER_FUTURE_TS {
                    Some(ts)
                } else {
                    None
                };
                has_upcoming_cn_content = true;
                if let Some(t) = oa {
                    upcoming_costume_open_at = Some(match upcoming_costume_open_at {
                        Some(prev) => prev.min(t),
                        None => t,
                    });
                }
                ("cn_upcoming".to_string(), oa)
            }
            Some(_) => ("cn".to_string(), None),
            None => {
                if !raw_has_hc {
                    // Preloaded asset in CN (e.g. Olga Marie 4000100 costume 4000130) without hasCostume trait in CN!
                    has_upcoming_cn_content = true;
                    ("cn_upcoming".to_string(), None)
                } else {
                    ("cn".to_string(), None)
                }
            }
        };

        if av == "cn" {
            cn_open_costume_keys.insert(cid.clone());
        }
        costume_status.insert(cid.clone(), (av, open_at));
    }

    // Build chara_graphs (ascension + CN/upcoming costumes + JP-only extra costumes)
    let mut chara_graphs: Vec<CharaGraphEntry> = Vec::new();
    let mut added_costume_graphs: HashSet<String> = HashSet::new();
    if let Some(cg) = raw.get("extraAssets").and_then(|ea| ea.get("charaGraph")) {
        if let Some(asc) = cg.get("ascension").and_then(|v| v.as_object()) {
            for (st, lbl) in [("1", "初始"), ("2", "一破"), ("3", "三破"), ("4", "满破")] {
                if let Some(url) = asc.get(st).and_then(|x| x.as_str()) {
                    if !url.is_empty() {
                        chara_graphs.push(CharaGraphEntry {
                            stage: st.to_string(),
                            label: lbl.to_string(),
                            url: url.to_string(),
                            availability: default_avail.to_string(),
                            open_at: None,
                        });
                    }
                }
            }
        }
        if let Some(costumes) = cg.get("costume").and_then(|v| v.as_object()) {
            let mut cids: Vec<&String> = costumes.keys().collect();
            cids.sort();
            for cid in cids {
                if let Some(url) = costumes.get(cid).and_then(|x| x.as_str()) {
                    if !url.is_empty() {
                        let (av, oa) = costume_status
                            .get(cid)
                            .cloned()
                            .unwrap_or_else(|| (default_avail.to_string(), None));
                        let mut lbl = costume_labels
                            .get(cid)
                            .cloned()
                            .unwrap_or_else(|| "灵衣".to_string());
                        if av == "jp_only" {
                            if let Some(zh) = ctx.jp_names.costumes.get(cid) {
                                lbl = if zh.starts_with("灵衣") {
                                    zh.clone()
                                } else {
                                    format!("灵衣·{}", zh)
                                };
                            }
                        }
                        chara_graphs.push(CharaGraphEntry {
                            stage: format!("costume:{}", cid),
                            label: lbl,
                            url: url.to_string(),
                            availability: av,
                            open_at: oa,
                        });
                        added_costume_graphs.insert(cid.clone());
                    }
                }
            }
        }
    }

    // Merge JP-only extra costumes on CN servants
    let mut has_jp_only_costume = false;
    if !is_jp_only_servant {
        if let Some(jp_raw) = jp_raw_opt {
            if let Some(jp_costumes) = jp_raw
                .get("extraAssets")
                .and_then(|ea| ea.get("charaGraph"))
                .and_then(|cg| cg.get("costume"))
                .and_then(|v| v.as_object())
            {
                let mut jp_cids: Vec<&String> = jp_costumes.keys().collect();
                jp_cids.sort();
                for cid in jp_cids {
                    if primary_costume_key_set.contains(cid) || added_costume_graphs.contains(cid) {
                        continue;
                    }
                    if let Some(url) = jp_costumes.get(cid).and_then(|x| x.as_str()) {
                        if !url.is_empty() {
                            let lbl = ctx
                                .jp_names
                                .costumes
                                .get(cid)
                                .map(|zh| {
                                    if zh.starts_with("灵衣") {
                                        zh.clone()
                                    } else {
                                        format!("灵衣·{}", zh)
                                    }
                                })
                                .unwrap_or_else(|| {
                                    jp_cmeta
                                        .and_then(|m| m.get(cid))
                                        .and_then(|c| c.get("shortName").or_else(|| c.get("name")))
                                        .and_then(|n| n.as_str())
                                        .filter(|s| !s.is_empty())
                                        .map(|s| format!("灵衣·{}", s))
                                        .unwrap_or_else(|| "灵衣".to_string())
                                });
                            costume_labels.entry(cid.clone()).or_insert_with(|| lbl.clone());
                            chara_graphs.push(CharaGraphEntry {
                                stage: format!("costume:{}", cid),
                                label: lbl,
                                url: url.to_string(),
                                availability: "jp_only".to_string(),
                                open_at: None,
                            });
                            added_costume_graphs.insert(cid.clone());
                            has_jp_only_costume = true;
                            has_jp_upgrade = true;
                        }
                    }
                }
            }
            if let Some(jp_c_obj) = jp_raw
                .get("ascensionAdd")
                .and_then(|v| v.get("individuality"))
                .and_then(|v| v.get("costume"))
                .and_then(|v| v.as_object())
            {
                for cid in jp_c_obj.keys() {
                    if !primary_costume_key_set.contains(cid) {
                        has_jp_only_costume = true;
                        has_jp_upgrade = true;
                    }
                }
            }
        }
    }

    if let Some(veq) = raw.get("valentineEquip").and_then(|v| v.as_array()) {
        for x in veq {
            let ce_id = val_u32(Some(x));
            if ce_id > 0 {
                valentine_owner.entry(ce_id).or_insert(id);
            }
        }
    }

    // Extract event-specific servant bond bonuses from extraPassive (CN servants only)
    if !is_jp_only_servant {
        if let Some(eps) = raw.get("extraPassive").and_then(|v| v.as_array()) {
            for ep in eps {
                let ep_name = val_str(ep.get("name"));
                let det = val_str(ep.get("detail"));
                if det.contains("梦火") || ep_name == "梦火的引导" {
                    continue;
                }
                let event_id = ep
                    .get("extraPassive")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                    .and_then(|x| x.get("eventId"))
                    .and_then(|x| x.as_u64())
                    .unwrap_or(0) as u32;
                if event_id == 0 {
                    continue;
                }
                let mut best_bonus = 0.0_f64;
                let mut is_party_aura = false;
                if let Some(fns) = ep.get("functions").and_then(|v| v.as_array()) {
                    for f in fns {
                        if val_str(f.get("funcType")) != "servantFriendshipUp" {
                            continue;
                        }
                        let rate = f
                            .get("svals")
                            .and_then(|v| v.as_array())
                            .and_then(|a| a.first())
                            .and_then(|x| x.get("RateCount"))
                            .and_then(|x| x.as_f64())
                            .unwrap_or(0.0);
                        if rate > 0.0 {
                            let ratio = rate / 1000.0;
                            let t = val_str(f.get("funcTargetType"));
                            let party =
                                t == "ptAll" || t == "ptFull" || t == "ptAllIndiv";
                            if ratio > best_bonus {
                                best_bonus = ratio;
                                is_party_aura = party;
                            }
                        }
                    }
                }
                if best_bonus > 0.0 {
                    let ev_name = extract_event_title_from_detail(&det)
                        .unwrap_or_else(|| format!("活动 #{}", event_id));
                    let entry = event_bonus_map
                        .entry(event_id)
                        .or_insert_with(|| (ev_name, HashMap::new()));
                    let prev = entry.1.entry(id).or_insert((0.0, false));
                    if best_bonus > prev.0 {
                        *prev = (best_bonus, is_party_aura);
                    }
                }
            }
        }
    }

    let face = raw
        .get("extraAssets")
        .and_then(|ea| ea.get("faces"))
        .and_then(|f| f.get("ascension"))
        .and_then(|a| a.as_object())
        .and_then(|obj| obj.get("4").or_else(|| obj.values().next()))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let bond_growth: Vec<u64> = raw
        .get("bondGrowth")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().map(|x| val_u64(Some(x))).collect())
        .unwrap_or_default();

    // --- Traits & Stage Traits (CN-current vs JP/future) ---
    let has_costume = if is_jp_only_servant {
        raw_has_hc || !all_primary_costume_keys.is_empty()
    } else if !all_primary_costume_keys.is_empty() {
        !cn_open_costume_keys.is_empty()
    } else {
        raw_has_hc
    };

    let jp_raw_has_hc = jp_raw_opt.map(raw_has_costume_trait).unwrap_or(false);
    if !is_jp_only_servant && !has_costume && jp_raw_has_hc {
        has_jp_upgrade = true;
    }

    let (traits, stage_traits) = compute_traits_and_stages(
        id,
        raw,
        None,
        if is_jp_only_servant {
            None
        } else {
            Some(&cn_open_costume_keys)
        },
        has_costume,
        &costume_labels,
    );

    // --- Skills (CN-open, CN-upcoming, and JP-only additions) ---
    let primary_raw_skills: Vec<&Value> = raw
        .get("skills")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().collect())
        .unwrap_or_default();

    let mut primary_skill_ids: HashSet<u32> = HashSet::new();
    let mut cn_open_raw_skills: Vec<&Value> = Vec::new();
    let mut all_future_raw_skills: Vec<&Value> = Vec::new();

    // Precompute min priority per skill num across primary + JP skills so is_strengthened is accurate
    let mut skill_num_min_prio: HashMap<u32, u32> = HashMap::new();
    for sk in &primary_raw_skills {
        let num = val_u32(sk.get("num"));
        let prio = val_u32(sk.get("priority"));
        if num > 0 {
            skill_num_min_prio
                .entry(num)
                .and_modify(|m| {
                    if prio < *m {
                        *m = prio;
                    }
                })
                .or_insert(prio);
        }
    }

    let mut jp_extra_raw_skills: Vec<&Value> = Vec::new();
    if !is_jp_only_servant {
        for sk in &primary_raw_skills {
            primary_skill_ids.insert(val_u32(sk.get("id")));
        }
        if let Some(jp_raw) = jp_raw_opt {
            if let Some(jp_skills) = jp_raw.get("skills").and_then(|v| v.as_array()) {
                for sk in jp_skills {
                    let sid = val_u32(sk.get("id"));
                    let num = val_u32(sk.get("num"));
                    if sid > 0 && num > 0 && !primary_skill_ids.contains(&sid) {
                        jp_extra_raw_skills.push(sk);
                        has_jp_upgrade = true;
                        let prio = val_u32(sk.get("priority"));
                        skill_num_min_prio
                            .entry(num)
                            .and_modify(|m| {
                                if prio < *m {
                                    *m = prio;
                                }
                            })
                            .or_insert(prio);
                    }
                }
            }
        }
    }

    let mut skill_details: Vec<ServantSkillDetail> = Vec::new();
    let push_skill_detail = |sk: &Value,
                             availability: String,
                             cond_quest_id: u32,
                             open_at: Option<i64>,
                             out: &mut Vec<ServantSkillDetail>| {
        let num = val_u32(sk.get("num"));
        if num == 0 {
            return;
        }
        let prio = val_u32(sk.get("priority"));
        let strength_status = val_u32(sk.get("strengthStatus"));
        let detail_str = val_str(sk.get("detail"));
        let min_p = skill_num_min_prio.get(&num).copied().unwrap_or(prio);

        // Distinguish true rank-up strengthenings from ascension/costume form-switching skills
        // (e.g. U-Olga Marie 4000100, Ptolemy 205000, Melusine 304800, Mash 800100).
        let (is_strengthened, form_label) = if id == 800100 {
            // Mash Kyrielight: Standard / Ortinax / Paladin multi-form skills
            if prio == 7 || prio == 10 {
                (false, "帕拉丁".to_string())
            } else if cond_quest_id == 3000124 {
                (false, "奥尔特瑙斯".to_string())
            } else if cond_quest_id == 3000607 || cond_quest_id == 3001301 {
                (true, "奥尔特瑙斯(强化)".to_string())
            } else if cond_quest_id == 1000624 {
                (true, "常规(强化)".to_string())
            } else {
                (false, "常规".to_string())
            }
        } else if strength_status == 0 && cond_quest_id == 0 && !detail_str.contains('▲') {
            // Ascension-switched variant (not a rank-up quest)
            let fl = if matches!(id, 4000100 | 205000 | 304800) {
                if prio <= 1 {
                    "1~2再临".to_string()
                } else {
                    "3再临".to_string()
                }
            } else if prio > min_p {
                format!("形态{}", prio)
            } else {
                String::new()
            };
            (false, fl)
        } else {
            let strengthened =
                prio > min_p || strength_status >= 2 || detail_str.contains('▲');
            (strengthened, String::new())
        };

        let cool_down: Vec<u32> = sk
            .get("coolDown")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().map(|x| val_u32(Some(x))).collect())
            .unwrap_or_default();
        let scalings = sk
            .get("functions")
            .and_then(|v| v.as_array())
            .map(|fns| extract_skill_scalings(fns, ctx.trait_names))
            .unwrap_or_default();
        let sk_id = val_u32(sk.get("id"));
        let sk_name = if availability == "jp_only" {
            ctx.jp_names
                .skills
                .get(&sk_id.to_string())
                .cloned()
                .unwrap_or_else(|| val_str(sk.get("name")))
        } else {
            val_str(sk.get("name"))
        };
        out.push(ServantSkillDetail {
            id: sk_id,
            num,
            priority: prio,
            is_strengthened,
            name: sk_name,
            icon: val_str(sk.get("icon")),
            detail: detail_str,
            cool_down,
            scalings,
            availability,
            cond_quest_id,
            open_at,
            form_label,
        });
    };

    for sk in &primary_raw_skills {
        let cond_quest_id = val_u32(sk.get("condQuestId"));
        let (av, open_at) = if is_jp_only_servant {
            ("jp_only".to_string(), None)
        } else {
            let (a, oa) = classify_quest_availability(cond_quest_id, ctx.quest_open_map, ctx.now_ts);
            if a == "cn_upcoming" {
                has_upcoming_cn_content = true;
            }
            (a, oa)
        };
        if is_jp_only_servant || av == "cn" {
            cn_open_raw_skills.push(sk);
        }
        all_future_raw_skills.push(sk);
        push_skill_detail(sk, av, cond_quest_id, open_at, &mut skill_details);
    }

    for sk in &jp_extra_raw_skills {
        let cond_quest_id = val_u32(sk.get("condQuestId"));
        all_future_raw_skills.push(sk);
        push_skill_detail(sk, "jp_only".to_string(), cond_quest_id, None, &mut skill_details);
    }

    skill_details.sort_by(|a, b| {
        a.num
            .cmp(&b.num)
            .then(b.priority.cmp(&a.priority))
            .then(b.id.cmp(&a.id))
    });

    // --- Noble Phantasms (CN-open, CN-upcoming, and JP-only additions) ---
    let (mut np_forms, mut np_details, np_has_upcoming) = parse_servant_nps_with_availability(
        raw,
        ctx.trait_id_map,
        ctx.trait_names,
        ctx.quest_open_map,
        ctx.now_ts,
        if is_jp_only_servant { Some("jp_only") } else { None },
    );
    if np_has_upcoming {
        has_upcoming_cn_content = true;
    }
    for np in &mut np_details {
        if np.availability == "jp_only" {
            if let Some(zh_name) = ctx.jp_names.nps.get(&np.id.to_string()) {
                np.name = zh_name.clone();
            }
        }
    }
    for nf in &mut np_forms {
        if is_jp_only_servant {
            if let Some(zh_name) = ctx.jp_names.nps.get(&nf.id.to_string()) {
                nf.name = zh_name.clone();
            }
        }
    }

    // Collect battlefield traits that this servant can grant themselves (via active skills or active NPs)
    let mut cn_self_fields = SelfFieldSources::default();
    for sk in &cn_open_raw_skills {
        if let Some(fns) = sk.get("functions").and_then(|v| v.as_array()) {
            collect_granted_fields_from_functions(
                fns,
                ctx.trait_id_map,
                &mut cn_self_fields.skill_fields,
            );
        }
    }
    if let Some(nps) = raw.get("noblePhantasms").and_then(|v| v.as_array()) {
        let active_np_ids: HashSet<u32> = np_forms.iter().map(|f| f.id).collect();
        for np in nps {
            let np_id = val_u32(np.get("id"));
            if !active_np_ids.is_empty() && !active_np_ids.contains(&np_id) {
                continue;
            }
            if let Some(fns) = np.get("functions").and_then(|v| v.as_array()) {
                collect_granted_fields_from_functions(
                    fns,
                    ctx.trait_id_map,
                    &mut cn_self_fields.np_fields,
                );
            }
        }
    }

    let mut cn_skill_sum = compute_skill_summary(
        &cn_open_raw_skills,
        ctx.trait_id_map,
        ctx.trait_names,
        &cn_self_fields,
    );

    let mut jp_extra_raw_nps: Vec<&Value> = Vec::new();
    if !is_jp_only_servant {
        let cn_np_ids: HashSet<u32> = np_details.iter().map(|n| n.id).collect();
        if let Some(jp_raw) = jp_raw_opt {
            if let Some(jp_nps) = jp_raw.get("noblePhantasms").and_then(|v| v.as_array()) {
                for np in jp_nps {
                    let np_id = val_u32(np.get("id"));
                    if np_id > 0 && !cn_np_ids.contains(&np_id) {
                        let cond_quest_id = val_u32(np.get("condQuestId"));
                        let mut np_det = parse_single_np_detail(
                            np,
                            ctx.trait_id_map,
                            ctx.trait_names,
                            "jp_only".to_string(),
                            cond_quest_id,
                            None,
                        );
                        if let Some(zh_name) = ctx.jp_names.nps.get(&np_det.id.to_string()) {
                            np_det.name = zh_name.clone();
                        }
                        np_details.push(np_det);
                        jp_extra_raw_nps.push(np);
                        has_jp_upgrade = true;
                    }
                }
            }
        }
        if !jp_extra_raw_nps.is_empty() {
            np_details.sort_by(|a, b| {
                (if a.is_switchable { 1 } else { 0 })
                    .cmp(&(if b.is_switchable { 1 } else { 0 }))
                    .then(b.priority.cmp(&a.priority))
                    .then(b.is_strengthened.cmp(&a.is_strengthened))
                    .then(b.id.cmp(&a.id))
            });
        }
    }

    // Build multi-form / costume / transform profiles for ServantDetail
    let mut forms: Vec<ServantFormProfile> = Vec::new();
    let existing_sk_ids: HashSet<u32> = skill_details.iter().map(|s| s.id).collect();
    let existing_np_ids: HashSet<u32> = np_details.iter().map(|n| n.id).collect();
    let filter_ids = |ids: &[u32], set: &HashSet<u32>| -> Vec<u32> {
        ids.iter().copied().filter(|x| set.contains(x)).collect()
    };

    let mut alt_total_np_bonus: Option<u32> = None;
    let mut alt_np_forms_extra: Vec<NpFormSummary> = Vec::new();

    if id == 800100 {
        // Mash Kyrielight: 3 distinct story/costume forms (Paladin / Ortinax / Classic Part 1)
        let paladin_sk = filter_ids(&[2476450, 970660, 133550], &existing_sk_ids);
        let paladin_np = filter_ids(&[800197, 800107, 800108], &existing_np_ids);
        if !paladin_sk.is_empty() || !paladin_np.is_empty() {
            forms.push(ServantFormProfile {
                key: "paladin".to_string(),
                label: "圣骑士·帕拉丁".to_string(),
                subtitle: "奏章Ⅳ（盾/剑双宝具）".to_string(),
                class_name: class_name.clone(),
                skill_ids: paladin_sk,
                np_ids: paladin_np,
            });
        }
        let ortinax_sk =
            filter_ids(&[744450, 460250, 2162350, 459550, 457000], &existing_sk_ids);
        let ortinax_np = filter_ids(&[800196, 800106, 800105], &existing_np_ids);
        if !ortinax_sk.is_empty() || !ortinax_np.is_empty() {
            forms.push(ServantFormProfile {
                key: "ortinax".to_string(),
                label: "奥尔特瑙斯（灵衣）".to_string(),
                subtitle: "第二部异闻带灵衣".to_string(),
                class_name: class_name.clone(),
                skill_ids: ortinax_sk,
                np_ids: ortinax_np,
            });
        }
        let classic_sk = filter_ids(&[236000, 2000, 133000, 1000], &existing_sk_ids);
        let classic_np = filter_ids(&[800104, 800101], &existing_np_ids);
        if !classic_sk.is_empty() || !classic_np.is_empty() {
            forms.push(ServantFormProfile {
                key: "classic".to_string(),
                label: "常规形态（第一部）".to_string(),
                subtitle: "第一部默认灵基".to_string(),
                class_name: class_name.clone(),
                skill_ids: classic_sk,
                np_ids: classic_np,
            });
        }
    } else if id == 205000 {
        // Ptolemaios: dynamically derive card & target labels from bound NP data so labels never drift
        let day_sk = filter_ids(&[2282550, 2283550, 2281650], &existing_sk_ids);
        let day_np = filter_ids(&[205001], &existing_np_ids);
        let night_sk = filter_ids(&[2282550, 2283550, 2281675], &existing_sk_ids);
        let night_np = filter_ids(&[205002], &existing_np_ids);
        let np_desc = |np_id: u32| -> (&'static str, &'static str, &'static str) {
            if let Some(np) = np_details.iter().find(|n| n.id == np_id) {
                let card_s = match np.card.as_str() {
                    "buster" => "红",
                    "arts" => "蓝",
                    "quick" => "绿",
                    _ => "",
                };
                let tgt_short = match np.target_type.as_str() {
                    "single" => "单",
                    "aoe" => "群",
                    _ => "辅",
                };
                let tgt_long = match np.target_type.as_str() {
                    "single" => "单体",
                    "aoe" => "全体",
                    _ => "辅助",
                };
                (card_s, tgt_short, tgt_long)
            } else {
                ("", "", "")
            }
        };
        if !day_np.is_empty() && !night_np.is_empty() {
            let (dc, dts, dtl) = np_desc(day_np[0]);
            let (nc, nts, ntl) = np_desc(night_np[0]);
            forms.push(ServantFormProfile {
                key: "day".to_string(),
                label: format!("青年·{}{}(1~2破)", dc, dts),
                subtitle: format!("昼形态 / {}{}宝具", dtl, dc),
                class_name: class_name.clone(),
                skill_ids: day_sk,
                np_ids: day_np,
            });
            forms.push(ServantFormProfile {
                key: "night".to_string(),
                label: format!("老年·{}{}(3破)", nc, nts),
                subtitle: format!("夜形态 / {}{}宝具", ntl, nc),
                class_name: class_name.clone(),
                skill_ids: night_sk,
                np_ids: night_np,
            });
        }
    } else if let Some(alt_raw) = ctx.transform_raw_map.get(&id) {
        // Cross-ID transformation (Jekyll <-> Hyde, Aoko <-> Super Aoko)
        let base_sk_ids: Vec<u32> = skill_details.iter().map(|s| s.id).collect();
        let base_np_ids: Vec<u32> = np_details.iter().map(|n| n.id).collect();
        let alt_class = val_str(alt_raw.get("className"));
        let mut alt_sk_ids: Vec<u32> = Vec::new();
        let mut alt_slot_max_np: HashMap<u32, u32> = HashMap::new();
        if let Some(alt_skills) = alt_raw.get("skills").and_then(|v| v.as_array()) {
            for sk in alt_skills {
                let num = val_u32(sk.get("num"));
                if num == 0 {
                    continue;
                }
                let sid = val_u32(sk.get("id"));
                let prio = val_u32(sk.get("priority"));
                let detail_str = val_str(sk.get("detail"));
                let cool_down: Vec<u32> = sk
                    .get("coolDown")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().map(|x| val_u32(Some(x))).collect())
                    .unwrap_or_default();
                let scalings = sk
                    .get("functions")
                    .and_then(|v| v.as_array())
                    .map(|fns| extract_skill_scalings(fns, ctx.trait_names))
                    .unwrap_or_default();
                let np_val = extract_skill_self_np(sk);
                let e = alt_slot_max_np.entry(num).or_insert(0);
                if np_val > *e {
                    *e = np_val;
                }
                if !skill_details.iter().any(|x| x.id == sid) {
                    skill_details.push(ServantSkillDetail {
                        id: sid,
                        num,
                        priority: prio,
                        is_strengthened: detail_str.contains('▲'),
                        name: val_str(sk.get("name")),
                        icon: val_str(sk.get("icon")),
                        detail: detail_str,
                        cool_down,
                        scalings,
                        availability: default_avail.to_string(),
                        cond_quest_id: val_u32(sk.get("condQuestId")),
                        open_at: None,
                        form_label: "变身形态".to_string(),
                    });
                }
                alt_sk_ids.push(sid);
            }
        }
        let alt_total_np: u32 = alt_slot_max_np.values().copied().sum();
        alt_total_np_bonus = Some(alt_total_np);
        if alt_total_np > cn_skill_sum.conditional_self_np_charge {
            cn_skill_sum.conditional_self_np_charge = alt_total_np;
            cn_skill_sum
                .conditional_slot_hints
                .push(format!("变身形态可达 {}%", alt_total_np));
        }
        let (alt_forms, alt_nps, _) = parse_servant_nps_with_availability(
            alt_raw,
            ctx.trait_id_map,
            ctx.trait_names,
            ctx.quest_open_map,
            ctx.now_ts,
            Some(default_avail),
        );
        for mut af in alt_forms {
            af.is_switchable = true;
            if !np_forms.iter().any(|x| x.id == af.id) {
                alt_np_forms_extra.push(af.clone());
                np_forms.push(af);
            }
        }
        let mut alt_np_ids: Vec<u32> = Vec::new();
        for np in alt_nps {
            alt_np_ids.push(np.id);
            if !np_details.iter().any(|x| x.id == np.id) {
                np_details.push(np);
            }
        }
        let (alt_label, alt_sub) = if id == 600700 {
            ("海德形态（狂阶变身）", "宝具变身后形态")
        } else {
            ("超级青子（宝具变身）", "宝具变身后形态")
        };
        forms.push(ServantFormProfile {
            key: "normal".to_string(),
            label: "通常形态".to_string(),
            subtitle: "初始灵基状态".to_string(),
            class_name: class_name.clone(),
            skill_ids: base_sk_ids,
            np_ids: base_np_ids,
        });
        forms.push(ServantFormProfile {
            key: "transformed".to_string(),
            label: alt_label.to_string(),
            subtitle: alt_sub.to_string(),
            class_name: if alt_class.is_empty() {
                class_name.clone()
            } else {
                alt_class
            },
            skill_ids: alt_sk_ids,
            np_ids: alt_np_ids,
        });
    } else if np_forms.len() > 1 {
        for (idx, f) in np_forms.iter().enumerate() {
            let card_cn = match f.card.as_str() {
                "buster" => "红",
                "arts" => "蓝",
                "quick" => "绿",
                _ => "",
            };
            let tgt_cn = match f.target_type.as_str() {
                "single" => "单体",
                "aoe" => "群体",
                _ => "辅助",
            };
            forms.push(ServantFormProfile {
                key: format!("np_{}", f.id),
                label: format!(
                    "{}·{}{}",
                    card_cn,
                    tgt_cn,
                    if idx == 0 { "（默认）" } else { "（切换）" }
                ),
                subtitle: f.name.clone(),
                class_name: class_name.clone(),
                skill_ids: vec![],
                np_ids: vec![f.id],
            });
        }
    }

    // Parse buff tags from CN-active NP forms
    if let Some(nps) = raw.get("noblePhantasms").and_then(|v| v.as_array()) {
        let active_np_ids: HashSet<u32> = np_forms.iter().map(|f| f.id).collect();
        for np in nps {
            let np_id = val_u32(np.get("id"));
            if !active_np_ids.is_empty() && !active_np_ids.contains(&np_id) {
                continue;
            }
            let np_name = val_str(np.get("name"));
            if let Some(fns) = np.get("functions").and_then(|v| v.as_array()) {
                cn_skill_sum.bond_aura_bonus += parse_functions_into_buffs(
                    fns,
                    "np",
                    None,
                    &np_name,
                    ctx.trait_names,
                    &cn_self_fields,
                    &mut cn_skill_sum.buff_tags,
                    &mut cn_skill_sum.seen_buffs,
                );
            }
        }
    }

    let mut class_passives: Vec<ServantPassiveDetail> = Vec::new();
    if let Some(passives) = raw.get("classPassive").and_then(|v| v.as_array()) {
        for p in passives {
            let pname = val_str(p.get("name"));
            class_passives.push(ServantPassiveDetail {
                id: val_u32(p.get("id")),
                name: pname.clone(),
                icon: val_str(p.get("icon")),
                detail: val_str(p.get("detail")),
            });
            if let Some(fns) = p.get("functions").and_then(|v| v.as_array()) {
                cn_skill_sum.bond_aura_bonus += parse_functions_into_buffs(
                    fns,
                    "passive",
                    None,
                    &pname,
                    ctx.trait_names,
                    &cn_self_fields,
                    &mut cn_skill_sum.buff_tags,
                    &mut cn_skill_sum.seen_buffs,
                );
            }
        }
    }

    let mut append_passives: Vec<ServantPassiveDetail> = Vec::new();
    if let Some(appends) = raw.get("appendPassive").and_then(|v| v.as_array()) {
        for ap in appends {
            if let Some(sk) = ap.get("skill") {
                append_passives.push(ServantPassiveDetail {
                    id: val_u32(sk.get("id")),
                    name: val_str(sk.get("name")),
                    icon: val_str(sk.get("icon")),
                    detail: val_str(sk.get("detail")),
                });
            }
        }
    }

    let bond_equip_id_raw = val_u32(raw.get("bondEquip"));
    let mut bond_equip_name = String::new();
    let mut bond_equip_detail = String::new();
    let mut bond_equip_face = String::new();
    let primary_beq_raw: Option<&Value> = if bond_equip_id_raw > 0 {
        let parsed_opt = if is_jp_only_servant {
            ctx.jp_parsed_equip_by_id
                .get(&bond_equip_id_raw)
                .or_else(|| ctx.parsed_equip_by_id.get(&bond_equip_id_raw))
        } else {
            ctx.parsed_equip_by_id
                .get(&bond_equip_id_raw)
                .or_else(|| ctx.jp_parsed_equip_by_id.get(&bond_equip_id_raw))
        };
        if let Some(beq_parsed) = parsed_opt {
            bond_equip_name = beq_parsed.name.clone();
            bond_equip_detail = beq_parsed.detail.clone();
            bond_equip_face = beq_parsed.face.clone();
        }
        let raw_opt = if is_jp_only_servant {
            ctx.jp_equip_by_id
                .get(&bond_equip_id_raw)
                .copied()
                .or_else(|| ctx.equip_by_id.get(&bond_equip_id_raw).copied())
        } else {
            ctx.equip_by_id
                .get(&bond_equip_id_raw)
                .copied()
                .or_else(|| ctx.jp_equip_by_id.get(&bond_equip_id_raw).copied())
        };
        if let Some(beq) = raw_opt {
            let bname = val_str(beq.get("name"));
            if let Some(skills) = beq.get("skills").and_then(|v| v.as_array()) {
                for sk in skills {
                    if let Some(fns) = sk.get("functions").and_then(|v| v.as_array()) {
                        parse_functions_into_buffs(
                            fns,
                            "bond_ce",
                            None,
                            &bname,
                            ctx.trait_names,
                            &cn_self_fields,
                            &mut cn_skill_sum.buff_tags,
                            &mut cn_skill_sum.seen_buffs,
                        );
                    }
                }
            }
        }
        raw_opt
    } else {
        None
    };

    let (cond_charge_final, cond_hint_final) =
        if cn_skill_sum.conditional_self_np_charge > cn_skill_sum.self_np_charge {
            (
                cn_skill_sum.conditional_self_np_charge,
                cn_skill_sum.conditional_slot_hints.join(" / "),
            )
        } else {
            (0, String::new())
        };

    // --- Compute JP/future-sight shadow fields ---
    let (
        jp_traits,
        jp_stage_traits,
        jp_buff_tags,
        jp_np_forms,
        jp_self_np_charge,
        jp_conditional_self_np_charge,
        jp_conditional_charge_hint,
        jp_skill_special_targets,
    ) = if is_jp_only_servant {
        (
            traits.clone(),
            stage_traits.clone(),
            cn_skill_sum.buff_tags.clone(),
            np_forms.clone(),
            cn_skill_sum.self_np_charge,
            cond_charge_final,
            cond_hint_final.clone(),
            cn_skill_sum.skill_special_targets.clone(),
        )
    } else if has_upcoming_cn_content || has_jp_upgrade {
        let jp_has_costume = has_costume
            || !all_primary_costume_keys.is_empty()
            || has_jp_only_costume
            || jp_raw_has_hc;
        let (jt, jst) = compute_traits_and_stages(
            id,
            jp_raw_opt.unwrap_or(raw),
            if jp_raw_opt.is_some() { Some(raw) } else { None },
            None,
            jp_has_costume,
            &costume_labels,
        );

        // Best NP forms across CN (open + upcoming) + JP-only NPs
        let mut j_np_forms = select_best_np_forms(&np_details);
        for af in &alt_np_forms_extra {
            if !j_np_forms.iter().any(|x| x.id == af.id) {
                j_np_forms.push(af.clone());
            }
        }
        let active_jp_np_ids: HashSet<u32> = j_np_forms.iter().map(|f| f.id).collect();

        // Collect self-granted fields across all future skills & active JP NPs
        let mut jp_self_fields = SelfFieldSources::default();
        for sk in &all_future_raw_skills {
            if let Some(fns) = sk.get("functions").and_then(|v| v.as_array()) {
                collect_granted_fields_from_functions(
                    fns,
                    ctx.trait_id_map,
                    &mut jp_self_fields.skill_fields,
                );
            }
        }
        for np in jp_extra_raw_nps.iter().copied().chain(
            raw.get("noblePhantasms")
                .and_then(|v| v.as_array())
                .into_iter()
                .flatten(),
        ) {
            let np_id = val_u32(np.get("id"));
            if !active_jp_np_ids.is_empty() && !active_jp_np_ids.contains(&np_id) {
                continue;
            }
            if let Some(fns) = np.get("functions").and_then(|v| v.as_array()) {
                collect_granted_fields_from_functions(
                    fns,
                    ctx.trait_id_map,
                    &mut jp_self_fields.np_fields,
                );
            }
        }

        let mut jp_skill_sum = compute_skill_summary(
            &all_future_raw_skills,
            ctx.trait_id_map,
            ctx.trait_names,
            &jp_self_fields,
        );
        if let Some(alt_np) = alt_total_np_bonus {
            if alt_np > jp_skill_sum.conditional_self_np_charge {
                jp_skill_sum.conditional_self_np_charge = alt_np;
                jp_skill_sum
                    .conditional_slot_hints
                    .push(format!("变身形态可达 {}%", alt_np));
            }
        }

        let mut seen_jp_np_raw: HashSet<u32> = HashSet::new();
        // Parse NP buffs from JP-only NPs first (preferring JP upgraded text) then CN NPs
        for np in jp_extra_raw_nps.iter().copied().chain(
            raw.get("noblePhantasms")
                .and_then(|v| v.as_array())
                .into_iter()
                .flatten(),
        ) {
            let np_id = val_u32(np.get("id"));
            if (!active_jp_np_ids.is_empty() && !active_jp_np_ids.contains(&np_id))
                || !seen_jp_np_raw.insert(np_id)
            {
                continue;
            }
            let np_name = val_str(np.get("name"));
            if let Some(fns) = np.get("functions").and_then(|v| v.as_array()) {
                parse_functions_into_buffs(
                    fns,
                    "np",
                    None,
                    &np_name,
                    ctx.trait_names,
                    &jp_self_fields,
                    &mut jp_skill_sum.buff_tags,
                    &mut jp_skill_sum.seen_buffs,
                );
            }
        }
        if let Some(passives) = raw.get("classPassive").and_then(|v| v.as_array()) {
            for p in passives {
                let pname = val_str(p.get("name"));
                if let Some(fns) = p.get("functions").and_then(|v| v.as_array()) {
                    parse_functions_into_buffs(
                        fns,
                        "passive",
                        None,
                        &pname,
                        ctx.trait_names,
                        &jp_self_fields,
                        &mut jp_skill_sum.buff_tags,
                        &mut jp_skill_sum.seen_buffs,
                    );
                }
            }
        }
        if let Some(beq) = primary_beq_raw {
            let bname = val_str(beq.get("name"));
            if let Some(skills) = beq.get("skills").and_then(|v| v.as_array()) {
                for sk in skills {
                    if let Some(fns) = sk.get("functions").and_then(|v| v.as_array()) {
                        parse_functions_into_buffs(
                            fns,
                            "bond_ce",
                            None,
                            &bname,
                            ctx.trait_names,
                            &jp_self_fields,
                            &mut jp_skill_sum.buff_tags,
                            &mut jp_skill_sum.seen_buffs,
                        );
                    }
                }
            }
        }

        let (jp_cond_final, jp_cond_hint) =
            if jp_skill_sum.conditional_self_np_charge > jp_skill_sum.self_np_charge {
                (
                    jp_skill_sum.conditional_self_np_charge,
                    jp_skill_sum.conditional_slot_hints.join(" / "),
                )
            } else {
                (0, String::new())
            };

        (
            jt,
            jst,
            jp_skill_sum.buff_tags,
            j_np_forms,
            jp_skill_sum.self_np_charge,
            jp_cond_final,
            jp_cond_hint,
            jp_skill_sum.skill_special_targets,
        )
    } else {
        (vec![], vec![], vec![], vec![], 0, 0, String::new(), vec![])
    };

    const SKILL_STAGE_KEYS: [&str; 9] = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
    const ASCENSION_STAGE_KEYS: [&str; 4] = ["0", "1", "2", "3"];

    let skill_materials = parse_material_stages(
        raw,
        "skillMaterials",
        &SKILL_STAGE_KEYS,
        ctx.known_item_ids,
        discovered_items,
        ctx.jp_names,
        is_jp_only_servant,
    );
    let mut append_skill_materials = parse_material_stages(
        raw,
        "appendSkillMaterials",
        &SKILL_STAGE_KEYS,
        ctx.known_item_ids,
        discovered_items,
        ctx.jp_names,
        is_jp_only_servant,
    );
    if append_skill_materials.is_empty() {
        if let Some(jp_raw) = jp_raw_opt {
            append_skill_materials = parse_material_stages(
                jp_raw,
                "appendSkillMaterials",
                &SKILL_STAGE_KEYS,
                ctx.known_item_ids,
                discovered_items,
                ctx.jp_names,
                true,
            );
        }
    }
    let ascension_materials = parse_material_stages(
        raw,
        "ascensionMaterials",
        &ASCENSION_STAGE_KEYS,
        ctx.known_item_ids,
        discovered_items,
        ctx.jp_names,
        is_jp_only_servant,
    );

    let detail = ServantDetail {
        id,
        atk_base,
        atk_max,
        hp_base,
        hp_max,
        atk_lv90,
        hp_lv90,
        atk_lv100,
        hp_lv100,
        atk_lv120,
        hp_lv120,
        atk_growth,
        hp_growth,
        star_absorb,
        star_gen,
        instant_death_chance,
        attribute: attribute.clone(),
        gender: gender.clone(),
        cards: cards.clone(),
        hits,
        np_rate,
        illustrator,
        cv,
        chara_graphs,
        forms,
        skills: skill_details,
        noble_phantasms: np_details,
        class_passives,
        append_passives,
        skill_materials,
        append_skill_materials,
        ascension_materials,
    };

    let servant = MasterServant {
        id,
        collection_no,
        name,
        cn_name,
        class_name,
        rarity,
        cost,
        face,
        atk_max,
        hp_max,
        attribute,
        gender,
        cards,
        np_forms,
        skill_special_targets: cn_skill_sum.skill_special_targets,
        self_np_charge: cn_skill_sum.self_np_charge,
        conditional_self_np_charge: cond_charge_final,
        conditional_self_np_hint: cond_hint_final,
        bond_growth,
        traits,
        stage_traits,
        has_costume,
        buff_tags: cn_skill_sum.buff_tags,
        bond_aura_bonus: cn_skill_sum.bond_aura_bonus,
        bond_equip_id: if bond_equip_id_raw > 0 {
            Some(bond_equip_id_raw)
        } else {
            None
        },
        bond_equip_name,
        bond_equip_detail,
        bond_equip_face,
        server_status: default_avail.to_string(),
        has_upcoming_cn_content,
        has_jp_upgrade,
        upcoming_costume_open_at,
        jp_traits,
        jp_stage_traits,
        jp_buff_tags,
        jp_np_forms,
        jp_self_np_charge,
        jp_conditional_self_np_charge,
        jp_conditional_charge_hint,
        jp_skill_special_targets,
    };

    (servant, detail)
}

#[allow(clippy::too_many_arguments)]
#[cfg(test)]
fn build_master_from_raw(
    now_ts: i64,
    svt_resp: &[Value],
    equip_resp: &[Value],
    item_resp: &[Value],
    cc_resp: &[Value],
    enums_opt: Option<&Value>,
    quest_open_map: &HashMap<u32, i64>,
    costume_open_map: &HashMap<(u32, u32), CostumeOpenInfo>,
    jp_svt_opt: Option<&[Value]>,
    jp_equip_opt: Option<&[Value]>,
) -> (MasterData, Vec<ServantDetail>) {
    let jp_names = load_jp_names();
    build_master_from_raw_with_jp_names(
        now_ts,
        svt_resp,
        equip_resp,
        item_resp,
        cc_resp,
        enums_opt,
        quest_open_map,
        costume_open_map,
        jp_svt_opt,
        jp_equip_opt,
        &jp_names,
    )
}

#[allow(clippy::too_many_arguments)]
fn build_master_from_raw_with_jp_names(
    now_ts: i64,
    svt_resp: &[Value],
    equip_resp: &[Value],
    item_resp: &[Value],
    cc_resp: &[Value],
    enums_opt: Option<&Value>,
    quest_open_map: &HashMap<u32, i64>,
    costume_open_map: &HashMap<(u32, u32), CostumeOpenInfo>,
    jp_svt_opt: Option<&[Value]>,
    jp_equip_opt: Option<&[Value]>,
    jp_names: &JpNamesCatalog,
) -> (MasterData, Vec<ServantDetail>) {
    let true_names = load_true_names();
    let trait_names = load_trait_names();

    let mut trait_id_map: HashMap<u32, String> = HashMap::new();
    if let Some(enums_val) = enums_opt {
        if let Some(tmap) = enums_val.get("Trait").and_then(|v| v.as_object()) {
            for (k, v) in tmap {
                if let (Ok(id), Some(name)) = (k.parse::<u32>(), v.as_str()) {
                    trait_id_map.insert(id, name.to_string());
                }
            }
        }
    }
    for raw in svt_resp
        .iter()
        .chain(jp_svt_opt.into_iter().flatten())
    {
        if let Some(tarr) = raw.get("traits").and_then(|v| v.as_array()) {
            for t in tarr {
                let tid = val_u32(t.get("id"));
                let tname = val_str(t.get("name"));
                if tid > 0 && !tname.is_empty() && tname != "unknown" {
                    trait_id_map.entry(tid).or_insert(tname);
                }
            }
        }
    }

    // Parse CN equips
    let mut equip_by_id: HashMap<u32, &Value> = HashMap::new();
    let mut parsed_equip_by_id: HashMap<u32, MasterEquip> = HashMap::new();
    let mut equips: Vec<MasterEquip> = Vec::new();
    let mut cn_equip_ids: HashSet<u32> = HashSet::new();
    for eq in equip_resp {
        let eid = val_u32(eq.get("id"));
        if eid > 0 {
            equip_by_id.insert(eid, eq);
        }
        if let Some(me) = parse_equip(eq) {
            cn_equip_ids.insert(me.id);
            parsed_equip_by_id.insert(me.id, me.clone());
            equips.push(me);
        }
    }

    // Parse JP-only equips
    let mut jp_equip_by_id: HashMap<u32, &Value> = HashMap::new();
    let mut jp_parsed_equip_by_id: HashMap<u32, MasterEquip> = HashMap::new();
    let mut jp_equip_count: u32 = 0;
    if let Some(jp_equips) = jp_equip_opt {
        for eq in jp_equips {
            let eid = val_u32(eq.get("id"));
            if eid > 0 {
                jp_equip_by_id.insert(eid, eq);
            }
            if let Some(mut me) = parse_equip(eq) {
                if let Some(zh_name) = jp_names.equips.get(&me.id.to_string()) {
                    me.name = zh_name.clone();
                }
                jp_parsed_equip_by_id.insert(me.id, me.clone());
                if !cn_equip_ids.contains(&me.id) {
                    me.server_status = "jp_only".to_string();
                    equips.push(me);
                    jp_equip_count += 1;
                }
            }
        }
    }

    // Parse Master Items
    let mut items: Vec<MasterItem> = Vec::new();
    for it in item_resp {
        let id = val_u32(it.get("id"));
        let item_type = val_str(it.get("type"));
        let bg = val_str(it.get("background"));
        if let Some(cat) = classify_item_category(id, &item_type, &bg) {
            let started_at = it.get("startedAt").and_then(|v| v.as_i64()).unwrap_or(0);
            let ended_at = it.get("endedAt").and_then(|v| v.as_i64()).unwrap_or(0);
            // Skip official disabled placeholder timed items (e.g., Starlight Teapot #94075008 with startedAt=2145888000)
            if (item_type == "friendshipUpItem" || item_type == "itemSelect")
                && started_at >= PLACEHOLDER_FUTURE_TS
            {
                continue;
            }
            items.push(MasterItem {
                id,
                name: val_str(it.get("name")),
                item_type,
                category: cat.to_string(),
                icon: val_str(it.get("icon")),
                background: bg,
                ended_at,
            });
        }
    }
    items.sort_by_key(|x| x.id);

    // Parse Master Command Codes
    let mut command_codes: Vec<MasterCommandCode> = Vec::new();
    for cc in cc_resp {
        let id = val_u32(cc.get("id"));
        if id == 0 {
            continue;
        }
        let face = cc
            .get("extraAssets")
            .and_then(|ea| ea.get("faces"))
            .and_then(|f| f.get("cc"))
            .and_then(|m| m.as_object())
            .and_then(|obj| obj.values().next())
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let chara_graph = cc
            .get("extraAssets")
            .and_then(|ea| ea.get("charaGraph"))
            .and_then(|f| f.get("cc"))
            .and_then(|m| m.as_object())
            .and_then(|obj| obj.values().next())
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let detail = cc
            .get("skills")
            .and_then(|s| s.as_array())
            .map(|arr| {
                arr.iter()
                    .map(|sk| val_str(sk.get("detail")))
                    .filter(|d| !d.trim().is_empty())
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default();
        command_codes.push(MasterCommandCode {
            id,
            collection_no: val_u32(cc.get("collectionNo")),
            name: val_str(cc.get("name")),
            rarity: val_u32(cc.get("rarity")),
            face,
            chara_graph,
            detail,
            comment: val_str(cc.get("comment")),
            illustrator: val_str(cc.get("illustrator")),
        });
    }
    command_codes.sort_by_key(|c| c.collection_no);

    let mut valentine_owner: HashMap<u32, u32> = HashMap::new();
    let mut event_bonus_map: HashMap<u32, (String, HashMap<u32, (f64, bool)>)> = HashMap::new();

    // Map battle-transformed collectionNo==0 entries onto their real playable host servant ID
    let mut transform_raw_map: HashMap<u32, &Value> = HashMap::new();
    for raw in svt_resp {
        let rid = val_u32(raw.get("id"));
        if rid == 600710 {
            transform_raw_map.insert(600700, raw);
        } else if rid == 2501500 {
            transform_raw_map.insert(2501400, raw);
        }
    }

    // Index JP playable servants by ID for O(1) diff lookup
    let mut jp_svt_map: HashMap<u32, &Value> = HashMap::new();
    if let Some(jp_svts) = jp_svt_opt {
        for raw in jp_svts {
            let stype = val_str(raw.get("type"));
            if stype != "normal" && stype != "heroine" {
                continue;
            }
            let id = val_u32(raw.get("id"));
            let col = val_u32(raw.get("collectionNo"));
            if id > 0 && col > 0 {
                jp_svt_map.insert(id, raw);
            }
        }
    }

    let known_item_ids: HashSet<u32> = items.iter().map(|i| i.id).collect();
    let mut discovered_items: HashMap<u32, MasterItem> = HashMap::new();

    let ctx = BuildContext {
        now_ts,
        true_names: &true_names,
        jp_names,
        trait_names: &trait_names,
        trait_id_map: &trait_id_map,
        quest_open_map,
        costume_open_map,
        equip_by_id: &equip_by_id,
        parsed_equip_by_id: &parsed_equip_by_id,
        jp_equip_by_id: &jp_equip_by_id,
        jp_parsed_equip_by_id: &jp_parsed_equip_by_id,
        transform_raw_map: &transform_raw_map,
        known_item_ids: &known_item_ids,
    };

    let mut servants: Vec<MasterServant> = Vec::new();
    let mut servant_details: Vec<ServantDetail> = Vec::new();
    let mut cn_svt_ids: HashSet<u32> = HashSet::new();

    // 1. Build all CN playable servants (with CN-upcoming filtering + JP upgrade diffing)
    for raw in svt_resp {
        let stype = val_str(raw.get("type"));
        if stype != "normal" && stype != "heroine" {
            continue;
        }
        let id = val_u32(raw.get("id"));
        let collection_no = val_u32(raw.get("collectionNo"));
        if collection_no == 0 {
            continue;
        }
        cn_svt_ids.insert(id);
        let jp_raw_opt = jp_svt_map.get(&id).copied();
        let (svt, det) = build_single_servant(
            raw,
            jp_raw_opt,
            false,
            &ctx,
            &mut valentine_owner,
            &mut event_bonus_map,
            &mut discovered_items,
        );
        servants.push(svt);
        servant_details.push(det);
    }

    // 2. Append JP-only playable servants
    let mut jp_servant_count: u32 = 0;
    if let Some(jp_svts) = jp_svt_opt {
        for raw in jp_svts {
            let stype = val_str(raw.get("type"));
            if stype != "normal" && stype != "heroine" {
                continue;
            }
            let id = val_u32(raw.get("id"));
            let collection_no = val_u32(raw.get("collectionNo"));
            if collection_no == 0 || cn_svt_ids.contains(&id) {
                continue;
            }
            let (svt, det) = build_single_servant(
                raw,
                None,
                true,
                &ctx,
                &mut valentine_owner,
                &mut event_bonus_map,
                &mut discovered_items,
            );
            servants.push(svt);
            servant_details.push(det);
            jp_servant_count += 1;
        }
    }

    if !discovered_items.is_empty() {
        for item in discovered_items.into_values() {
            if !known_item_ids.contains(&item.id) {
                items.push(item);
            }
        }
        items.sort_by_key(|x| x.id);
    }

    // Apply valentine_svt_id back onto equips AND ensure CE-only bond events (e.g. 80273) appear in event_bonus_map
    for eq in &mut equips {
        if let Some(&svt_id) = valentine_owner.get(&eq.id) {
            eq.valentine_svt_id = Some(svt_id);
        }
        if eq.server_status == "cn" {
            for rule in &eq.bond_rules {
                if let Some(eid) = rule.event_id {
                    if !event_bonus_map.contains_key(&eid) {
                        let ev_name = extract_event_title_from_detail(&eq.event_detail)
                            .or_else(|| extract_event_title_from_detail(&eq.detail))
                            .unwrap_or_else(|| format!("活动 #{}", eid));
                        event_bonus_map.insert(eid, (ev_name, HashMap::new()));
                    }
                }
            }
        }
    }

    // Sort equips: permanent 20% trait bond CEs first, permanent universal/support bond CEs next, then by collectionNo desc
    equips.sort_by(|a, b| {
        let score = |c: &MasterEquip| -> i32 {
            if c.is_bond_ce
                && !c.is_event_limited
                && c.bonus_type == "trait"
                && c.bonus_value >= 0.19
            {
                0
            } else if c.is_bond_ce
                && !c.is_event_limited
                && (c.bonus_type == "universal" || c.bonus_type == "support_only")
            {
                1
            } else if c.is_bond_ce && !c.is_event_limited {
                2
            } else if !c.is_servant_bond_ce {
                3
            } else {
                4
            }
        };
        score(a)
            .cmp(&score(b))
            .then(b.collection_no.cmp(&a.collection_no))
    });

    servants.sort_by_key(|s| s.collection_no);

    let mut event_bonuses: Vec<EventBondPreset> = event_bonus_map
        .into_iter()
        .map(|(event_id, (name, map))| {
            let mut bonuses: Vec<EventServantBonus> = map
                .into_iter()
                .map(|(svt_id, (bonus, is_party_aura))| EventServantBonus {
                    svt_id,
                    bonus,
                    is_party_aura,
                })
                .collect();
            bonuses.sort_by(|a, b| {
                b.bonus
                    .partial_cmp(&a.bonus)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then(a.svt_id.cmp(&b.svt_id))
            });
            EventBondPreset {
                event_id,
                name,
                bonuses,
            }
        })
        .collect();
    // Most recent CN events first
    event_bonuses.sort_by(|a, b| b.event_id.cmp(&a.event_id));

    let revision = format!("v11_{}", Local::now().timestamp_millis());
    let data = MasterData {
        revision,
        updated_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        region: "CN".to_string(),
        servants,
        equips,
        quests: load_embedded_quests(),
        items,
        command_codes,
        event_bonuses,
        trait_names,
        has_jp_data: jp_svt_opt.is_some(),
        jp_servant_count,
        jp_equip_count,
    };

    (data, servant_details)
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineMasterBundle {
    #[serde(default = "default_bundle_format_version")]
    pub format_version: u32,
    #[serde(default)]
    pub exported_at: String,
    pub master: MasterData,
    pub details: Vec<ServantDetail>,
}

fn default_bundle_format_version() -> u32 {
    1
}

/// Parse an offline master bundle (auto-detects gzip `.fgomaster.gz` or plain `.json`).
pub fn parse_offline_master_bundle(bytes: &[u8]) -> Result<(MasterData, Vec<ServantDetail>)> {
    if bytes.is_empty() {
        anyhow::bail!("离线图鉴包为空");
    }
    let decoded: Vec<u8> = if bytes.len() >= 2 && bytes[0] == 0x1f && bytes[1] == 0x8b {
        let mut decoder = GzDecoder::new(bytes);
        let mut out = Vec::new();
        decoder
            .read_to_end(&mut out)
            .map_err(|e| anyhow::anyhow!("解压离线图鉴包失败（文件可能已损坏）: {}", e))?;
        out
    } else {
        bytes.to_vec()
    };

    let mut bundle: OfflineMasterBundle = serde_json::from_slice(&decoded)
        .map_err(|e| anyhow::anyhow!("解析离线图鉴包 JSON 失败（请确认是本工具导出的离线图鉴包）: {}", e))?;
    if bundle.master.servants.is_empty() || bundle.master.equips.is_empty() {
        anyhow::bail!("离线图鉴包缺少有效的从者或礼装数据");
    }
    if bundle.details.is_empty() {
        anyhow::bail!("离线图鉴包缺少从者技能/宝具详情数据");
    }
    if bundle.master.revision.trim().is_empty() {
        bundle.master.revision = format!("v11_offline_{}", Local::now().timestamp_millis());
    }
    if bundle.master.quests.is_empty() {
        bundle.master.quests = load_embedded_quests();
    }
    Ok((bundle.master, bundle.details))
}

/// Decode the built-in CN+JP master snapshot embedded inside the executable.
pub fn load_embedded_master_seed() -> Result<(MasterData, Vec<ServantDetail>)> {
    parse_offline_master_bundle(EMBEDDED_MASTER_SEED)
}

/// Returns true if any servant detail in `details` contains populated upgrade material arrays.
pub fn details_have_material_data(details: &[ServantDetail]) -> bool {
    details
        .iter()
        .any(|d| !d.skill_materials.is_empty() || !d.ascension_materials.is_empty())
}

/// Returns true when an existing local cache should be upgraded from the embedded CN+JP seed:
/// - Older than the embedded seed -> upgrade
/// - Same timestamp as the embedded seed but missing JP data -> upgrade
/// - Strictly newer than the embedded seed -> NEVER downgrade, even if optional JP data failed
///   to fetch during the last online CN refresh (R11).
pub fn should_upgrade_from_embedded_seed(cached: &MasterData) -> bool {
    if cached.updated_at.as_str() > EMBEDDED_MASTER_SEED_UPDATED_AT {
        return false;
    }
    !cached.has_jp_data || cached.updated_at.as_str() < EMBEDDED_MASTER_SEED_UPDATED_AT
}

async fn fetch_required_json_with_retry<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
    label: &str,
    err_ctx: &str,
) -> Result<T> {
    let max_attempts = 3usize;
    let mut last_err: Option<anyhow::Error> = None;
    for attempt in 1..=max_attempts {
        match client.get(url).send().await {
            Ok(resp) => match resp.error_for_status() {
                Ok(ok_resp) => match ok_resp.json::<T>().await {
                    Ok(parsed) => return Ok(parsed),
                    Err(e) => {
                        eprintln!(
                            "[master] {} parse failed (attempt {}/{}): {}",
                            label, attempt, max_attempts, e
                        );
                        last_err = Some(anyhow::Error::new(e).context(err_ctx.to_string()));
                    }
                },
                Err(e) => {
                    eprintln!(
                        "[master] {} HTTP status error (attempt {}/{}): {}",
                        label, attempt, max_attempts, e
                    );
                    last_err = Some(anyhow::Error::new(e).context(err_ctx.to_string()));
                }
            },
            Err(e) => {
                eprintln!(
                    "[master] {} request failed (attempt {}/{}): {}",
                    label, attempt, max_attempts, e
                );
                last_err = Some(anyhow::Error::new(e).context(err_ctx.to_string()));
            }
        }
        if attempt < max_attempts {
            let backoff_ms = 1000 * (attempt as u64);
            tokio::time::sleep(std::time::Duration::from_millis(backoff_ms)).await;
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("{}", err_ctx)))
}

async fn fetch_optional_json_with_retry<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
    label: &str,
    max_attempts: usize,
) -> Option<T> {
    for attempt in 1..=max_attempts {
        match client.get(url).send().await {
            Ok(resp) => match resp.error_for_status() {
                Ok(ok_resp) => match ok_resp.json::<T>().await {
                    Ok(parsed) => return Some(parsed),
                    Err(e) => {
                        eprintln!(
                            "[master] optional {} parse failed (attempt {}/{}): {}",
                            label, attempt, max_attempts, e
                        );
                    }
                },
                Err(e) => {
                    eprintln!(
                        "[master] optional {} HTTP status error (attempt {}/{}): {}",
                        label, attempt, max_attempts, e
                    );
                }
            },
            Err(e) => {
                eprintln!(
                    "[master] optional {} request failed (attempt {}/{}): {}",
                    label, attempt, max_attempts, e
                );
            }
        }
        if attempt < max_attempts {
            let backoff_ms = 800 * (attempt as u64);
            tokio::time::sleep(std::time::Duration::from_millis(backoff_ms)).await;
        }
    }
    None
}

pub async fn fetch_class_boards(region: &str) -> Result<ClassBoardBundle> {
    let norm_region = if region.eq_ignore_ascii_case("jp") {
        "JP"
    } else {
        "CN"
    };
    let url = if norm_region == "JP" {
        ATLAS_JP_CLASS_BOARD_URL
    } else {
        ATLAS_CN_CLASS_BOARD_URL
    };
    let client = reqwest::Client::builder()
        .user_agent("FGOBondTool/0.8")
        .connect_timeout(std::time::Duration::from_secs(20))
        .read_timeout(std::time::Duration::from_secs(45))
        .timeout(std::time::Duration::from_secs(90))
        .build()?;

    let raw_boards = fetch_required_json_with_retry::<Vec<Value>>(
        &client,
        url,
        &format!("{}/nice_class_board", norm_region),
        "拉取或解析职阶星图数据失败",
    )
    .await?;

    let mut boards: Vec<ClassBoardData> = Vec::with_capacity(raw_boards.len());
    for b in raw_boards {
        let id = val_u32(b.get("id"));
        if id == 0 {
            continue;
        }
        let parent_raw = val_u32(b.get("parentClassBoardBaseId"));
        let parent_id = if parent_raw > 0 { Some(parent_raw) } else { None };
        let is_grand = id >= 10_000 || parent_id.is_some();
        let name = val_str(b.get("name"));
        let icon = val_str(b.get("icon"));
        let classes: Vec<String> = b
            .get("classes")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();

        let parse_items = |arr_opt: Option<&Value>| -> Vec<ClassBoardCostItem> {
            let mut out = Vec::new();
            if let Some(arr) = arr_opt.and_then(|v| v.as_array()) {
                for row in arr {
                    let amount = row.get("amount").and_then(|v| v.as_u64()).unwrap_or(0);
                    let item = row.get("item");
                    let item_id = val_u32(item.and_then(|i| i.get("id")));
                    if item_id == 0 || amount == 0 {
                        continue;
                    }
                    let item_name = val_str(item.and_then(|i| i.get("name")));
                    let item_icon = val_str(item.and_then(|i| i.get("icon")));
                    out.push(ClassBoardCostItem {
                        item_id,
                        name: item_name,
                        icon: item_icon,
                        amount,
                    });
                }
            }
            out
        };

        let mut squares: Vec<ClassBoardSquare> = Vec::new();
        if let Some(sq_arr) = b.get("squares").and_then(|v| v.as_array()) {
            for sq in sq_arr {
                let sq_id = val_u32(sq.get("id"));
                if sq_id == 0 {
                    continue;
                }
                let pos_x = sq.get("posX").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let pos_y = sq.get("posY").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let skill_type = val_str(sq.get("skillType"));
                let flags: Vec<String> = sq
                    .get("flags")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|x| x.as_str().map(|s| s.to_string()))
                            .collect()
                    })
                    .unwrap_or_default();
                let is_start = flags.iter().any(|f| f == "start");
                let lock_obj = sq.get("lock").filter(|v| v.is_object());
                let is_blank = flags.iter().any(|f| f == "blank")
                    || (skill_type == "none" && lock_obj.is_none());
                let is_lock = lock_obj.is_some();

                let mut items = parse_items(sq.get("items"));
                let mut cond_type = String::new();
                let mut cond_num = 0u32;
                if let Some(lk) = lock_obj {
                    if items.is_empty() {
                        items = parse_items(lk.get("items"));
                    }
                    cond_type = val_str(lk.get("condType"));
                    cond_num = val_u32(lk.get("condNum"));
                }

                let (mut sq_name, mut sq_detail, mut sq_icon) = (
                    String::new(),
                    String::new(),
                    val_str(sq.get("icon")),
                );
                if let Some(ts) = sq.get("targetSkill").filter(|v| v.is_object()) {
                    sq_name = val_str(ts.get("name"));
                    sq_detail = val_str(ts.get("detail"));
                    if sq_icon.is_empty() {
                        sq_icon = val_str(ts.get("icon"));
                    }
                } else if let Some(cs) = sq.get("targetCommandSpell").filter(|v| v.is_object()) {
                    sq_name = val_str(cs.get("name"));
                    sq_detail = val_str(cs.get("detail"));
                }
                if is_lock && sq_name.is_empty() {
                    if let Some(torch) = items.iter().find(|it| it.item_id != 1) {
                        sq_name = format!("{}之锁", torch.name);
                    } else {
                        sq_name = "星图旅程锁".to_string();
                    }
                }
                if is_lock && sq_icon.is_empty() {
                    if let Some(torch) = items.iter().find(|it| it.item_id != 1) {
                        sq_icon = torch.icon.clone();
                    }
                }

                squares.push(ClassBoardSquare {
                    id: sq_id,
                    pos_x,
                    pos_y,
                    icon: sq_icon,
                    skill_type,
                    is_start,
                    is_lock,
                    is_blank,
                    name: sq_name,
                    detail: sq_detail,
                    items,
                    cond_type,
                    cond_num,
                });
            }
        }

        let mut lines: Vec<ClassBoardLine> = Vec::new();
        if let Some(l_arr) = b.get("lines").and_then(|v| v.as_array()) {
            for ln in l_arr {
                let lid = val_u32(ln.get("id"));
                let prev_id = val_u32(ln.get("prevSquareId"));
                let next_id = val_u32(ln.get("nextSquareId"));
                if prev_id > 0 && next_id > 0 {
                    lines.push(ClassBoardLine {
                        id: lid,
                        prev_square_id: prev_id,
                        next_square_id: next_id,
                    });
                }
            }
        }

        boards.push(ClassBoardData {
            id,
            parent_id,
            is_grand,
            name,
            icon,
            classes,
            squares,
            lines,
        });
    }

    boards.sort_by_key(|b| b.id);
    Ok(ClassBoardBundle {
        region: norm_region.to_string(),
        updated_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        boards,
    })
}

fn normalize_jp_kanji_to_sc(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for c in input.chars() {
        let mapped = match c {
            '\u{3000}' => ' ',
            '０'..='９' => char::from_u32((c as u32) - ('０' as u32) + ('0' as u32)).unwrap_or(c),
            'Ａ'..='Ｚ' => char::from_u32((c as u32) - ('Ａ' as u32) + ('A' as u32)).unwrap_or(c),
            'ａ'..='ｚ' => char::from_u32((c as u32) - ('ａ' as u32) + ('a' as u32)).unwrap_or(c),
            '喚' => '唤',
            '記' => '记',
            '開' => '开',
            '復' => '复',
            '複' => '复',
            '準' => '准',
            '備' => '备',
            '場' => '场',
            '戦' => '战',
            '闘' => '斗',
            '剣' => '剑',
            '槍' => '枪',
            '騎' => '骑',
            '術' => '术',
            '殺' => '杀',
            '獣' => '兽',
            '聖' => '圣',
            '霊' => '灵',
            '禮' => '礼',
            '伝' => '传',
            '説' => '说',
            '弾' => '弹',
            '節' => '节',
            '編' => '编',
            '後' => '后',
            '対' => '对',
            '応' => '应',
            '総' => '总',
            '終' => '终',
            '関' => '关',
            '連' => '连',
            '続' => '续',
            '満' => '满',
            '萬' => '万',
            '億' => '亿',
            '華' => '华',
            '麗' => '丽',
            '輝' => '辉',
            '暁' => '晓',
            '桜' => '樱',
            '夢' => '梦',
            '竜' | '龍' => '龙',
            '姫' => '姬',
            '嬢' => '娘',
            '國' => '国',
            '楽' => '乐',
            '園' => '园',
            '館' => '馆',
            '島' => '岛',
            '黒' => '黑',
            '蒼' => '苍',
            '紅' => '红',
            '銀' => '银',
            '鉄' => '铁',
            '鋼' => '钢',
            '鐘' => '钟',
            '鏡' => '镜',
            '異' => '异',
            '聞' => '闻',
            '帯' => '带',
            '響' => '响',
            '層' => '层',
            '圏' => '圈',
            '時' => '时',
            '間' => '间',
            '現' => '现',
            '実' => '实',
            '済' => '济',
            '強' => '强',
            '変' => '变',
            '転' => '转',
            '輪' => '轮',
            '廻' => '回',
            '帰' => '归',
            '還' => '还',
            '選' => '选',
            '抜' => '拔',
            '別' => '别',
            '種' => '种',
            '類' => '类',
            '級' => '级',
            '階' => '阶',
            '贈' => '赠',
            '賞' => '赏',
            '報' => '报',
            '換' => '换',
            '買' => '买',
            '売' => '卖',
            '歳' => '岁',
            '週' => '周',
            '暦' | '歴' => '历',
            '録' => '录',
            '書' => '书',
            '絵' => '绘',
            '語' => '语',
            '話' => '话',
            '談' => '谈',
            '詩' => '诗',
            '劇' => '剧',
            '愛' => '爱',
            '縁' => '缘',
            '絆' => '绊',
            '結' => '结',
            '約' => '约',
            '願' => '愿',
            '罰' => '罚',
            '審' => '审',
            '決' => '决',
            '滅' => '灭',
            '創' => '创',
            '設' => '设',
            '計' => '计',
            '図' => '图',
            '鑑' => '鉴',
            '証' => '证',
            '験' => '验',
            '試' => '试',
            '進' => '进',
            '撃' => '击',
            '討' => '讨',
            '陣' => '阵',
            '営' => '营',
            '産' => '产',
            '業' => '业',
            '働' | '動' => '动',
            '機' => '机',
            '構' => '构',
            '築' => '筑',
            '製' => '制',
            '飛' => '飞',
            '鳥' => '鸟',
            '鳳' => '凤',
            '風' => '风',
            '雲' => '云',
            '電' => '电',
            '東' => '东',
            '門' => '门',
            '窓' => '窗',
            '発' | '髪' => '发',
            '読' => '读',
            '観' => '观',
            '覧' => '览',
            '見' => '见',
            '長' => '长',
            '張' => '张',
            '広' => '广',
            '拡' => '扩',
            '増' => '增',
            '減' => '减',
            '軽' => '轻',
            '來' => '来',
            '訪' => '访',
            '達' => '达',
            '運' => '运',
            '導' => '导',
            '無' => '无',
            '盡' => '尽',
            '絶' => '绝',
            '極' => '极',
            '遠' => '远',
            '栄' => '荣',
            '譽' => '誉',
            '誇' => '夸',
            '讃' | '賛' => '赞',
            '賀' => '贺',
            '覚' => '觉',
            '涙' => '泪',
            '顔' => '颜',
            '銅' => '铜',
            '鉛' => '铅',
            '鉱' => '矿',
            '錬' => '炼',
            '鍛' => '锻',
            '鋳' => '铸',
            '薬' => '药',
            '葉' => '叶',
            '樹' => '树',
            '蓮' => '莲',
            '馬' => '马',
            '車' => '车',
            '艦' => '舰',
            '橋' => '桥',
            '郷' => '乡',
            '頭' => '头',
            '體' => '体',
            '臓' => '脏',
            '線' => '线',
            '糸' => '丝',
            '織' => '织',
            '縫' => '缝',
            '網' => '网',
            '縄' => '绳',
            '紋' => '纹',
            '陽' => '阳',
            '陰' => '阴',
            '陸' => '陆',
            '険' => '险',
            '隠' => '隐',
            '隣' => '邻',
            '隨' => '随',
            '隊' => '队',
            '際' => '际',
            '雑' => '杂',
            '離' => '离',
            '難' => '难',
            '雙' => '双',
            '隻' => '只',
            '題' => '题',
            '頂' => '顶',
            '項' => '项',
            '順' => '顺',
            '領' => '领',
            '預' => '预',
            '飾' => '饰',
            '飲' => '饮',
            '飯' => '饭',
            '飼' => '饲',
            '養' => '养',
            '鳴' => '鸣',
            '鶏' => '鸡',
            '鶴' => '鹤',
            '鷹' => '鹰',
            '魚' => '鱼',
            '鯨' => '鲸',
            '鱗' => '鳞',
            '點' => '点',
            '黨' => '党',
            '斉' => '齐',
            '斎' => '斋',
            '歯' => '齿',
            '齢' => '龄',
            '処' => '处',
            '単' => '单',
            '厳' => '严',
            '団' => '团',
            '囲' => '围',
            '圧' => '压',
            '壊' => '坏',
            '壇' => '坛',
            '奨' => '奖',
            '寶' => '宝',
            '寫' => '写',
            '寛' => '宽',
            '専' => '专',
            '將' => '将',
            '屬' => '属',
            '峽' => '峡',
            '嵐' => '岚',
            '巌' => '岩',
            '巣' => '巢',
            '巻' => '卷',
            '幣' => '币',
            '庁' => '厅',
            '廃' => '废',
            '彌' => '弥',
            '當' => '当',
            '従' => '从',
            '徳' => '德',
            '徹' => '彻',
            '悪' => '恶',
            '恵' => '惠',
            '態' => '态',
            '慣' => '惯',
            '慶' => '庆',
            '憂' => '忧',
            '憐' => '怜',
            '憑' => '凭',
            '憲' => '宪',
            '懐' => '怀',
            '懸' => '悬',
            '戯' => '戏',
            '択' => '择',
            '拠' => '据',
            '挙' => '举',
            '捜' => '搜',
            '掲' => '揭',
            '揺' => '摇',
            '擁' => '拥',
            '擬' => '拟',
            '數' => '数',
            '敵' => '敌',
            '斬' => '斩',
            '斷' => '断',
            '舊' => '旧',
            '昼' => '昼',
            '晩' => '晚',
            '會' => '会',
            '権' => '权',
            '條' => '条',
            '様' => '样',
            '標' => '标',
            '欄' => '栏',
            '歓' => '欢',
            '歩' => '步',
            '殘' => '残',
            '殻' => '壳',
            '毎' => '每',
            '気' | '氣' => '气',
            '沢' => '泽',
            '浄' => '净',
            '淺' => '浅',
            '浜' => '滨',
            '涼' => '凉',
            '渓' => '溪',
            '渦' => '涡',
            '測' => '测',
            '湧' => '涌',
            '湯' => '汤',
            '灣' => '湾',
            '漁' => '渔',
            '漢' => '汉',
            '漸' => '渐',
            '潔' => '洁',
            '潤' => '润',
            '濁' => '浊',
            '濃' => '浓',
            '焼' => '烧',
            '煙' => '烟',
            '熱' => '热',
            '燈' => '灯',
            '燭' => '烛',
            '爐' => '炉',
            '為' => '为',
            '犠' => '牺',
            '獨' => '独',
            '猟' => '猎',
            '獄' => '狱',
            '獅' => '狮',
            '獲' => '获',
            '環' => '环',
            '畫' => '画',
            '盤' => '盘',
            '眞' => '真',
            '砲' => '炮',
            '確' => '确',
            '礎' => '础',
            '禍' => '祸',
            '穀' => '谷',
            '穏' => '稳',
            '窮' => '穷',
            '競' => '竞',
            '筆' => '笔',
            '範' => '范',
            '簡' => '简',
            '籠' => '笼',
            '紀' => '纪',
            '納' => '纳',
            '純' => '纯',
            '紙' => '纸',
            '紛' => '纷',
            '細' => '细',
            '組' => '组',
            '経' => '经',
            '絡' => '络',
            '給' => '给',
            '統' => '统',
            '継' => '继',
            '維' => '维',
            '綱' => '纲',
            '緑' => '绿',
            '緒' => '绪',
            '練' => '练',
            '縛' => '缚',
            '縦' => '纵',
            '縮' => '缩',
            '績' => '绩',
            '繊' => '纤',
            '羅' => '罗',
            '義' => '义',
            '習' => '习',
            '聴' => '听',
            '職' => '职',
            '脈' => '脉',
            '脳' => '脑',
            '膚' => '肤',
            '臨' => '临',
            '興' => '兴',
            '舎' => '舍',
            '艶' => '艳',
            '荘' => '庄',
            '蓋' => '盖',
            '蔵' => '藏',
            '薦' => '荐',
            '藍' => '蓝',
            '蘭' => '兰',
            '虜' => '虏',
            '蛍' => '萤',
            '衆' => '众',
            '衛' => '卫',
            '衝' => '冲',
            '襲' => '袭',
            '裏' => '里',
            '補' => '补',
            '規' => '规',
            '視' => '视',
            '親' => '亲',
            '訳' => '译',
            '評' => '评',
            '詞' => '词',
            '詠' => '咏',
            '詳' => '详',
            '誌' => '志',
            '認' => '认',
            '誕' => '诞',
            '誘' => '诱',
            '誠' => '诚',
            '誤' => '误',
            '課' => '课',
            '調' => '调',
            '請' => '请',
            '論' => '论',
            '諸' => '诸',
            '謎' => '谜',
            '講' => '讲',
            '謝' => '谢',
            '識' => '识',
            '譜' => '谱',
            '議' => '议',
            '譲' => '让',
            '護' => '护',
            '豊' => '丰',
            '貝' => '贝',
            '貞' => '贞',
            '負' => '负',
            '財' => '财',
            '貢' => '贡',
            '貧' => '贫',
            '貨' => '货',
            '販' => '贩',
            '貫' => '贯',
            '責' => '责',
            '貴' => '贵',
            '費' => '费',
            '資' => '资',
            '賊' => '贼',
            '賓' => '宾',
            '賜' => '赐',
            '賢' => '贤',
            '賦' => '赋',
            '質' => '质',
            '購' => '购',
            '跡' => '迹',
            '躍' => '跃',
            '軌' => '轨',
            '軍' => '军',
            '載' => '载',
            '輩' => '辈',
            '輸' => '输',
            '轟' => '轰',
            '農' => '农',
            '辺' => '边',
            '遅' => '迟',
            '遊' => '游',
            '過' => '过',
            '違' => '违',
            '適' => '适',
            '遷' => '迁',
            '遺' => '遗',
            '郵' => '邮',
            '酔' => '醉',
            '醜' => '丑',
            '釈' => '释',
            '針' => '针',
            '鈴' => '铃',
            '銃' => '铳',
            '銘' => '铭',
            '銭' => '钱',
            '鋭' => '锐',
            '錠' => '锭',
            '錦' => '锦',
            '錯' => '错',
            '鍵' => '键',
            '鎌' => '镰',
            '鎖' => '锁',
            '鎮' => '镇',
            '閉' => '闭',
            '閣' => '阁',
            '閲' => '阅',
            '闇' => '暗',
            '陳' => '陈',
            '隷' => '隶',
            '霧' => '雾',
            '韻' => '韵',
            '頼' => '赖',
            '額' => '额',
            '顕' => '显',
            '顧' => '顾',
            '飢' => '饥',
            '飽' => '饱',
            '餅' => '饼',
            '餓' => '饿',
            '駆' => '驱',
            '駒' => '驹',
            '騒' => '骚',
            '騰' => '腾',
            '驚' => '惊',
            '鮮' => '鲜',
            '亀' => '龟',
            _ => c,
        };
        out.push(mapped);
    }
    out
}

fn canonical_class_name(raw_token: &str) -> Option<&'static str> {
    let t = raw_token.trim();
    if t.is_empty() {
        return None;
    }
    match t {
        "セイバー" => return Some("Saber"),
        "アーチャー" => return Some("Archer"),
        "ランサー" => return Some("Lancer"),
        "ライダー" => return Some("Rider"),
        "キャスター" => return Some("Caster"),
        "アサシン" => return Some("Assassin"),
        "バーサーカー" => return Some("Berserker"),
        "ルーラー" => return Some("Ruler"),
        "アヴェンジャー" | "アベンジャー" => return Some("Avenger"),
        "アルターエゴ" => return Some("AlterEgo"),
        "ムーンキャンサー" => return Some("MoonCancer"),
        "フォーリナー" => return Some("Foreigner"),
        "プリテンダー" => return Some("Pretender"),
        "ビースト" => return Some("Beast"),
        "シールダー" => return Some("Shielder"),
        _ => {}
    }
    let lower = t.to_ascii_lowercase();
    match lower.as_str() {
        "saber" => Some("Saber"),
        "archer" => Some("Archer"),
        "lancer" => Some("Lancer"),
        "rider" => Some("Rider"),
        "caster" => Some("Caster"),
        "assassin" => Some("Assassin"),
        "berserker" => Some("Berserker"),
        "ruler" => Some("Ruler"),
        "avenger" => Some("Avenger"),
        "alterego" | "alter ego" | "alter_ego" | "alter-ego" => Some("AlterEgo"),
        "mooncancer" | "moon cancer" | "moon_cancer" | "moon-cancer" => Some("MoonCancer"),
        "foreigner" => Some("Foreigner"),
        "pretender" => Some("Pretender"),
        "beast" => Some("Beast"),
        "shielder" => Some("Shielder"),
        _ => None,
    }
}

/// Layer 2: Standardize all 15 class parentheticals (`(...)`, `（...）`, `〔...〕`) into CN English class names
/// such as `(Saber)`, `(Archer)`, `(AlterEgo)`, `(MoonCancer)`, `(Shielder)`.
fn standardize_class_parentheticals(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while !rest.is_empty() {
        let next_open = rest
            .char_indices()
            .find(|&(_, ch)| ch == '(' || ch == '（' || ch == '〔');
        let Some((open_idx, open_ch)) = next_open else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..open_idx]);
        let close_ch = match open_ch {
            '(' => ')',
            '（' => '）',
            '〔' => '〕',
            _ => unreachable!(),
        };
        let after_open = &rest[open_idx + open_ch.len_utf8()..];
        let Some(close_rel) = after_open.find(close_ch) else {
            out.push(open_ch);
            rest = after_open;
            continue;
        };
        let inner = &after_open[..close_rel];
        if let Some(std_cls) = canonical_class_name(inner) {
            out.push('(');
            out.push_str(std_cls);
            out.push(')');
        } else {
            // Also support multi-class combinations like (セイバー・アーチャー) or (セイバー＆ランサー)
            let sep_opt = if inner.contains('・') {
                Some('・')
            } else if inner.contains('＆') {
                Some('＆')
            } else if inner.contains('、') {
                Some('、')
            } else if inner.contains('/') {
                Some('/')
            } else {
                None
            };
            let replaced_multi = sep_opt.and_then(|sep| {
                let parts: Vec<&str> = inner.split(sep).collect();
                if parts.len() >= 2 && parts.iter().all(|p| canonical_class_name(p).is_some()) {
                    let mapped: Vec<&str> = parts
                        .iter()
                        .filter_map(|p| canonical_class_name(p))
                        .collect();
                    Some(format!("({})", mapped.join(&sep.to_string())))
                } else {
                    None
                }
            });
            if let Some(multi) = replaced_multi {
                out.push_str(&multi);
            } else {
                out.push(open_ch);
                out.push_str(inner);
                out.push(close_ch);
            }
        }
        rest = &after_open[close_rel + close_ch.len_utf8()..];
    }
    out
}

fn split_bracket_suffix(name: &str) -> (&str, Option<&str>) {
    for (open, close) in [('〔', '〕'), ('(', ')'), ('（', '）')] {
        if let Some(idx) = name.find(open) {
            let after = &name[idx + open.len_utf8()..];
            if let Some(end_idx) = after.rfind(close) {
                let base = name[..idx].trim();
                let suffix = after[..end_idx].trim();
                if !base.is_empty() && !suffix.is_empty() {
                    return (base, Some(suffix));
                }
            }
        }
    }
    (name.trim(), None)
}

fn derive_servant_short_aliases(jp_name: &str, cn_name: &str) -> Vec<(String, String)> {
    let mut aliases: Vec<(String, String)> = Vec::new();
    let (jp_base, jp_suffix) = split_bracket_suffix(jp_name);
    let (cn_base, cn_suffix) = split_bracket_suffix(cn_name);

    let cn_first = cn_base
        .split(['·', '・', '=', '＝'])
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(cn_base);

    if let Some(jp_first) = jp_base.split('・').next().map(str::trim) {
        if jp_first != jp_base && jp_first.chars().count() >= 2 {
            if let Some(jsuf) = jp_suffix {
                let csuf_rendered = cn_suffix
                    .map(|cs| format!("{}〔{}〕", cn_first, cs))
                    .unwrap_or_else(|| cn_name.to_string());
                aliases.push((format!("{}〔{}〕", jp_first, jsuf), csuf_rendered.clone()));
                aliases.push((format!("{}({})", jp_first, jsuf), csuf_rendered.clone()));
                aliases.push((format!("{}（{}）", jp_first, jsuf), csuf_rendered));
            }
            if jp_suffix.is_none() {
                aliases.push((jp_first.to_string(), cn_first.to_string()));
            }
        }
    }

    if let Some((jp_left, jp_right)) = jp_base.split_once(['=', '＝']) {
        let jl = jp_left.trim();
        let jr = jp_right.trim();
        if jr.chars().count() >= 2 {
            let cn_right = cn_base
                .split(['·', '・', '=', '＝'])
                .last()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(cn_base);
            aliases.push((jr.to_string(), cn_right.to_string()));
        }
        if jl.chars().count() >= 2 {
            aliases.push((jl.to_string(), cn_first.to_string()));
        }
    }

    if let Some(jsuf) = jp_suffix {
        aliases.push((format!("{}({})", jp_base, jsuf), cn_name.to_string()));
        aliases.push((format!("{}（{}）", jp_base, jsuf), cn_name.to_string()));
    }

    aliases.sort_by(|a, b| b.0.chars().count().cmp(&a.0.chars().count()));
    aliases
}

/// Returns true if `ch` is a Japanese Katakana character or prolonged sound mark (`ー`).
/// Used to enforce word-boundary checks so short katakana names/terms (e.g. `ヴァン`, `カルデア`)
/// never corrupt unrelated katakana words (`サーヴァント`, `カルデアン`).
fn is_katakana_word_char(ch: char) -> bool {
    ('\u{30A1}'..='\u{30FA}').contains(&ch) || ch == 'ー'
}

/// Replace occurrences of `needle` with `replacement` while preventing mid-word katakana splits
/// when `needle` starts or ends with a katakana character.
fn replace_katakana_bounded(input: &str, needle: &str, replacement: &str) -> String {
    if needle.is_empty() || !input.contains(needle) {
        return input.to_string();
    }
    let check_left = needle.chars().next().map(is_katakana_word_char).unwrap_or(false);
    let check_right = needle.chars().last().map(is_katakana_word_char).unwrap_or(false);
    if !check_left && !check_right {
        return input.replace(needle, replacement);
    }

    let mut out = String::with_capacity(input.len());
    let mut cursor = 0;
    while let Some(rel) = input[cursor..].find(needle) {
        let start = cursor + rel;
        let end = start + needle.len();
        let left_blocked = check_left
            && input[..start]
                .chars()
                .next_back()
                .map(is_katakana_word_char)
                .unwrap_or(false);
        let right_blocked = check_right
            && input[end..]
                .chars()
                .next()
                .map(is_katakana_word_char)
                .unwrap_or(false);
        out.push_str(&input[cursor..start]);
        if left_blocked || right_blocked {
            out.push_str(needle);
        } else {
            out.push_str(replacement);
        }
        cursor = end;
    }
    out.push_str(&input[cursor..]);
    out
}

/// Layer 3b: Built-in FGO high-frequency event/gacha template phrases (ordered longest-first).
fn apply_gacha_template_phrases(input: &str) -> String {
    const TEMPLATES: &[(&str, &str)] = &[
        ("ピックアップ召喚(日替り)", "推荐召唤(每日替换)"),
        ("ピックアップ召喚（日替り）", "推荐召唤(每日替换)"),
        ("ピックアップ召喚(日替わり)", "推荐召唤(每日替换)"),
        ("ピックアップ召喚（日替わり）", "推荐召唤(每日替换)"),
        ("ピックアップ2召喚", "推荐召唤2"),
        ("ピックアップ3召喚", "推荐召唤3"),
        ("ピックアップ4召喚", "推荐召唤4"),
        ("ピックアップ5召喚", "推荐召唤5"),
        ("ピックアップ召喚", "推荐召唤"),
        ("ピックアップ2", "推荐2"),
        ("ピックアップ3", "推荐3"),
        ("ピックアップ4", "推荐4"),
        ("ピックアップ5", "推荐5"),
        ("ピックアップ", "推荐"),
        ("デスティニーオーダー召喚", "命运召唤"),
        ("デスティニーオーダー", "命运召唤"),
        ("スタートダッシュ召喚", "新手启程召唤"),
        ("スタートダッシュ", "新手启程"),
        ("ステップアップ召喚", "阶梯召唤"),
        ("ステップアップ", "阶梯"),
        ("フレンドポイント召喚", "友情点召唤"),
        ("ストーリー召喚", "剧情召唤"),
        ("クラス別召喚", "职阶别召唤"),
        ("クラス別", "职阶别"),
        ("福袋召喚", "福袋召唤"),
        ("期間限定", "期间限定"),
        ("開幕直前", "开幕前夕"),
        ("開幕記念", "开幕纪念"),
        ("配信開始記念", "配信纪念"),
        ("リリース記念", "实装纪念"),
        ("開催記念", "举办纪念"),
        ("放送記念", "播出纪念"),
        ("公演記念", "公演纪念"),
        ("公開記念", "上映纪念"),
        ("復刻版", "复刻版"),
        ("復刻", "复刻"),
        ("記念", "纪念"),
        ("開催", "举办"),
        ("日替わり", "每日替换"),
        ("日替り", "每日替换"),
        ("コラボレーションイベント", "联动活动"),
        ("コラボレーション", "联动"),
        ("コラボ", "联动"),
        ("ボーイズコレクション", "男性精选"),
        ("アドバンスドクエスト", "进阶关卡"),
        ("メインクエスト", "主线关卡"),
        ("フリークエスト", "自由关卡"),
        ("強化クエスト", "强化关卡"),
        ("幕間の物語", "幕间物语"),
        ("聖杯戦線", "圣杯战线"),
        ("ログインボーナス", "登录奖励"),
        ("キャンペーン", "活动"),
        ("イベント", "活动"),
        ("スペシャル", "特别"),
        ("アニバーサリー", "周年"),
        ("サーヴァント", "从者"),
        ("コマンドコード", "指令纹章"),
        ("クエスト", "关卡"),
        ("カルデア", "迦勒底"),
        ("マスター", "御主"),
        ("ミッション", "任务"),
        ("ショップ", "商店"),
        ("ガチャ", "卡池"),
        ("クリア", "通关"),
        ("ブロック", "赛区"),
        ("アニメーション", "动画"),
        ("アニメ", "动画"),
        ("お正月", "新年"),
        ("はじめまして", "初次见面"),
        ("セイバークラス", "Saber职阶"),
        ("アーチャークラス", "Archer职阶"),
        ("ランサークラス", "Lancer职阶"),
        ("ライダークラス", "Rider职阶"),
        ("キャスタークラス", "Caster职阶"),
        ("アサシンクラス", "Assassin职阶"),
        ("バーサーカークラス", "Berserker职阶"),
        ("ルーラークラス", "Ruler职阶"),
        ("アヴェンジャークラス", "Avenger职阶"),
        ("アルターエゴクラス", "AlterEgo职阶"),
        ("ムーンキャンサークラス", "MoonCancer职阶"),
        ("フォーリナークラス", "Foreigner职阶"),
        ("プリテンダークラス", "Pretender职阶"),
        ("ビーストクラス", "Beast职阶"),
        ("シールダークラス", "Shielder职阶"),
        ("セイバー", "Saber"),
        ("アーチャー", "Archer"),
        ("ランサー", "Lancer"),
        ("ライダー", "Rider"),
        ("キャスター", "Caster"),
        ("アサシン", "Assassin"),
        ("バーサーカー", "Berserker"),
        ("ルーラー", "Ruler"),
        ("アヴェンジャー", "Avenger"),
        ("アルターエゴ", "AlterEgo"),
        ("ムーンキャンサー", "MoonCancer"),
        ("フォーリナー", "Foreigner"),
        ("プリテンダー", "Pretender"),
        ("ビースト", "Beast"),
        ("シールダー", "Shielder"),
        ("バレンタイン", "情人节"),
        ("ホワイトデー", "白色情人节"),
        ("ニューイヤー", "新春"),
        ("クリスマス", "圣诞节"),
        ("ハロウィン", "万圣节"),
        ("サマー", "泳装"),
        ("水着", "泳装"),
        ("オルタ", "Alter"),
        ("リリィ", "Lily"),
        ("サンタ", "圣诞"),
        ("エクストラ", "Extra"),
        ("三騎士", "上三骑"),
        ("四騎士", "下四骑"),
        ("男女別", "男女别"),
        ("前編", "前篇"),
        ("後編", "后篇"),
        ("先行登場", "先行登场"),
        ("新登場", "新登场"),
        ("聖晶石", "圣晶石"),
        ("確定", "保底"),
        ("有償", "付费"),
        ("無料", "免费"),
        ("召喚", "召唤"),
    ];

    let mut out = input.to_string();
    for (jp, cn) in TEMPLATES {
        if out.contains(jp) {
            out = replace_katakana_bounded(&out, jp, cn);
        }
    }
    out
}

fn normalize_fullwidth_ascii(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        let mapped = match ch {
            'Ａ'..='Ｚ' | 'ａ'..='ｚ' | '０'..='９' | '＝' | '－' => {
                char::from_u32(ch as u32 - 0xFEE0).unwrap_or(ch)
            }
            // Atlas JP gacha banners frequently use halfwidth katakana middle dot (U+FF65)
            // whereas JP basic_servant names use fullwidth middle dot (U+30FB)
            '\u{FF65}' => '・',
            '\u{3000}' => ' ',
            _ => ch,
        };
        out.push(mapped);
    }
    out
}

fn collapse_extra_spaces(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_space = false;
    for ch in input.trim().chars() {
        if ch == ' ' {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    out
}

struct GachaBannerTranslator {
    /// svtId -> (jp_name, cn_name)
    svt_names: HashMap<u32, (String, String)>,
    /// Global exact JP servant name -> CN name, sorted longest JP name first
    exact_servant_pairs: Vec<(String, String)>,
    /// Collision-free global short JP servant name (len >= 3) -> CN short name, longest first
    short_servant_pairs: Vec<(String, String)>,
    /// gacha_terms from jp_names.json (+ cloud overlay), longest first
    gacha_terms: Vec<(String, String)>,
}

impl GachaBannerTranslator {
    fn from_sources(
        jp_servants: &[(u32, String)],
        cn_servants: &[(u32, String)],
        true_names: &HashMap<String, String>,
        jp_names: &JpNamesCatalog,
    ) -> Self {
        let mut cn_by_id: HashMap<u32, String> = HashMap::new();
        for (id, name) in cn_servants {
            if *id > 0 && !name.trim().is_empty() {
                cn_by_id.insert(*id, name.trim().to_string());
            }
        }
        for (id_str, name) in true_names {
            if let Ok(id) = id_str.parse::<u32>() {
                if !name.trim().is_empty() {
                    cn_by_id.insert(id, name.trim().to_string());
                }
            }
        }
        for (id_str, name) in &jp_names.servants {
            if let Ok(id) = id_str.parse::<u32>() {
                if !name.trim().is_empty() {
                    cn_by_id.insert(id, name.trim().to_string());
                }
            }
        }

        let mut svt_names: HashMap<u32, (String, String)> = HashMap::new();
        let mut exact_map: HashMap<String, String> = HashMap::new();
        let mut short_candidates: HashMap<String, Option<String>> = HashMap::new();

        for (id, raw_jp) in jp_servants {
            let jp_norm = normalize_fullwidth_ascii(raw_jp.trim());
            let jp = jp_norm.as_str();
            if *id == 0 || jp.is_empty() {
                continue;
            }
            let Some(cn) = cn_by_id.get(id) else {
                continue;
            };
            if cn.is_empty() {
                continue;
            }
            svt_names.insert(*id, (jp.to_string(), cn.clone()));
            exact_map.entry(jp.to_string()).or_insert_with(|| cn.clone());

            // Derive bracketed short forms (e.g. アルトリア〔オルタ〕) and collision-free first-token aliases
            let (jp_base, jp_suffix) = split_bracket_suffix(jp);
            let (cn_base, cn_suffix) = split_bracket_suffix(cn);
            if let Some(jp_first) = jp_base.split('・').next().map(str::trim) {
                if jp_first != jp_base && !jp_first.is_empty() {
                    let cn_first = cn_base
                        .split(['·', '・'])
                        .next()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(cn_base);
                    if let Some(jsuf) = jp_suffix {
                        let rendered = cn_suffix
                            .map(|cs| format!("{}〔{}〕", cn_first, cs))
                            .unwrap_or_else(|| cn.clone());
                        exact_map
                            .entry(format!("{}〔{}〕", jp_first, jsuf))
                            .or_insert(rendered);
                    }
                    if jp_first.chars().count() >= 3 && jp_first != cn_first {
                        short_candidates
                            .entry(jp_first.to_string())
                            .and_modify(|slot| {
                                if slot.as_deref() != Some(cn_first) {
                                    *slot = None;
                                }
                            })
                            .or_insert_with(|| Some(cn_first.to_string()));
                    }
                }
            }
        }

        let mut exact_servant_pairs: Vec<(String, String)> = exact_map
            .into_iter()
            .filter(|(j, c)| !j.is_empty() && !c.is_empty() && j != c)
            .collect();
        exact_servant_pairs.sort_by(|a, b| {
            b.0.chars()
                .count()
                .cmp(&a.0.chars().count())
                .then_with(|| a.0.cmp(&b.0))
        });

        let exact_keys: HashSet<&str> = exact_servant_pairs
            .iter()
            .map(|(j, _)| j.as_str())
            .collect();
        let mut short_servant_pairs: Vec<(String, String)> = short_candidates
            .into_iter()
            .filter_map(|(j, c_opt)| {
                let c = c_opt?;
                if exact_keys.contains(j.as_str()) || j == c {
                    None
                } else {
                    Some((j, c))
                }
            })
            .collect();
        short_servant_pairs.sort_by(|a, b| {
            b.0.chars()
                .count()
                .cmp(&a.0.chars().count())
                .then_with(|| a.0.cmp(&b.0))
        });

        let mut gacha_terms: Vec<(String, String)> = jp_names
            .gacha_terms
            .iter()
            .filter(|(k, v)| !k.trim().is_empty() && !v.trim().is_empty())
            .map(|(k, v)| (normalize_fullwidth_ascii(k), v.clone()))
            .collect();
        gacha_terms.sort_by(|a, b| {
            b.0.chars()
                .count()
                .cmp(&a.0.chars().count())
                .then_with(|| a.0.cmp(&b.0))
        });

        Self {
            svt_names,
            exact_servant_pairs,
            short_servant_pairs,
            gacha_terms,
        }
    }

    fn translate(&self, raw_jp: &str, featured_svt_ids: &[u32]) -> String {
        if raw_jp.trim().is_empty() {
            return raw_jp.to_string();
        }
        let mut out = normalize_fullwidth_ascii(raw_jp);

        // Layer 1a: Exact replacement for featured servants first (longest JP name first)
        let mut featured_matched: HashSet<u32> = HashSet::new();
        let mut featured_pairs: Vec<(u32, &str, &str)> = featured_svt_ids
            .iter()
            .filter_map(|id| {
                self.svt_names
                    .get(id)
                    .map(|(jp, cn)| (*id, jp.as_str(), cn.as_str()))
            })
            .collect();
        featured_pairs.sort_by(|a, b| b.1.chars().count().cmp(&a.1.chars().count()));
        for (svt_id, jp_name, cn_name) in &featured_pairs {
            if !jp_name.is_empty() && out.contains(*jp_name) {
                let next = replace_katakana_bounded(&out, jp_name, cn_name);
                if next != out {
                    out = next;
                    featured_matched.insert(*svt_id);
                }
            }
        }

        // Layer 1b: Global exact JP servant name replacement (longest first, katakana boundary safe)
        for (jp_name, cn_name) in &self.exact_servant_pairs {
            if out.contains(jp_name.as_str()) {
                out = replace_katakana_bounded(&out, jp_name.as_str(), cn_name.as_str());
            }
        }

        // Protect common FGO katakana nouns before short-alias fallbacks so short names (e.g. `ヴァン`)
        // can never split words like `サーヴァント` into `サー梵高ト`.
        out = replace_katakana_bounded(&out, "サーヴァント", "从者");

        // Layer 1c: Featured / single-main-rateup alias & short-name fallback (katakana boundary safe)
        for (svt_id, jp_name, cn_name) in &featured_pairs {
            if featured_matched.contains(svt_id) {
                continue;
            }
            for (jp_alias, cn_alias) in derive_servant_short_aliases(jp_name, cn_name) {
                if jp_alias.chars().count() >= 2 && out.contains(&jp_alias) {
                    let next = replace_katakana_bounded(&out, &jp_alias, &cn_alias);
                    if next != out {
                        out = next;
                        break;
                    }
                }
            }
        }

        // Layer 1d: Collision-free global short servant name fallback (len >= 3, longest first, katakana boundary safe)
        for (jp_short, cn_short) in &self.short_servant_pairs {
            if out.contains(jp_short.as_str()) {
                out = replace_katakana_bounded(&out, jp_short.as_str(), cn_short.as_str());
            }
        }

        // Layer 2: Standardize all 15 class parentheticals to CN English class names
        out = standardize_class_parentheticals(&out);

        // Layer 3a: Longest-match gacha_terms dictionary from jp_names.json (+ cloud overlay, katakana boundary safe)
        for (jp_term, cn_term) in &self.gacha_terms {
            if out.contains(jp_term.as_str()) {
                out = replace_katakana_bounded(&out, jp_term.as_str(), cn_term.as_str());
            }
        }

        // Layer 3b: High-frequency FGO event/gacha template phrases
        out = apply_gacha_template_phrases(&out);

        // Layer 3c: Kyujitai / Japanese kanji -> Simplified Chinese normalization
        out = normalize_jp_kanji_to_sc(&out);

        collapse_extra_spaces(&out)
    }
}

fn extract_basic_servant_names(raw: &[Value]) -> Vec<(u32, String)> {
    raw.iter()
        .filter_map(|v| {
            let id = val_u32(v.get("id"));
            let name = val_str(v.get("name"));
            if id > 0 && !name.trim().is_empty() {
                Some((id, name))
            } else {
                None
            }
        })
        .collect()
}

pub async fn fetch_gacha_banners(region: &str) -> Result<GachaBannerBundle> {
    let norm_region = if region.eq_ignore_ascii_case("jp") {
        "JP"
    } else {
        "CN"
    };
    let url = if norm_region == "JP" {
        ATLAS_JP_GACHA_URL
    } else {
        ATLAS_CN_GACHA_URL
    };
    let client = reqwest::Client::builder()
        .user_agent("FGOBondTool/0.8")
        .connect_timeout(std::time::Duration::from_secs(20))
        .read_timeout(std::time::Duration::from_secs(45))
        .timeout(std::time::Duration::from_secs(90))
        .build()?;

    let (raw_banners, translator_opt) = if norm_region == "JP" {
        let gacha_fut = fetch_required_json_with_retry::<Vec<Value>>(
            &client,
            url,
            "JP/nice_gacha",
            "拉取或解析卡池名称表失败",
        );
        let jp_basic_fut = fetch_optional_json_with_retry::<Vec<Value>>(
            &client,
            ATLAS_JP_BASIC_SERVANTS_URL,
            "JP/basic_servant",
            2,
        );
        let cn_basic_fut = fetch_optional_json_with_retry::<Vec<Value>>(
            &client,
            ATLAS_CN_BASIC_SERVANTS_URL,
            "CN/basic_servant",
            2,
        );
        let remote_jp_names_fut = async {
            tokio::time::timeout(
                std::time::Duration::from_secs(5),
                fetch_optional_json_with_retry::<JpNamesCatalog>(
                    &client,
                    REMOTE_JP_NAMES_URL,
                    "Cloud/jp_names",
                    1,
                ),
            )
            .await
            .ok()
            .flatten()
        };

        let (gacha_res, jp_basic_opt, cn_basic_opt, remote_jp_names_opt) =
            tokio::join!(gacha_fut, jp_basic_fut, cn_basic_fut, remote_jp_names_fut);
        let raw_banners = gacha_res?;

        let mut jp_names = load_jp_names();
        if let Some(remote) = remote_jp_names_opt {
            jp_names.merge_from(remote);
        }
        let true_names = load_true_names();

        let jp_svts = jp_basic_opt
            .as_deref()
            .map(extract_basic_servant_names)
            .unwrap_or_default();

        // Seed CN names from embedded offline bundle first (offloaded to blocking pool so gzip
        // decompression + JSON parsing never stall a Tokio async worker), then overlay fresh CN/basic_servant.json
        let mut cn_svts: Vec<(u32, String)> = tokio::task::spawn_blocking(|| {
            load_embedded_master_seed()
                .map(|(m, _)| m.servants.into_iter().map(|s| (s.id, s.name)).collect())
                .unwrap_or_default()
        })
        .await
        .unwrap_or_default();
        if let Some(cn_raw) = cn_basic_opt.as_deref() {
            cn_svts.extend(extract_basic_servant_names(cn_raw));
        }

        let translator =
            GachaBannerTranslator::from_sources(&jp_svts, &cn_svts, &true_names, &jp_names);
        (raw_banners, Some(translator))
    } else {
        let raw_banners = fetch_required_json_with_retry::<Vec<Value>>(
            &client,
            url,
            "CN/nice_gacha",
            "拉取或解析卡池名称表失败",
        )
        .await?;
        (raw_banners, None)
    };

    let mut banners: Vec<GachaBannerInfo> = Vec::with_capacity(raw_banners.len());
    for g in raw_banners {
        let id = val_u32(g.get("id"));
        if id == 0 {
            continue;
        }
        let orig_name = val_str(g.get("name"));
        let gacha_type = val_str(g.get("type"));
        let opened_at = g.get("openedAt").and_then(|v| v.as_u64()).unwrap_or(0);
        let closed_at = g.get("closedAt").and_then(|v| v.as_u64()).unwrap_or(0);
        let featured_svt_ids: Vec<u32> = g
            .get("featuredSvtIds")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_u64().map(|n| n as u32))
                    .filter(|&n| n > 0 && n < 9_000_000)
                    .collect()
            })
            .unwrap_or_default();
        let (name, raw_name) = if let Some(ref translator) = translator_opt {
            let translated = translator.translate(&orig_name, &featured_svt_ids);
            (translated, orig_name)
        } else {
            (orig_name, String::new())
        };
        banners.push(GachaBannerInfo {
            id,
            name,
            raw_name,
            gacha_type,
            opened_at,
            closed_at,
            featured_svt_ids,
        });
    }

    Ok(GachaBannerBundle {
        region: norm_region.to_string(),
        updated_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
        banners,
    })
}

pub async fn fetch_and_build_cn_master(
    app_data_dir: &PathBuf,
) -> Result<(MasterData, Vec<ServantDetail>)> {
    let client = reqwest::Client::builder()
        .user_agent("FGOBondTool/0.8")
        .connect_timeout(std::time::Duration::from_secs(25))
        .read_timeout(std::time::Duration::from_secs(75))
        .timeout(std::time::Duration::from_secs(240))
        .build()?;

    // Wave 1: CN core endpoints + enums
    // On Android, fetch sequentially to keep peak serde_json::Value heap memory well below mobile OOM limits.
    #[cfg(target_os = "android")]
    let (svt_resp, equip_resp, item_resp, cc_resp, enums_opt) = {
        let svt_resp = fetch_required_json_with_retry::<Vec<Value>>(
            &client,
            ATLAS_CN_SERVANTS_URL,
            "CN/nice_servant",
            "拉取或解析国服从者数据失败",
        )
        .await?;
        let equip_resp = fetch_required_json_with_retry::<Vec<Value>>(
            &client,
            ATLAS_CN_EQUIPS_URL,
            "CN/nice_equip",
            "拉取或解析国服礼装数据失败",
        )
        .await?;
        let item_resp = fetch_required_json_with_retry::<Vec<Value>>(
            &client,
            ATLAS_CN_ITEMS_URL,
            "CN/nice_item",
            "拉取或解析国服道具数据失败",
        )
        .await?;
        let cc_resp = fetch_required_json_with_retry::<Vec<Value>>(
            &client,
            ATLAS_CN_COMMAND_CODES_URL,
            "CN/nice_command_code",
            "拉取或解析国服指令纹章数据失败",
        )
        .await?;
        let enums_opt = fetch_optional_json_with_retry::<Value>(
            &client,
            ATLAS_CN_ENUMS_URL,
            "CN/nice_enums",
            2,
        )
        .await;
        (svt_resp, equip_resp, item_resp, cc_resp, enums_opt)
    };

    #[cfg(not(target_os = "android"))]
    let (svt_resp, equip_resp, item_resp, cc_resp, enums_opt) = {
        // Gentle staged concurrency (at most 2 streams at a time) so weak domestic direct connections
        // don't starve a 60MB `nice_servant.json` download into timing out.
        let (svt_res, enums_opt) = tokio::join!(
            fetch_required_json_with_retry::<Vec<Value>>(
                &client,
                ATLAS_CN_SERVANTS_URL,
                "CN/nice_servant",
                "拉取或解析国服从者数据失败",
            ),
            fetch_optional_json_with_retry::<Value>(
                &client,
                ATLAS_CN_ENUMS_URL,
                "CN/nice_enums",
                2,
            ),
        );
        let svt_resp = svt_res?;

        let (equip_res, item_res) = tokio::join!(
            fetch_required_json_with_retry::<Vec<Value>>(
                &client,
                ATLAS_CN_EQUIPS_URL,
                "CN/nice_equip",
                "拉取或解析国服礼装数据失败",
            ),
            fetch_required_json_with_retry::<Vec<Value>>(
                &client,
                ATLAS_CN_ITEMS_URL,
                "CN/nice_item",
                "拉取或解析国服道具数据失败",
            ),
        );
        let equip_resp = equip_res?;
        let item_resp = item_res?;

        let cc_resp = fetch_required_json_with_retry::<Vec<Value>>(
            &client,
            ATLAS_CN_COMMAND_CODES_URL,
            "CN/nice_command_code",
            "拉取或解析国服指令纹章数据失败",
        )
        .await?;

        (svt_resp, equip_resp, item_resp, cc_resp, enums_opt)
    };

    // Wave 2: Auxiliary CN release timestamps + JP future-sight (graceful degradation with retries)
    // On Android, skip concurrent JP full-dataset fetch during initial CN build to prevent rust_oom
    // (holding both CN & JP raw serde_json::Value trees simultaneously exceeds Android heap limits).
    #[cfg(target_os = "android")]
    let (wars_opt, shops_opt, jp_svt_opt, jp_equip_opt, remote_jp_names_opt): (
        Option<Vec<RawWar>>,
        Option<Vec<RawShop>>,
        Option<Vec<Value>>,
        Option<Vec<Value>>,
        Option<JpNamesCatalog>,
    ) = {
        let wars_opt = fetch_optional_json_with_retry::<Vec<RawWar>>(
            &client,
            ATLAS_CN_WARS_URL,
            "CN/nice_war",
            2,
        )
        .await;
        let shops_opt = fetch_optional_json_with_retry::<Vec<RawShop>>(
            &client,
            ATLAS_CN_SHOPS_URL,
            "CN/nice_shop",
            2,
        )
        .await;
        (wars_opt, shops_opt, None, None, None)
    };

    #[cfg(not(target_os = "android"))]
    let (wars_opt, shops_opt, jp_svt_opt, jp_equip_opt, remote_jp_names_opt) = {
        let wars_fut = fetch_optional_json_with_retry::<Vec<RawWar>>(
            &client,
            ATLAS_CN_WARS_URL,
            "CN/nice_war",
            2,
        );
        let shops_fut = fetch_optional_json_with_retry::<Vec<RawShop>>(
            &client,
            ATLAS_CN_SHOPS_URL,
            "CN/nice_shop",
            2,
        );
        let jp_svt_fut = fetch_optional_json_with_retry::<Vec<Value>>(
            &client,
            ATLAS_JP_SERVANTS_URL,
            "JP/nice_servant",
            3,
        );
        let jp_equip_fut = fetch_optional_json_with_retry::<Vec<Value>>(
            &client,
            ATLAS_JP_EQUIPS_URL,
            "JP/nice_equip",
            3,
        );
        // Cap remote GitHub dictionary fetch to 5s so blocked domestic networks never stall Wave 2
        let remote_jp_names_fut = async {
            tokio::time::timeout(
                std::time::Duration::from_secs(5),
                fetch_optional_json_with_retry::<JpNamesCatalog>(
                    &client,
                    REMOTE_JP_NAMES_URL,
                    "Cloud/jp_names",
                    1,
                ),
            )
            .await
            .ok()
            .flatten()
        };

        // Gentle 2-stage concurrency for Wave 2 as well so JP ~60MB servant JSON doesn't fight JP equips on slow links
        let (jp_svt_opt, wars_opt) = tokio::join!(jp_svt_fut, wars_fut);
        let (jp_equip_opt, shops_opt, remote_jp_names_opt) =
            tokio::join!(jp_equip_fut, shops_fut, remote_jp_names_fut);
        (
            wars_opt,
            shops_opt,
            jp_svt_opt,
            jp_equip_opt,
            remote_jp_names_opt,
        )
    };
    let jp_names = load_jp_names_with_overlay(app_data_dir, remote_jp_names_opt);
    let effective_jp_equips = if jp_svt_opt.is_some() {
        jp_equip_opt.as_deref()
    } else {
        None
    };
    let (quest_open_map, costume_open_map) = build_open_timestamp_maps(wars_opt, shops_opt);
    let now_ts = chrono::Utc::now().timestamp();

    let (data, servant_details) = build_master_from_raw_with_jp_names(
        now_ts,
        &svt_resp,
        &equip_resp,
        &item_resp,
        &cc_resp,
        enums_opt.as_ref(),
        &quest_open_map,
        &costume_open_map,
        jp_svt_opt.as_deref(),
        effective_jp_equips,
        &jp_names,
    );

    // Note: Caller writes SQLite servant_details with `data.revision` FIRST, then calls `save_master_json`
    // so summary JSON and SQLite details never get stuck on mismatched revisions!
    Ok((data, servant_details))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_parse_dual_form_and_special_attack_nps() {
        let trait_names = load_trait_names();
        let mut trait_id_map = HashMap::new();
        trait_id_map.insert(202, "attributeHuman".to_string());
        trait_id_map.insert(2008, "weakToEnumaElish".to_string());

        // Morgan-like NP: pre-NP buff (knightsOfTheRound, fae) + damageNpIndividual (attributeHuman)
        let morgan = json!({
            "noblePhantasms": [{
                "id": 704001, "num": 1, "priority": 101, "card": 2, "name": "理想乡",
                "detail": "特攻",
                "npDistribution": [10,20,30,40],
                "functions": [
                    {
                        "funcType": "addStateShort", "funcTargetType": "self",
                        "svals": [{"Value": 500}],
                        "buffs": [{
                            "type": "upDamage",
                            "ckOpIndv": [{"id": 2795, "name": "knightsOfTheRound"}, {"id": 1177, "name": "fae"}]
                        }]
                    },
                    {
                        "funcType": "damageNpIndividual", "funcTargetType": "enemyAll",
                        "svals": [{"Target": 202, "Value": 3000, "Correction": 1500}, {"Target": 202, "Value": 4000, "Correction": 1500}],
                        "svals2": [{"Target": 202, "Value": 3000, "Correction": 1625}]
                    }
                ]
            }]
        });
        let (forms, _) = parse_servant_nps(&morgan, &trait_id_map, &trait_names);
        assert_eq!(forms.len(), 1);
        assert_eq!(forms[0].card, "buster");
        assert_eq!(forms[0].target_type, "aoe");
        assert_eq!(forms[0].np_damage_values, vec![3000, 4000]);
        assert_eq!(forms[0].special_oc_values, vec![1500, 1625]);
        assert!(forms[0].special_targets.iter().any(|t| t.key == "attributeHuman" && t.kind == "np_damage" && t.label == "人之力"));
        assert!(forms[0].special_targets.iter().any(|t| t.key == "fae" && t.kind == "np_pre_buff"));

        // Melusine-like dual form: Arts Single + Buster AOE
        let melusine = json!({
            "noblePhantasms": [
                {
                    "id": 304801, "num": 1, "priority": 101, "card": "arts", "name": "湖光",
                    "functions": [{"funcType": "damageNp", "funcTargetType": "enemy", "svals": [{"Value": 9000}]}]
                },
                {
                    "id": 304802, "num": 1, "priority": 102, "card": "buster", "name": "搏动",
                    "functions": [{"funcType": "damageNp", "funcTargetType": "enemyAll", "svals": [{"Value": 3000}]}]
                }
            ]
        });
        let (m_forms, _) = parse_servant_nps(&melusine, &trait_id_map, &trait_names);
        assert_eq!(m_forms.len(), 2);
        assert!(m_forms.iter().any(|f| f.card == "arts" && f.target_type == "single"));
        assert!(m_forms.iter().any(|f| f.card == "buster" && f.target_type == "aoe"));
    }

    #[test]
    fn test_parse_equip_base_mlb_and_multi_rule_mash_aura() {
        // 1. Lunchtime (base 2%, MLB 10%)
        let lunchtime = json!({
            "type": "servantEquip",
            "id": 9401970,
            "collectionNo": 330,
            "name": "迦勒底午餐时光",
            "rarity": 5,
            "cost": 12,
            "skills": [
                {
                    "num": 1, "condLimitCount": 0, "detail": "关卡通关时获得的牵绊点数增加2%",
                    "functions": [{
                        "funcType": "servantFriendshipUp", "funcTargetType": "ptFull",
                        "svals": [{"RateCount": 20}]
                    }]
                },
                {
                    "num": 1, "condLimitCount": 4, "detail": "关卡通关时获得的牵绊点数增加10%[最大解放]",
                    "functions": [{
                        "funcType": "servantFriendshipUp", "funcTargetType": "ptFull",
                        "svals": [{"RateCount": 100}]
                    }]
                }
            ]
        });
        let eq1 = parse_equip(&lunchtime).unwrap();
        assert!((eq1.base_bonus_value - 0.02).abs() < 1e-6);
        assert!((eq1.bonus_value - 0.10).abs() < 1e-6);
        assert_eq!(eq1.bond_rules.len(), 1);
        assert!((eq1.bond_rules[0].base_value - 0.02).abs() < 1e-6);
        assert!((eq1.bond_rules[0].mlb_value - 0.10).abs() < 1e-6);

        // 2. 无法操纵之物 (9405110): self 100%/200% + Mash-only ptFull 20%/40%
        let akiba = json!({
            "type": "servantEquip",
            "id": 9405110,
            "collectionNo": 1378,
            "name": "无法操纵之物",
            "rarity": 5,
            "cost": 12,
            "skills": [
                {
                    "num": 2, "condLimitCount": 0,
                    "detail": "自身在『秋叶原·爆裂！』关卡通关时获得的牵绊点数增加100%(作为助战时无效)【『秋叶原·爆裂！』活动限定】",
                    "functions": [{
                        "funcType": "servantFriendshipUp", "funcTargetType": "self",
                        "svals": [{"ApplySupportSvt": 0, "EventId": 80318, "RateCount": 1000}]
                    }]
                },
                {
                    "num": 2, "condLimitCount": 4,
                    "detail": "自身在『秋叶原·爆裂！』关卡通关时获得的牵绊点数增加200%(作为助战时无效)[最大解放]【『秋叶原·爆裂！』活动限定】",
                    "functions": [{
                        "funcType": "servantFriendshipUp", "funcTargetType": "self",
                        "svals": [{"ApplySupportSvt": 0, "EventId": 80318, "RateCount": 2000}]
                    }]
                },
                {
                    "num": 3, "condLimitCount": 0,
                    "detail": "仅当玛修·基列莱特(盾兵)装备时,己方全体<包括替补>的『秋叶原·爆裂！』关卡通关时获得的牵绊点数增加20%(作为助战时无效)【『秋叶原·爆裂！』活动限定】",
                    "actIndividuality": [{"id": 800100, "name": "unknown"}],
                    "functions": [{
                        "funcType": "servantFriendshipUp", "funcTargetType": "ptFull",
                        "svals": [{"ApplySupportSvt": 0, "EventId": 80318, "RateCount": 200}]
                    }]
                },
                {
                    "num": 3, "condLimitCount": 4,
                    "detail": "仅当玛修·基列莱特(盾兵)装备时,己方全体<包括替补>的『秋叶原·爆裂！』关卡通关时获得的牵绊点数增加40%(作为助战时无效)[最大解放]【『秋叶原·爆裂！』活动限定】",
                    "actIndividuality": [{"id": 800100, "name": "unknown"}],
                    "functions": [{
                        "funcType": "servantFriendshipUp", "funcTargetType": "ptFull",
                        "svals": [{"ApplySupportSvt": 0, "EventId": 80318, "RateCount": 400}]
                    }]
                }
            ]
        });
        let eq2 = parse_equip(&akiba).unwrap();
        assert_eq!(eq2.bond_rules.len(), 2);
        let mash_rule = eq2.bond_rules.iter().find(|r| r.target == "pt_all").unwrap();
        assert_eq!(mash_rule.event_id, Some(80318));
        assert!(mash_rule.support_invalid);
        assert_eq!(mash_rule.equipper_traits, vec!["svt:800100".to_string()]);
        assert!((mash_rule.base_value - 0.20).abs() < 1e-6);
        assert!((mash_rule.mlb_value - 0.40).abs() < 1e-6);
        assert_eq!(mash_rule.quest_scope, "any");

        // 3. 越过大洪水 (9408810): main/raid quest scope detection (R07)
        let flood = json!({
            "type": "servantEquip",
            "id": 9408810,
            "collectionNo": 2100,
            "name": "越过大洪水",
            "rarity": 5,
            "cost": 12,
            "skills": [{
                "num": 2, "condLimitCount": 4,
                "detail": "己方全体<包括替补>在『失落的创世 来自未来的方舟』的主线关卡以及团体战关卡通关时获得的牵绊点数增加35%[最大解放]【『失落的创世 来自未来的方舟』活动限定】",
                "functions": [{
                    "funcType": "servantFriendshipUp", "funcTargetType": "ptFull",
                    "svals": [{"EventId": 80559, "RateCount": 350}]
                }]
            }]
        });
        let eq3 = parse_equip(&flood).unwrap();
        assert_eq!(eq3.bond_rules.len(), 1);
        assert_eq!(eq3.bond_rules[0].quest_scope, "event_main_or_raid");
        assert!((eq3.bond_rules[0].mlb_value - 0.35).abs() < 1e-6);
    }

    #[test]
    fn test_master_update_json_failure_preserves_old_revision_and_details() {
        let tmp_dir = std::env::temp_dir().join(format!("fgo_master_r06_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let db_path = tmp_dir.join("m.db");
        let db = Database::open(&db_path).unwrap();

        let mk_master = |rev: &str| MasterData {
            revision: rev.to_string(),
            updated_at: "2026-12-26".to_string(),
            region: "CN".to_string(),
            servants: vec![],
            equips: vec![],
            quests: vec![],
            items: vec![],
            command_codes: vec![],
            event_bonuses: vec![],
            trait_names: HashMap::new(),
            has_jp_data: false,
            jp_servant_count: 0,
            jp_equip_count: 0,
        };
        let mk_detail = |atk: u32| ServantDetail {
            id: 100100,
            atk_base: 1000,
            atk_max: atk,
            hp_base: 1000,
            hp_max: 15000,
            atk_lv90: atk,
            hp_lv90: 15000,
            atk_lv100: atk,
            hp_lv100: 16000,
            atk_lv120: atk,
            hp_lv120: 18000,
            atk_growth: vec![],
            hp_growth: vec![],
            star_absorb: 100,
            star_gen: 10,
            instant_death_chance: 0,
            attribute: "earth".into(),
            gender: "female".into(),
            cards: vec![],
            hits: HashMap::new(),
            np_rate: HashMap::new(),
            illustrator: "".into(),
            cv: "".into(),
            chara_graphs: vec![],
            forms: vec![],
            skills: vec![],
            noble_phantasms: vec![],
            class_passives: vec![],
            append_passives: vec![],
            skill_materials: vec![],
            append_skill_materials: vec![],
            ascension_materials: vec![],
        };

        // 1. Initial good commit rev-1 (atk_max = 11221)
        commit_master_update(&db, &tmp_dir, &mk_master("rev-1"), &[mk_detail(11221)]).unwrap();
        assert_eq!(db.get_servant_details_revision().unwrap().as_deref(), Some("rev-1"));
        assert_eq!(
            db.get_servant_detail(100100, Some("rev-1")).unwrap().unwrap().atk_max,
            11221
        );

        // 2. Inject JSON write failure by creating a directory at versioned tmp JSON path
        let blocking_tmp = revision_tmp_path(&tmp_dir, "rev-2");
        std::fs::create_dir_all(&blocking_tmp).unwrap();
        let err = commit_master_update(&db, &tmp_dir, &mk_master("rev-2"), &[mk_detail(123456)]);
        assert!(err.is_err());

        // 3. Old summary JSON, old active revision, and old details MUST all remain untouched!
        let disk = load_cached_master_for_revision(&tmp_dir, "rev-1")
            .unwrap()
            .unwrap();
        assert_eq!(disk.revision, "rev-1");
        assert_eq!(db.get_servant_details_revision().unwrap().as_deref(), Some("rev-1"));
        assert_eq!(
            db.get_servant_detail(100100, Some("rev-1")).unwrap().unwrap().atk_max,
            11221
        );
        assert!(db.get_servant_detail(100100, Some("rev-2")).unwrap().is_none());

        // 4. R07: Simulate SQLite activation failure for rev-3 -> rev-1 disk JSON + DB MUST stay offline-usable!
        let _ = std::fs::remove_dir_all(&blocking_tmp);
        {
            let raw_conn = rusqlite::Connection::open(&db_path).unwrap();
            raw_conn
                .execute_batch(
                    "CREATE TRIGGER block_rev3_activate BEFORE INSERT ON kv_store
                     WHEN NEW.key = 'servant_details_revision' AND NEW.value = 'rev-3'
                     BEGIN SELECT RAISE(ABORT, 'simulated activation failure'); END;",
                )
                .unwrap();
        }
        let err_act =
            commit_master_update(&db, &tmp_dir, &mk_master("rev-3"), &[mk_detail(999999)]);
        assert!(err_act.is_err());
        assert_eq!(
            db.get_servant_details_revision().unwrap().as_deref(),
            Some("rev-1")
        );
        assert!(!revision_cache_path(&tmp_dir, "rev-3").exists());
        let offline_disk = load_cached_master_for_revision(&tmp_dir, "rev-1")
            .unwrap()
            .unwrap();
        assert_eq!(offline_disk.revision, "rev-1");
        assert_eq!(
            db.get_servant_detail(100100, Some("rev-1"))
                .unwrap()
                .unwrap()
                .atk_max,
            11221
        );
        assert!(db.get_servant_detail(100100, Some("rev-3")).unwrap().is_none());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_cn_upcoming_skill_excluded_from_current_and_present_in_jp_shadow() {
        let now_ts: i64 = 1_798_310_000;
        let future_ts: i64 = now_ts + 86_400 * 7;
        let mut quest_open_map = HashMap::new();
        quest_open_map.insert(91009999, future_ts);
        let costume_open_map = HashMap::new();

        let cn_svts = vec![json!({
            "type": "normal",
            "id": 100100,
            "collectionNo": 2,
            "name": "阿尔托莉雅·潘德拉贡",
            "className": "saber",
            "rarity": 5,
            "cost": 16,
            "traits": [{"id": 2, "name": "genderFemale"}],
            "skills": [
                {
                    "id": 1001, "num": 1, "priority": 1, "condQuestId": 0,
                    "name": "直感 A", "detail": "获得暴击星",
                    "functions": [{
                        "funcType": "gainNp", "funcTargetType": "self",
                        "svals": [{"Value": 2000}]
                    }]
                },
                {
                    "id": 1002, "num": 1, "priority": 2, "condQuestId": 91009999,
                    "name": "理想乡之骑士 EX", "detail": "自身NP增加50% & 攻击力提升▲",
                    "functions": [
                        {
                            "funcType": "gainNp", "funcTargetType": "self",
                            "svals": [{"Value": 5000}]
                        },
                        {
                            "funcType": "addState", "funcTargetType": "ptAll",
                            "svals": [{"Value": 200}],
                            "buffs": [{"type": "upAtk"}]
                        }
                    ]
                }
            ],
            "noblePhantasms": [{
                "id": 100101, "num": 1, "priority": 101, "card": "buster", "name": "誓约胜利之剑",
                "functions": [{"funcType": "damageNp", "funcTargetType": "enemyAll", "svals": [{"Value": 4000}]}]
            }]
        })];

        let (master, details) = build_master_from_raw(
            now_ts,
            &cn_svts,
            &[],
            &[],
            &[],
            None,
            &quest_open_map,
            &costume_open_map,
            None,
            None,
        );

        assert_eq!(master.servants.len(), 1);
        let svt = &master.servants[0];
        assert_eq!(svt.server_status, "cn");
        assert!(svt.has_upcoming_cn_content);
        assert!(!svt.has_jp_upgrade);
        // CN-current MUST exclude future skill 1002 (50% charge + atk_up)
        assert_eq!(svt.self_np_charge, 20);
        assert!(!svt.buff_tags.iter().any(|b| b.category == "atk_up"));
        // JP/future shadow MUST include future skill 1002
        assert_eq!(svt.jp_self_np_charge, 50);
        assert!(svt.jp_buff_tags.iter().any(|b| b.category == "atk_up"));

        let det = &details[0];
        let sk_open = det.skills.iter().find(|s| s.id == 1001).unwrap();
        let sk_future = det.skills.iter().find(|s| s.id == 1002).unwrap();
        assert_eq!(sk_open.availability, "cn");
        assert_eq!(sk_open.open_at, None);
        assert_eq!(sk_future.availability, "cn_upcoming");
        assert_eq!(sk_future.cond_quest_id, 91009999);
        assert_eq!(sk_future.open_at, Some(future_ts));
        assert!(sk_future.is_strengthened);
    }

    #[test]
    fn test_cn_unopened_costume_strips_has_costume_from_cn_and_keeps_in_jp_traits() {
        let now_ts: i64 = 1_798_310_000;
        let future_ts: i64 = now_ts + 86_400 * 3;
        let quest_open_map = HashMap::new();
        let mut costume_open_map = HashMap::new();
        costume_open_map.insert(
            (4000100, 11),
            CostumeOpenInfo {
                opened_at: future_ts,
                label: Some("地球总统".to_string()),
            },
        );

        // Even if Atlas pre-baked `hasCostume` (2780/2690) into CN raw traits, when ALL costumes have openedAt > now_ts,
        // CN-current MUST NOT grant `hasCostume`, while jp_traits MUST keep `hasCostume`.
        let cn_svts = vec![json!({
            "type": "normal",
            "id": 4000100,
            "collectionNo": 444,
            "name": "Ｕ－奥尔加玛丽",
            "className": "unBeast",
            "rarity": 5,
            "cost": 16,
            "traits": [
                {"id": 2, "name": "genderFemale"},
                {"id": 2780, "name": "hasCostume"}
            ],
            "extraAssets": {
                "charaGraph": {
                    "ascension": {"1": "https://example.com/1.png"},
                    "costume": {"4000130": "https://example.com/4000130a.png"}
                }
            },
            "ascensionAdd": {
                "individuality": {
                    "costume": {
                        "4000130": [
                            {"id": 2, "name": "genderFemale"},
                            {"id": 2076, "name": "superGiant"}
                        ]
                    }
                }
            },
            "skills": [],
            "noblePhantasms": []
        })];

        let (master, details) = build_master_from_raw(
            now_ts,
            &cn_svts,
            &[],
            &[],
            &[],
            None,
            &quest_open_map,
            &costume_open_map,
            None,
            None,
        );

        let svt = &master.servants[0];
        assert!(svt.has_upcoming_cn_content);
        assert_eq!(svt.upcoming_costume_open_at, Some(future_ts));
        assert!(!svt.has_costume);
        assert!(!svt.traits.iter().any(|t| t == "hasCostume"));
        assert!(!svt.traits.iter().any(|t| t == "superGiant"));
        assert!(svt.jp_traits.iter().any(|t| t == "hasCostume"));
        assert!(svt.jp_traits.iter().any(|t| t == "superGiant"));

        let cg_costume = details[0]
            .chara_graphs
            .iter()
            .find(|c| c.stage == "costume:4000130")
            .unwrap();
        assert_eq!(cg_costume.availability, "cn_upcoming");
        assert_eq!(cg_costume.open_at, Some(future_ts));
        assert_eq!(cg_costume.label, "灵衣·地球总统");
    }

    #[test]
    fn test_jp_merge_jp_only_servant_equip_and_cn_servant_jp_upgrade() {
        let now_ts: i64 = 1_798_310_000;
        let quest_open_map = HashMap::new();
        let costume_open_map = HashMap::new();

        let cn_svts = vec![json!({
            "type": "normal",
            "id": 100100,
            "collectionNo": 2,
            "name": "阿尔托莉雅·潘德拉贡",
            "className": "saber",
            "rarity": 5,
            "cost": 16,
            "traits": [{"id": 2, "name": "genderFemale"}],
            "skills": [{
                "id": 1001, "num": 1, "priority": 1, "condQuestId": 0,
                "name": "领导力 B", "detail": "己方全体攻击力提升",
                "functions": [{
                    "funcType": "addState", "funcTargetType": "ptAll",
                    "svals": [{"Value": 180}],
                    "buffs": [{"type": "upAtk"}]
                }]
            }],
            "noblePhantasms": [{
                "id": 100101, "num": 1, "priority": 101, "card": "buster", "name": "誓约胜利之剑",
                "functions": [{"funcType": "damageNp", "funcTargetType": "enemyAll", "svals": [{"Value": 4000}]}]
            }]
        })];

        let jp_svts = vec![
            // Same CN servant 100100 with extra JP-only skill upgrade (id 2695650 adding 30% NP charge)
            json!({
                "type": "normal",
                "id": 100100,
                "collectionNo": 2,
                "name": "アルトリア・ペンドラゴン",
                "className": "saber",
                "rarity": 5,
                "cost": 16,
                "traits": [{"id": 2, "name": "genderFemale"}],
                "skills": [
                    {
                        "id": 1001, "num": 1, "priority": 1, "condQuestId": 0,
                        "name": "カリスマ B", "detail": "味方全体の攻撃力をアップ",
                        "functions": [{
                            "funcType": "addState", "funcTargetType": "ptAll",
                            "svals": [{"Value": 180}],
                            "buffs": [{"type": "upAtk"}]
                        }]
                    },
                    {
                        "id": 2695650, "num": 1, "priority": 2, "condQuestId": 91019999,
                        "name": "理想郷の騎士 EX", "detail": "攻撃力アップ & NP30%チャージ▲",
                        "functions": [
                            {
                                "funcType": "addState", "funcTargetType": "ptAll",
                                "svals": [{"Value": 200}],
                                "buffs": [{"type": "upAtk"}]
                            },
                            {
                                "funcType": "gainNp", "funcTargetType": "self",
                                "svals": [{"Value": 3000}]
                            }
                        ]
                    }
                ],
                "noblePhantasms": [{
                    "id": 100101, "num": 1, "priority": 101, "card": "buster", "name": "約束された勝利の剣",
                    "functions": [{"funcType": "damageNp", "funcTargetType": "enemyAll", "svals": [{"Value": 4000}]}]
                }]
            }),
            // JP-only servant #461 Lord Logres (106500) mapped in jp_names.json
            json!({
                "type": "normal",
                "id": 106500,
                "collectionNo": 461,
                "name": "ロード・ログレス",
                "className": "saber",
                "rarity": 5,
                "cost": 16,
                "traits": [{"id": 2, "name": "genderFemale"}],
                "skills": [{
                    "id": 2600001, "num": 1, "priority": 1, "condQuestId": 0,
                    "name": "ログレスの加護 EX", "detail": "自身NP50%増加",
                    "functions": [{
                        "funcType": "gainNp", "funcTargetType": "self",
                        "svals": [{"Value": 5000}]
                    }]
                }],
                "noblePhantasms": [{
                    "id": 106501, "num": 1, "priority": 101, "card": "buster", "name": "ロンゴミニアド",
                    "functions": [{"funcType": "damageNp", "funcTargetType": "enemyAll", "svals": [{"Value": 3000}]}]
                }]
            }),
        ];

        let jp_equips = vec![json!({
            "type": "servantEquip",
            "id": 9409210,
            "collectionNo": 2583,
            "name": "記憶の大図書館",
            "rarity": 5,
            "cost": 12,
            "skills": [{
                "num": 1, "condLimitCount": 4,
                "detail": "クエストクリア時に得られる〔中立〕特性の絆を20%増やす[最大解放]",
                "functions": [{
                    "funcType": "servantFriendshipUp", "funcTargetType": "ptFull",
                    "functvals": [{"id": 302, "name": "alignmentNeutral"}],
                    "svals": [{"RateCount": 200}]
                }]
            }]
        })];

        let (master, details) = build_master_from_raw(
            now_ts,
            &cn_svts,
            &[],
            &[],
            &[],
            None,
            &quest_open_map,
            &costume_open_map,
            Some(&jp_svts),
            Some(&jp_equips),
        );

        assert!(master.has_jp_data);
        assert_eq!(master.jp_servant_count, 1);
        assert_eq!(master.jp_equip_count, 1);
        assert_eq!(master.servants.len(), 2);

        // Check CN servant with JP upgrade
        let artoria = master.servants.iter().find(|s| s.id == 100100).unwrap();
        assert_eq!(artoria.server_status, "cn");
        assert!(artoria.has_jp_upgrade);
        assert_eq!(artoria.self_np_charge, 0);
        assert_eq!(artoria.jp_self_np_charge, 30);
        let artoria_det = details.iter().find(|d| d.id == 100100).unwrap();
        let jp_sk = artoria_det.skills.iter().find(|s| s.id == 2695650).unwrap();
        assert_eq!(jp_sk.availability, "jp_only");
        assert!(jp_sk.is_strengthened);

        // Check JP-only servant
        let logres = master.servants.iter().find(|s| s.id == 106500).unwrap();
        assert_eq!(logres.server_status, "jp_only");
        assert_eq!(logres.name, "洛格雷斯之主");
        assert_eq!(logres.cn_name, "ロード・ログレス");
        assert_eq!(logres.self_np_charge, 50);
        assert_eq!(logres.jp_self_np_charge, 50);
        let logres_det = details.iter().find(|d| d.id == 106500).unwrap();
        assert_eq!(logres_det.skills[0].availability, "jp_only");
        assert_eq!(logres_det.noble_phantasms[0].availability, "jp_only");

        // Check JP-only CE
        let ce = master.equips.iter().find(|e| e.id == 9409210).unwrap();
        assert_eq!(ce.server_status, "jp_only");
        assert_eq!(ce.name, "记忆的大图书馆");
        assert!(ce.is_bond_ce);
        assert_eq!(ce.bonus_type, "trait");
        assert!((ce.bonus_value - 0.20).abs() < 1e-6);
    }

    #[test]
    fn test_olga_marie_preloaded_cn_costume_without_trait_and_backward_compat() {
        let now_ts: i64 = 1_798_310_000;
        let quest_open_map = HashMap::new();
        let costume_open_map = HashMap::new();

        // Exact schema observed on Atlas Academy CN for Olga Marie (4000100):
        // CN preloaded charaGraph.costume["4000130"] + ascensionAdd.costume["4000130"],
        // WITHOUT hasCostume in CN traits and WITHOUT any shop/quest unlock yet; JP HAS hasCostume (2780).
        let cn_svts = vec![json!({
            "type": "normal",
            "id": 4000100,
            "collectionNo": 444,
            "name": "Ｕ－奥尔加玛丽",
            "className": "unBeast",
            "rarity": 5,
            "cost": 16,
            "traits": [{"id": 2, "name": "genderFemale"}],
            "extraAssets": {
                "charaGraph": {
                    "ascension": {"1": "https://static.atlasacademy.io/CN/CharaGraph/4000100/4000100a.png"},
                    "costume": {"4000130": "https://static.atlasacademy.io/CN/CharaGraph/4000130/4000130a.png"}
                }
            },
            "ascensionAdd": {
                "individuality": {
                    "costume": {
                        "4000130": [{"id": 2, "name": "genderFemale"}, {"id": 2076, "name": "superGiant"}]
                    }
                }
            },
            "skills": [],
            "noblePhantasms": []
        })];
        let jp_svts = vec![json!({
            "type": "normal",
            "id": 4000100,
            "collectionNo": 444,
            "name": "Ｕ－オルガマリー",
            "className": "unBeast",
            "rarity": 5,
            "cost": 16,
            "traits": [{"id": 2, "name": "genderFemale"}, {"id": 2780, "name": "hasCostume"}],
            "extraAssets": {
                "charaGraph": {
                    "costume": {"4000130": "https://static.atlasacademy.io/JP/CharaGraph/4000130/4000130a.png"}
                }
            },
            "ascensionAdd": {
                "individuality": {
                    "costume": {
                        "4000130": [
                            {"id": 2, "name": "genderFemale"},
                            {"id": 2076, "name": "superGiant"},
                            {"id": 2780, "name": "hasCostume"}
                        ]
                    }
                }
            },
            "skills": [],
            "noblePhantasms": []
        })];

        let (master, details) = build_master_from_raw(
            now_ts,
            &cn_svts,
            &[],
            &[],
            &[],
            None,
            &quest_open_map,
            &costume_open_map,
            Some(&jp_svts),
            None,
        );

        let olga = &master.servants[0];
        assert!(!olga.has_costume);
        assert!(!olga.traits.iter().any(|t| t == "hasCostume"));
        assert!(olga.has_upcoming_cn_content);
        assert!(olga.has_jp_upgrade);
        assert!(olga.jp_traits.iter().any(|t| t == "hasCostume"));
        assert!(olga.jp_traits.iter().any(|t| t == "superGiant"));
        let cg = details[0]
            .chara_graphs
            .iter()
            .find(|c| c.stage == "costume:4000130")
            .unwrap();
        assert_eq!(cg.availability, "cn_upcoming");

        // Verify backward compatibility: deserializing legacy v10 MasterData JSON missing all Batch 3 fields
        let legacy_json = json!({
            "revision": "v10-123",
            "updatedAt": "2026-12-25",
            "region": "CN",
            "servants": [],
            "equips": [],
            "traitNames": {}
        });
        let parsed: MasterData = serde_json::from_value(legacy_json).unwrap();
        assert!(!parsed.has_jp_data);
        assert_eq!(parsed.jp_servant_count, 0);
        assert_eq!(parsed.jp_equip_count, 0);
    }

    #[test]
    fn test_field_conditional_buffs_and_card_res_down_parsing() {
        let mut trait_names: HashMap<String, String> = HashMap::new();
        trait_names.insert("fieldDarkness".to_string(), "黑暗".to_string());
        trait_names.insert("fieldShore".to_string(), "场地:水边".to_string());
        trait_names.insert("milleniumCastle".to_string(), "千年城".to_string());

        let mut trait_id_map: HashMap<u32, String> = HashMap::new();
        trait_id_map.insert(940001, "fieldShore".to_string());
        trait_id_map.insert(940002, "milleniumCastle".to_string());

        // 1. Phantom-like S3 (darkness field condition, cannot set field himself) + NP downTolerance (must NOT be card_res_down)
        let phantom_skill_fns = vec![json!({
            "funcType": "addState",
            "funcTargetType": "ptAll",
            "funcquestTvals": [{"id": 940003, "name": "fieldDarkness"}],
            "buffs": [{"type": "upNpdamage"}],
            "svals": [{"Value": 200}]
        })];
        let phantom_np_fns = vec![json!({
            "funcType": "addState",
            "funcTargetType": "enemyAll",
            "buffs": [{"type": "downTolerance"}],
            "svals": [{"Value": 500}]
        })];
        let empty_fields = SelfFieldSources::default();
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        parse_functions_into_buffs(
            &phantom_skill_fns,
            "skill",
            Some(3),
            "赫色的死之面具 A+",
            &trait_names,
            &empty_fields,
            &mut out,
            &mut seen,
        );
        parse_functions_into_buffs(
            &phantom_np_fns,
            "np",
            None,
            "地狱之歌",
            &trait_names,
            &empty_fields,
            &mut out,
            &mut seen,
        );
        assert_eq!(out.len(), 1, "downTolerance must NOT be added as card_res_down");
        assert_eq!(out[0].category, "np_dmg_up");
        assert_eq!(out[0].condition_text, "需黑暗场地");

        // 2. Saber Medb S2 (downDefencecommandall + cardArts -> 降蓝耐性)
        let medb_fns = vec![json!({
            "funcType": "addState",
            "funcTargetType": "enemyAll",
            "buffs": [{
                "type": "downDefencecommandall",
                "ckOpIndv": [{"name": "cardArts"}]
            }],
            "svals": [{"Value": 200}]
        })];
        let mut medb_out = Vec::new();
        let mut medb_seen = HashSet::new();
        parse_functions_into_buffs(
            &medb_fns,
            "skill",
            Some(2),
            "白色甜心淡香水 B",
            &trait_names,
            &empty_fields,
            &mut medb_out,
            &mut medb_seen,
        );
        assert_eq!(medb_out.len(), 1);
        assert_eq!(medb_out[0].category, "card_res_down");
        assert_eq!(medb_out[0].label, "降蓝耐性");
        assert_eq!(medb_out[0].value_text, "20%");

        // 3. Self-provided fields: skill grants fieldShore, NP grants milleniumCastle
        let skill_grant_fns = vec![json!({
            "funcType": "addState",
            "buffs": [{"type": "fieldIndividuality", "vals": [{"name": "fieldShore"}]}],
            "svals": [{"Value": 940001}]
        })];
        let np_grant_fns = vec![json!({
            "funcType": "addFieldChangeToField",
            "buffs": [{"type": "toFieldChangeField", "vals": [{"name": "milleniumCastle"}]}],
            "svals": [{"FieldIndividuality": 940002}]
        })];
        let mut self_fields = SelfFieldSources::default();
        collect_granted_fields_from_functions(&skill_grant_fns, &trait_id_map, &mut self_fields.skill_fields);
        collect_granted_fields_from_functions(&np_grant_fns, &trait_id_map, &mut self_fields.np_fields);

        let cond_fns = vec![
            json!({
                "funcType": "addState",
                "funcTargetType": "ptAll",
                "funcquestTvals": [{"name": "fieldShore"}],
                "buffs": [{"type": "upAtk"}],
                "svals": [{"Value": 200}]
            }),
            json!({
                "funcType": "addState",
                "funcTargetType": "ptAll",
                "funcquestTvals": [{"name": "milleniumCastle"}],
                "buffs": [{"type": "upNpdamage"}],
                "svals": [{"Value": 300}]
            }),
        ];
        let mut self_out = Vec::new();
        let mut self_seen = HashSet::new();
        parse_functions_into_buffs(
            &cond_fns,
            "skill",
            Some(1),
            "测试技能",
            &trait_names,
            &self_fields,
            &mut self_out,
            &mut self_seen,
        );
        assert_eq!(self_out.len(), 2);
        assert_eq!(self_out[0].condition_text, "水边(技能自带)");
        assert_eq!(self_out[1].condition_text, "千年城(宝具自带)");
    }

    #[test]
    fn test_compute_traits_merges_permanent_trait_add_and_filters_event_trait_add() {
        let costume_labels = HashMap::new();
        // 1. Koyanskaya of Dark style: permanent global traitAdd (eventId=0, limitCount=-1) + event-only traitAdd
        let koyan_raw = serde_json::json!({
            "traits": [
                {"id": 2, "name": "genderFemale"},
                {"id": 117, "name": "classForeigner"},
                {"id": 304, "name": "alignmentEvil"}
            ],
            "traitAdd": [
                {
                    "idx": 1,
                    "trait": [{"id": 2821, "name": "havingAnimalsCharacteristics"}],
                    "limitCount": -1,
                    "condType": "none",
                    "eventId": 0
                },
                {
                    "idx": 8043201,
                    "trait": [{"id": 9999, "name": "eventOnlyTag"}],
                    "limitCount": -1,
                    "condType": "none",
                    "eventId": 80432
                }
            ]
        });
        let (traits, stages) = compute_traits_and_stages(
            2500900,
            &koyan_raw,
            None,
            None,
            false,
            &costume_labels,
        );
        assert!(traits.iter().any(|t| t == "havingAnimalsCharacteristics"));
        assert!(!traits.iter().any(|t| t == "eventOnlyTag"));
        assert!(stages.is_empty());

        // 2. Kingprotea style: base stages rely on global traitAdd while costume overrides individuality
        let protea_raw = serde_json::json!({
            "traits": [
                {"id": 2, "name": "genderFemale"},
                {"id": 1000, "name": "servant"},
                {"id": 2036, "name": "superGiant"}
            ],
            "traitAdd": [
                {
                    "idx": 1,
                    "trait": [{"id": 2821, "name": "havingAnimalsCharacteristics"}],
                    "limitCount": -1,
                    "eventId": 0
                }
            ],
            "ascensionAdd": {
                "individuality": {
                    "ascension": {"0": [], "1": [], "2": [], "3": []},
                    "costume": {
                        "1000930": [
                            {"id": 2, "name": "genderFemale"},
                            {"id": 1000, "name": "servant"},
                            {"id": 2036, "name": "superGiant"},
                            {"id": 2821, "name": "havingAnimalsCharacteristics"}
                        ]
                    }
                }
            }
        });
        let (p_traits, p_stages) = compute_traits_and_stages(
            1000900,
            &protea_raw,
            None,
            None,
            true,
            &costume_labels,
        );
        assert!(p_traits.iter().any(|t| t == "havingAnimalsCharacteristics"));
        // Base and costume now have identical traits, so Kingprotea is no longer falsely marked costume-only!
        assert!(p_stages.is_empty());

        // 3. Stage-specific limitCount traitAdd (Mash Paladin costume lc=17 vs standard stages lc=0..3)
        let mash_raw = serde_json::json!({
            "traits": [
                {"id": 2, "name": "genderFemale"},
                {"id": 1000, "name": "servant"},
                {"id": 2654, "name": "livingHuman"}
            ],
            "traitAdd": [
                {"limitCount": 0, "eventId": 0, "trait": [{"id": 2795, "name": "knightsOfTheRound"}, {"id": 403, "name": "threeStarServant"}]},
                {"limitCount": 1, "eventId": 0, "trait": [{"id": 2795, "name": "knightsOfTheRound"}, {"id": 403, "name": "threeStarServant"}]},
                {"limitCount": 2, "eventId": 0, "trait": [{"id": 2795, "name": "knightsOfTheRound"}, {"id": 403, "name": "threeStarServant"}]},
                {"limitCount": 3, "eventId": 0, "trait": [{"id": 2795, "name": "knightsOfTheRound"}, {"id": 403, "name": "threeStarServant"}]},
                {"limitCount": 17, "eventId": 0, "trait": [{"id": 405, "name": "fiveStarServant"}]}
            ],
            "ascensionAdd": {
                "individuality": {
                    "ascension": {"0": [], "1": [], "2": [], "3": []},
                    "costume": {
                        "800190": [
                            {"id": 2, "name": "genderFemale"},
                            {"id": 1000, "name": "servant"},
                            {"id": 2654, "name": "livingHuman"}
                        ]
                    }
                }
            }
        });
        let (m_traits, m_stages) = compute_traits_and_stages(
            800100,
            &mash_raw,
            None,
            None,
            true,
            &costume_labels,
        );
        assert!(m_traits.iter().any(|t| t == "knightsOfTheRound"));
        assert!(m_traits.iter().any(|t| t == "fiveStarServant"));
        assert_eq!(m_stages.len(), 2);
        assert!(m_stages[0].traits.iter().any(|t| t == "knightsOfTheRound"));
        assert!(m_stages[1].traits.iter().any(|t| t == "fiveStarServant"));
        assert!(!m_stages[1].traits.iter().any(|t| t == "knightsOfTheRound"));
    }

    #[test]
    fn test_extract_skill_self_np_sums_self_and_party_without_double_counting_branches() {
        // U-Olga Marie S2 (self 20% + ptAll 30% = 50%)
        let olga_s2 = serde_json::json!({
            "functions": [
                {"funcType": "gainNp", "funcTargetType": "self", "svals": [{"Value": 2000}]},
                {"funcType": "gainNp", "funcTargetType": "ptAll", "svals": [{"Value": 3000}]}
            ]
        });
        assert_eq!(extract_skill_self_np(&olga_s2), 50);

        // Summer Charlotte S3 (self 30% + ptOne 30% = 60%)
        let charlotte_s3 = serde_json::json!({
            "functions": [
                {"funcType": "gainNp", "funcTargetType": "self", "svals": [{"Value": 3000}]},
                {"funcType": "gainNp", "funcTargetType": "ptOne", "svals": [{"Value": 3000}]}
            ]
        });
        assert_eq!(extract_skill_self_np(&charlotte_s3), 60);

        // Tamamo Rabbit S2 (mutually exclusive self 50% / self 50% choice = 50%)
        let rabbit_s2 = serde_json::json!({
            "functions": [
                {"funcType": "gainNp", "funcTargetType": "self", "svals": [{"Value": 5000}]},
                {"funcType": "gainNp", "funcTargetType": "self", "svals": [{"Value": 5000}]}
            ]
        });
        assert_eq!(extract_skill_self_np(&rabbit_s2), 50);

        // Scaling labels disambiguate multiple gainNp rows
        let trait_names = HashMap::new();
        let scalings = extract_skill_scalings(
            olga_s2["functions"].as_array().unwrap(),
            &trait_names,
        );
        assert_eq!(scalings.len(), 2);
        assert_eq!(scalings[0].label, "自身·NP增加");
        assert_eq!(scalings[1].label, "全队·NP增加");
    }

    #[test]
    fn test_jp_names_cloud_overlay_persists_and_merges() {
        let dir = std::env::temp_dir().join(format!(
            "fgo_jp_names_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);

        let mut remote = JpNamesCatalog::default();
        remote
            .servants
            .insert("9999999".to_string(), "云端新从者".to_string());
        remote
            .equips
            .insert("9999998".to_string(), "云端新礼装".to_string());

        let merged = load_jp_names_with_overlay(&dir, Some(remote));
        // Preserves embedded entry AND applies remote entry
        assert_eq!(
            merged.servants.get("106500").map(String::as_str),
            Some("洛格雷斯之主")
        );
        assert_eq!(
            merged.servants.get("9999999").map(String::as_str),
            Some("云端新从者")
        );
        assert_eq!(
            merged.equips.get("9999998").map(String::as_str),
            Some("云端新礼装")
        );

        // Subsequent offline load (remote=None) still picks up cached remote entries
        let offline = load_jp_names_with_overlay(&dir, None);
        assert_eq!(
            offline.servants.get("9999999").map(String::as_str),
            Some("云端新从者")
        );

        // Verify skills / nps / costumes hot-overlay actually apply during JP servant build
        let mut ext_names = offline.clone();
        ext_names
            .skills
            .insert("77001".to_string(), "云端中文技能".to_string());
        ext_names
            .nps
            .insert("88001".to_string(), "云端中文宝具".to_string());
        ext_names
            .costumes
            .insert("106501".to_string(), "星夜礼服".to_string());
        let jp_svt = json!({
            "id": 106500,
            "collectionNo": 461,
            "type": "normal",
            "name": "ロード・ログレス",
            "className": "saber",
            "rarity": 5,
            "cost": 16,
            "extraAssets": {
                "faces": { "ascension": { "1": "https://static.atlasacademy.io/JP/Faces/f_1065000.png" } },
                "charaGraph": {
                    "ascension": { "1": "https://static.atlasacademy.io/JP/CharaGraph/106500a.png" },
                    "costume": { "106501": "https://static.atlasacademy.io/JP/CharaGraph/106501a.png" }
                }
            },
            "skills": [{ "id": 77001, "num": 1, "priority": 1, "name": "原日文技能", "detail": "自身のNPを増やす", "coolDown": [7], "functions": [] }],
            "noblePhantasms": [{ "id": 88001, "num": 1, "priority": 1, "name": "原日文宝具", "card": "arts", "detail": "敵全体に強力な攻撃", "functions": [] }],
            "traits": []
        });
        let (md, dets) = build_master_from_raw_with_jp_names(
            1_798_310_000,
            &[],
            &[],
            &[],
            &[],
            None,
            &HashMap::new(),
            &HashMap::new(),
            Some(&[jp_svt]),
            Some(&[]),
            &ext_names,
        );
        assert_eq!(md.servants[0].np_forms[0].name, "云端中文宝具");
        assert_eq!(dets[0].skills[0].name, "云端中文技能");
        assert_eq!(dets[0].noble_phantasms[0].name, "云端中文宝具");
        assert!(dets[0]
            .chara_graphs
            .iter()
            .any(|g| g.stage == "costume:106501" && g.label == "灵衣·星夜礼服"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_embedded_master_seed_parses_with_cn_and_jp_data() {
        let (master, details) = load_embedded_master_seed().expect("decode embedded master seed");
        assert!(
            master.servants.len() >= 400,
            "expected >=400 servants in seed, got {}",
            master.servants.len()
        );
        assert!(
            master.equips.len() >= 2000,
            "expected >=2000 equips in seed, got {}",
            master.equips.len()
        );
        assert_eq!(details.len(), master.servants.len());
        assert!(master.has_jp_data, "embedded seed must include JP future-sight data");
        assert!(master.jp_servant_count >= 10);
        assert_eq!(
            master.updated_at, EMBEDDED_MASTER_SEED_UPDATED_AT,
            "update EMBEDDED_MASTER_SEED_UPDATED_AT whenever refreshing master_bundle_seed.fgomaster.gz"
        );

        // Upgrade policy checks (R11):
        // - older cache upgrades
        // - same-timestamp CN-only cache upgrades to CN+JP seed
        // - strictly newer CN-only cache MUST NOT be downgraded to older seed!
        let mut older = master.clone();
        older.updated_at = "2026-11-01 00:00:00".to_string();
        assert!(should_upgrade_from_embedded_seed(&older));

        let mut same_ts_cn_only = master.clone();
        same_ts_cn_only.has_jp_data = false;
        assert!(should_upgrade_from_embedded_seed(&same_ts_cn_only));

        let mut newer_cn_only = master.clone();
        newer_cn_only.updated_at = "2027-01-15 12:00:00".to_string();
        newer_cn_only.has_jp_data = false;
        assert!(
            !should_upgrade_from_embedded_seed(&newer_cn_only),
            "newer CN-only cache must never be downgraded to an older embedded seed"
        );

        assert!(!should_upgrade_from_embedded_seed(&master));
        let mut newer = master.clone();
        newer.updated_at = "2027-01-15 12:00:00".to_string();
        assert!(!should_upgrade_from_embedded_seed(&newer));

        // End-to-end offline restart guard (R11): commit a newer CN-only master with a CN-new servant
        // and strengthened skill detail, then verify reload does NOT replace it with the older seed.
        let tmp_dir = std::env::temp_dir().join(format!(
            "fgo_master_r11_test_{}_{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let db = crate::db::Database::open(&tmp_dir.join("test.db")).unwrap();

        let mut cn_newer_master = master.clone();
        cn_newer_master.revision = "cn_newer_20270115".to_string();
        cn_newer_master.updated_at = "2027-01-15 12:00:00".to_string();
        cn_newer_master.has_jp_data = false;
        let mut new_svt = cn_newer_master.servants[0].clone();
        new_svt.id = 9998880;
        new_svt.name = "新版国服实装从者".to_string();
        cn_newer_master.servants.push(new_svt);

        let mut cn_newer_details = details.clone();
        let mut new_detail = cn_newer_details[0].clone();
        new_detail.id = 9998880;
        if let Some(first_sk) = new_detail.skills.first_mut() {
            first_sk.is_strengthened = true;
            first_sk.name = "国服最新强化技能".to_string();
        }
        cn_newer_details.push(new_detail);

        commit_master_update(&db, &tmp_dir, &cn_newer_master, &cn_newer_details).unwrap();

        // Simulate offline app restart checking local revision + upgrade policy
        let active_rev = db.get_servant_details_revision().unwrap().unwrap();
        assert_eq!(active_rev, "cn_newer_20270115");
        let reloaded = load_cached_master_for_revision(&tmp_dir, &active_rev)
            .unwrap()
            .expect("reloaded newer CN master");
        assert!(
            !should_upgrade_from_embedded_seed(&reloaded),
            "offline restart must keep newer CN-only cache"
        );
        assert!(
            reloaded.servants.iter().any(|s| s.id == 9998880 && s.name == "新版国服实装从者"),
            "newer CN servant must survive offline restart"
        );
        let reloaded_detail = db
            .get_servant_detail(9998880, Some(&active_rev))
            .unwrap()
            .expect("newer CN servant detail must survive offline restart");
        assert!(reloaded_detail
            .skills
            .iter()
            .any(|sk| sk.is_strengthened && sk.name == "国服最新强化技能"));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_offline_master_bundle_plain_json_and_error_guards() {
        let (master, details) = load_embedded_master_seed().expect("decode embedded seed");
        let plain_bundle = OfflineMasterBundle {
            format_version: 1,
            exported_at: "2026-12-31 20:00:00".to_string(),
            master: master.clone(),
            details: details.clone(),
        };
        let plain_bytes = serde_json::to_vec(&plain_bundle).unwrap();
        let (m3, d3) = parse_offline_master_bundle(&plain_bytes).expect("decode plain json bundle");
        assert_eq!(m3.servants.len(), master.servants.len());
        assert_eq!(d3.len(), details.len());

        // Reject invalid payloads cleanly
        assert!(parse_offline_master_bundle(b"").is_err());
        assert!(parse_offline_master_bundle(b"not valid json").is_err());
    }

    #[test]
    fn test_jp_gacha_banner_translation_three_layers_and_hot_reload() {
        let mut jp_names = load_jp_names();
        let mut overlay = JpNamesCatalog::default();
        overlay
            .gacha_terms
            .insert("特別テスト企画".to_string(), "特别测试企划".to_string());
        jp_names.merge_from(overlay);
        assert_eq!(
            jp_names.gacha_terms.get("特別テスト企画").map(String::as_str),
            Some("特别测试企划")
        );

        let jp_servants = vec![
            (100100, "アルトリア・ペンドラゴン".to_string()),
            (100200, "アルトリア・ペンドラゴン〔オルタ〕".to_string()),
            (200200, "ギルガメッシュ".to_string()),
            (106500, "ロード・ログレス".to_string()),
            (405900, "リリス".to_string()),
            (1100300, "ジャンヌ・ダルク〔オルタ〕".to_string()),
        ];
        let cn_servants = vec![
            (100100, "阿尔托莉雅·潘德拉贡".to_string()),
            (100200, "阿尔托莉雅·潘德拉贡〔Alter〕".to_string()),
            (200200, "吉尔伽美什".to_string()),
            (1100300, "贞德〔Alter〕".to_string()),
        ];
        let true_names = load_true_names();
        let translator =
            GachaBannerTranslator::from_sources(&jp_servants, &cn_servants, &true_names, &jp_names);

        // 1. Exact JP servant name + jp_names.json servant + template phrases
        let raw1 = "期間限定「ロード・ログレス ピックアップ召喚」";
        let tr1 = translator.translate(raw1, &[106500]);
        assert_eq!(tr1, "期间限定「洛格雷斯之主 推荐召唤」");
        assert_ne!(tr1, raw1);

        // 2. Single-main-rateup short-name fallback + class parentheticals + gacha_terms + 日替り
        let raw2 = "【期間限定】「冠位戴冠戦：Saber」アルトリア(セイバー)＆ギルガメッシュ（アーチャー） ピックアップ召喚(日替り)";
        let tr2 = translator.translate(raw2, &[100100]);
        assert_eq!(
            tr2,
            "【期间限定】「冠位戴冠战：Saber」阿尔托莉雅(Saber)＆吉尔伽美什(Archer) 推荐召唤(每日替换)"
        );

        // 3. Featured servant short bracket alias (ジャンヌ〔オルタ〕) + Avenger class paren
        let raw3 = "ジャンヌ〔オルタ〕(アヴェンジャー) 復刻ピックアップ2召喚";
        let tr3 = translator.translate(raw3, &[1100300]);
        assert_eq!(tr3, "贞德〔Alter〕(Avenger) 复刻推荐召唤2");

        // 4. All 15 class parentheticals standardized to English CN conventions
        let all_15 = concat!(
            "(セイバー)(アーチャー)(ランサー)(ライダー)(キャスター)",
            "(アサシン)(バーサーカー)(ルーラー)(アヴェンジャー)(アルターエゴ)",
            "(ムーンキャンサー)(フォーリナー)(プリテンダー)(ビースト)(シールダー)"
        );
        assert_eq!(
            standardize_class_parentheticals(all_15),
            "(Saber)(Archer)(Lancer)(Rider)(Caster)(Assassin)(Berserker)(Ruler)(Avenger)(AlterEgo)(MoonCancer)(Foreigner)(Pretender)(Beast)(Shielder)"
        );

        // 5. gacha_terms longest-match + cloud overlay term + kyujitai kanji normalization
        let raw5 = "『奏章Ⅳ 人類裁決法廷 トリニティ・メタトロニオス』開幕記念 リリス 特別テスト企画 開催";
        let tr5 = translator.translate(raw5, &[405900]);
        assert_eq!(
            tr5,
            "『奏章Ⅳ 人类裁决法庭 圣洁三位一体』开幕纪念 莉莉丝 特别测试企划 举办"
        );

        // 5b. Halfwidth middle-dot normalization + katakana boundary protection (no mid-word splits) + lucky-bag classes
        let raw_halfwidth = "「第2部 終章」開幕！サーヴァント全騎ピックアップ召喚 アルトリア･ペンドラゴン(セイバー) ヴァン･ゴッホ";
        let tr_halfwidth = translator.translate(raw_halfwidth, &[100100]);
        assert!(tr_halfwidth.contains("从者全骑推荐召唤"), "got: {}", tr_halfwidth);
        assert!(tr_halfwidth.contains("阿尔托莉雅·潘德拉贡(Saber)"), "got: {}", tr_halfwidth);
        assert!(tr_halfwidth.contains("梵高"), "got: {}", tr_halfwidth);
        assert!(!tr_halfwidth.contains("ペンドラゴン"), "got: {}", tr_halfwidth);
        assert!(!tr_halfwidth.contains("サー梵高ト"), "got: {}", tr_halfwidth);

        let raw_lucky = "福袋召喚2026(紅･セイバー【壱】) カルデアン･フロラリア";
        let tr_lucky = translator.translate(raw_lucky, &[]);
        assert!(tr_lucky.contains("福袋召唤2026(红・Saber【壱】)"), "got: {}", tr_lucky);
        assert!(tr_lucky.contains("迦勒底花卉园"), "got: {}", tr_lucky);
        assert!(!tr_lucky.contains("迦勒底ン"), "got: {}", tr_lucky);

        // 6. GachaBannerInfo serialization preserves camelCase rawName with backwards-compatible default
        let banner = GachaBannerInfo {
            id: 999001,
            name: tr1.clone(),
            raw_name: raw1.to_string(),
            gacha_type: "pay".to_string(),
            opened_at: 1_750_000_000,
            closed_at: 1_751_000_000,
            featured_svt_ids: vec![106500],
        };
        let serialized = serde_json::to_value(&banner).unwrap();
        assert_eq!(serialized["name"], tr1);
        assert_eq!(serialized["rawName"], raw1);
        let legacy_json = json!({
            "id": 123,
            "name": "旧版缓存卡池",
            "gachaType": "pay",
            "openedAt": 1,
            "closedAt": 2
        });
        let parsed_legacy: GachaBannerInfo = serde_json::from_value(legacy_json).unwrap();
        assert_eq!(parsed_legacy.raw_name, "");

        // 7. Normalized ASCII '=' names in derive_servant_short_aliases generate both left & right short aliases
        let ascii_eq_aliases = derive_servant_short_aliases("ロムルス=クィリヌス", "罗慕路斯·奎里努斯");
        assert!(
            ascii_eq_aliases.iter().any(|(jp, cn)| jp == "ロムルス" && cn == "罗慕路斯"),
            "missing left alias from ASCII '=' name: {:?}",
            ascii_eq_aliases
        );
        assert!(
            ascii_eq_aliases.iter().any(|(jp, cn)| jp == "クィリヌス" && cn == "奎里努斯"),
            "missing right alias from ASCII '=' name: {:?}",
            ascii_eq_aliases
        );
        let fullwidth_eq_aliases = derive_servant_short_aliases("ロムルス＝クィリヌス", "罗慕路斯＝奎里努斯");
        assert!(
            fullwidth_eq_aliases.iter().any(|(jp, cn)| jp == "クィリヌス" && cn == "奎里努斯"),
            "missing right alias from fullwidth '＝' name: {:?}",
            fullwidth_eq_aliases
        );
    }

    #[test]
    fn test_servant_upgrade_materials_parsing_and_jp_only_item_collection() {
        let cn_items = vec![json!({
            "id": 6001,
            "name": "剑之辉石",
            "type": "skillLvUp",
            "background": "blue",
            "icon": "https://static.atlasacademy.io/CN/Items/6001.png"
        })];
        let cn_svt = json!({
            "id": 100100,
            "collectionNo": 2,
            "type": "normal",
            "name": "阿尔托莉雅·潘德拉贡",
            "className": "saber",
            "rarity": 5,
            "cost": 16,
            "ascensionMaterials": {
                "0": { "qp": 100000, "items": [{ "item": { "id": 7001, "name": "剑阶银棋", "type": "tdLvUp", "background": "silver", "icon": "https://static.atlasacademy.io/CN/Items/7001.png" }, "amount": 5 }] },
                "1": { "qp": 300000, "items": [{ "item": { "id": 7001, "name": "剑阶银棋", "type": "tdLvUp", "background": "silver", "icon": "https://static.atlasacademy.io/CN/Items/7001.png" }, "amount": 12 }] },
                "2": { "qp": 1000000, "items": [{ "item": { "id": 7101, "name": "剑阶金像", "type": "tdLvUp", "background": "gold", "icon": "https://static.atlasacademy.io/CN/Items/7101.png" }, "amount": 5 }] },
                "3": { "qp": 3000000, "items": [{ "item": { "id": 7101, "name": "剑阶金像", "type": "tdLvUp", "background": "gold", "icon": "https://static.atlasacademy.io/CN/Items/7101.png" }, "amount": 12 }] }
            },
            "skillMaterials": {
                "1": { "qp": 200000, "items": [{ "item": { "id": 6001, "name": "剑之辉石", "type": "skillLvUp", "background": "blue", "icon": "https://static.atlasacademy.io/CN/Items/6001.png" }, "amount": 5 }] },
                "2": { "qp": 400000, "items": [{ "item": { "id": 6001, "name": "剑之辉石", "type": "skillLvUp", "background": "blue", "icon": "https://static.atlasacademy.io/CN/Items/6001.png" }, "amount": 12 }] }
            },
            "appendSkillMaterials": {
                "1": { "qp": 200000, "items": [{ "item": { "id": 6001, "name": "剑之辉石", "type": "skillLvUp", "background": "blue", "icon": "https://static.atlasacademy.io/CN/Items/6001.png" }, "amount": 5 }] }
            },
            "skills": [],
            "noblePhantasms": [],
            "traits": []
        });
        let jp_only_svt = json!({
            "id": 106500,
            "collectionNo": 461,
            "type": "normal",
            "name": "ロード・ログレス",
            "className": "saber",
            "rarity": 5,
            "cost": 16,
            "ascensionMaterials": {
                "0": { "qp": 100000, "items": [{ "item": { "id": 6560, "name": "遺霊箱", "type": "skillLvUp", "background": "silver", "icon": "https://static.atlasacademy.io/JP/Items/6560.png" }, "amount": 6 }] }
            },
            "skillMaterials": {
                "1": { "qp": 200000, "items": [{ "item": { "id": 6561, "name": "星光の砂", "type": "skillLvUp", "background": "gold", "icon": "https://static.atlasacademy.io/JP/Items/6561.png" }, "amount": 4 }] },
                "9": { "qp": 20000000, "items": [{ "item": { "id": 6999, "name": "伝承結晶", "type": "skillLvUp", "background": "gold", "icon": "https://static.atlasacademy.io/JP/Items/6999.png" }, "amount": 1 }] }
            },
            "appendSkillMaterials": {
                "1": { "qp": 200000, "items": [{ "item": { "id": 6560, "name": "遺霊箱", "type": "skillLvUp", "background": "silver", "icon": "https://static.atlasacademy.io/JP/Items/6560.png" }, "amount": 3 }] }
            },
            "skills": [],
            "noblePhantasms": [],
            "traits": []
        });

        let mut jp_names = load_jp_names();
        jp_names
            .items
            .insert("6561".to_string(), "星光之砂".to_string());

        let (master, details) = build_master_from_raw_with_jp_names(
            1_798_310_000,
            &[cn_svt],
            &[],
            &cn_items,
            &[],
            None,
            &HashMap::new(),
            &HashMap::new(),
            Some(&[jp_only_svt]),
            Some(&[]),
            &jp_names,
        );

        let cn_det = details.iter().find(|d| d.id == 100100).unwrap();
        assert_eq!(cn_det.ascension_materials.len(), 4);
        assert_eq!(cn_det.ascension_materials[0].qp, 100000);
        assert_eq!(cn_det.ascension_materials[0].items[0].id, 7001);
        assert_eq!(cn_det.ascension_materials[0].items[0].amount, 5);
        assert_eq!(cn_det.skill_materials.len(), 2);
        assert_eq!(cn_det.append_skill_materials.len(), 1);

        let jp_det = details.iter().find(|d| d.id == 106500).unwrap();
        assert_eq!(jp_det.ascension_materials.len(), 1);
        assert_eq!(jp_det.skill_materials.len(), 2);
        assert_eq!(jp_det.skill_materials[0].items[0].id, 6561);
        assert_eq!(jp_det.skill_materials[1].items[0].id, 6999);

        // JP-only items missing from CN nice_item.json must be appended & deduplicated
        let item_6560 = master.items.iter().find(|i| i.id == 6560).expect("JP silver mat 6560");
        assert_eq!(item_6560.name, "遗灵箱");
        assert_eq!(item_6560.category, "mat_silver");
        assert_eq!(master.items.iter().filter(|i| i.id == 6560).count(), 1);

        let item_6561 = master.items.iter().find(|i| i.id == 6561).expect("JP gold mat 6561");
        assert_eq!(item_6561.name, "星光之砂");
        assert_eq!(item_6561.category, "mat_gold");

        let item_6999 = master.items.iter().find(|i| i.id == 6999).expect("Lore 6999");
        assert_eq!(item_6999.category, "rare");

        // Event items with gold/silver background must stay "other", never pollute mat_gold/mat_silver
        assert_eq!(classify_discovered_material_category(94001, "eventItem", "gold"), "other");
        assert_eq!(classify_discovered_material_category(94002, "eventPoint", "silver"), "other");
    }

    #[tokio::test]
    #[ignore = "Live network test against Atlas Academy CN/JP; run with -- --ignored --nocapture"]
    async fn test_live_fetch_and_build_cn_master() {
        let tmp = std::env::temp_dir();
        let (master, details) = fetch_and_build_cn_master(&tmp).await.unwrap();
        println!(
            "Live master: rev={} has_jp={} cn_svts={} jp_svts={} jp_eqs={} details={}",
            master.revision,
            master.has_jp_data,
            master.servants.iter().filter(|s| s.server_status == "cn").count(),
            master.jp_servant_count,
            master.jp_equip_count,
            details.len()
        );
        assert!(master.has_jp_data, "JP nice_servant should succeed live");
        assert!(master.jp_servant_count >= 20);
        assert!(master.jp_equip_count >= 100);
        let olga = master.servants.iter().find(|s| s.id == 4000100).unwrap();
        assert!(!olga.has_costume);
        assert!(!olga.traits.iter().any(|t| t == "hasCostume"));
        assert!(olga.jp_traits.iter().any(|t| t == "hasCostume"));
    }
}
