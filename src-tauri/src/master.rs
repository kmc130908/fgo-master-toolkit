use crate::db::Database;
use crate::models::{
    BuffTag, CharaGraphEntry, EquipBondRule, EventBondPreset, EventServantBonus,
    MasterCommandCode, MasterData, MasterEquip, MasterItem, MasterQuest, MasterServant,
    NpFormSummary, NpSpecialTarget, ServantDetail, ServantFormProfile, ServantNpDetail,
    ServantPassiveDetail, ServantSkillDetail, SkillEffectScaling, StageTraitVariant,
};
use anyhow::{Context, Result};
use chrono::Local;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

const TRAIT_NAMES_JSON: &str = include_str!("../data/trait_names.json");
const SVT_TRUE_NAMES_JSON: &str = include_str!("../data/svt_true_names.json");
const QUESTS_CN_JSON: &str = include_str!("../data/quests_cn.json");
const ATLAS_CN_SERVANTS_URL: &str = "https://api.atlasacademy.io/export/CN/nice_servant.json";
const ATLAS_CN_EQUIPS_URL: &str = "https://api.atlasacademy.io/export/CN/nice_equip.json";
const ATLAS_CN_ITEMS_URL: &str = "https://api.atlasacademy.io/export/CN/nice_item.json";
const ATLAS_CN_COMMAND_CODES_URL: &str =
    "https://api.atlasacademy.io/export/CN/nice_command_code.json";
const ATLAS_CN_ENUMS_URL: &str = "https://api.atlasacademy.io/export/CN/nice_enums.json";

fn cache_path(app_data_dir: &PathBuf) -> PathBuf {
    app_data_dir.join("master_cn_v10.json")
}

pub fn save_master_json(app_data_dir: &PathBuf, data: &MasterData) -> Result<()> {
    std::fs::create_dir_all(app_data_dir)?;
    let path = cache_path(app_data_dir);
    let tmp_path = app_data_dir.join(format!(
        "master_cn_v10.{}.tmp",
        std::process::id()
    ));
    let serialized = serde_json::to_string(data)?;
    std::fs::write(&tmp_path, serialized)?;
    std::fs::rename(&tmp_path, &path)?;
    Ok(())
}

/// Atomically stage versioned SQLite details, write summary JSON, and switch active revision ONLY if both succeed (R06).
/// On any failure (DB or JSON write/rename), cleans up staged rows and leaves the previous active revision + JSON 100% intact!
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
        return Err(e);
    }
    Ok(())
}

fn load_embedded_quests() -> Vec<MasterQuest> {
    serde_json::from_str(QUESTS_CN_JSON).unwrap_or_default()
}

pub fn load_cached_master(app_data_dir: &PathBuf) -> Result<Option<MasterData>> {
    let path = cache_path(app_data_dir);
    if !path.exists() {
        return Ok(None);
    }
    let content = std::fs::read_to_string(&path)?;
    let mut data: MasterData = serde_json::from_str(&content)?;
    // Always sync embedded quests so new app releases immediately get cleaned quests_cn.json
    data.quests = load_embedded_quests();
    Ok(Some(data))
}

fn load_trait_names() -> HashMap<String, String> {
    let mut map: HashMap<String, String> =
        serde_json::from_str(TRAIT_NAMES_JSON).unwrap_or_default();
    map.entry("hasCostume".to_string())
        .or_insert_with(|| "持有灵衣".to_string());
    map.entry("livingHuman".to_string())
        .or_insert_with(|| "活在当下的人类".to_string());
    map.entry("beastLike".to_string())
        .or_insert_with(|| "兽科".to_string());
    map.entry("mechanical".to_string())
        .or_insert_with(|| "机械".to_string());
    map
}

fn load_true_names() -> HashMap<String, String> {
    serde_json::from_str(SVT_TRUE_NAMES_JSON).unwrap_or_default()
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
                "downDefencecommandall" | "downCommandall" | "downTolerance" => {
                    Some("耐性下降".to_string())
                }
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
    let mut out = Vec::new();
    for func in functions {
        let Some((label, unit)) = describe_func_scaling_label(func, trait_names) else {
            continue;
        };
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

fn parse_servant_nps(
    raw: &Value,
    trait_id_map: &HashMap<u32, String>,
    trait_names: &HashMap<String, String>,
) -> (Vec<NpFormSummary>, Vec<ServantNpDetail>) {
    let Some(nps) = raw.get("noblePhantasms").and_then(|v| v.as_array()) else {
        return (vec![], vec![]);
    };

    let mut all_details: Vec<ServantNpDetail> = Vec::new();
    let mut num_counts: HashMap<u32, usize> = HashMap::new();
    for np in nps {
        *num_counts.entry(val_u32(np.get("num"))).or_insert(0) += 1;
    }

    for np in nps {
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

        all_details.push(ServantNpDetail {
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
        });
    }

    // Group by (card, target_type) to pick the best/latest upgraded NP per distinct form
    let mut best_by_form: HashMap<(String, String), (usize, ServantNpDetail)> = HashMap::new();
    for (idx, d) in all_details.iter().enumerate() {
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
    // Primary (num == 1, non-switchable) first, then switchable forms in original order
    chosen.sort_by_key(|(idx, d)| (if d.is_switchable { 1 } else { 0 }, *idx));

    let np_forms: Vec<NpFormSummary> = chosen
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
        .collect();

    // Sort detail list: primary latest first, then switchable latest, then older pre-upgrade versions
    all_details.sort_by(|a, b| {
        (if a.is_switchable { 1 } else { 0 })
            .cmp(&(if b.is_switchable { 1 } else { 0 }))
            .then(b.priority.cmp(&a.priority))
            .then(b.is_strengthened.cmp(&a.is_strengthened))
            .then(b.id.cmp(&a.id))
    });

    (np_forms, all_details)
}

fn map_target(raw_target: &str) -> &'static str {
    match raw_target {
        "self" => "self",
        "ptAll" | "ptFull" | "ptAllIndiv" => "pt_all",
        "ptOne" | "ptOneOther" | "ptOneHpLowestValue" | "ptOneHpLowestRate" => "pt_one",
        "ptOther" | "ptOtherFull" => "pt_other",
        "enemyAll" | "enemyFull" | "enemyAllIndiv" => "enemy_all",
        "enemy" | "enemyOne" | "enemyRandom" => "enemy_one",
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

fn extract_func_condition_text(func: &Value, trait_names: &HashMap<String, String>) -> String {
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

    labels.join("·")
}

fn parse_functions_into_buffs(
    functions: &[Value],
    source: &str,
    skill_num: Option<u32>,
    skill_name: &str,
    trait_names: &HashMap<String, String>,
    out: &mut Vec<BuffTag>,
    seen: &mut HashSet<String>,
) -> f64 {
    let mut bond_aura = 0.0_f64;

    for func in functions {
        let func_type = val_str(func.get("funcType"));
        let target_raw = val_str(func.get("funcTargetType"));
        let target = map_target(&target_raw);
        let sval = extract_sval_value(func);
        let cond_text = extract_func_condition_text(func, trait_names);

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
                    "downCommandall" | "downTolerance" => Some(("card_res_down", "降耐性")),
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
                            || det.contains("作为助战时无效");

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
                            if ev_lim && (det.contains("主线关卡") || det.contains("团体战")) {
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
    if main_detail.contains("无敌贯通") {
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
        1 | 2 | 6 | 7 | 16 | 17 | 46 | 48 | 49 | 4001
    ) || matches!(
        item_type,
        "qp" | "stone"
            | "chargeStone"
            | "stoneFragments"
            | "anonymous"
            | "purePri"
            | "revivalItem"
            | "stormpod"
            | "gachaTicket"
            | "mana"
            | "rpAdd"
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

pub async fn fetch_and_build_cn_master(
    _app_data_dir: &PathBuf,
) -> Result<(MasterData, Vec<ServantDetail>)> {
    let client = reqwest::Client::builder()
        .user_agent("FGOBondTool/0.7")
        .timeout(std::time::Duration::from_secs(90))
        .build()?;

    let svt_fut = async {
        client
            .get(ATLAS_CN_SERVANTS_URL)
            .send()
            .await
            .context("拉取国服从者数据失败")?
            .json::<Vec<Value>>()
            .await
            .context("解析国服从者 JSON 失败")
    };
    let equip_fut = async {
        client
            .get(ATLAS_CN_EQUIPS_URL)
            .send()
            .await
            .context("拉取国服礼装数据失败")?
            .json::<Vec<Value>>()
            .await
            .context("解析国服礼装 JSON 失败")
    };
    let item_fut = async {
        client
            .get(ATLAS_CN_ITEMS_URL)
            .send()
            .await
            .context("拉取国服道具数据失败")?
            .json::<Vec<Value>>()
            .await
            .context("解析国服道具 JSON 失败")
    };
    let cc_fut = async {
        client
            .get(ATLAS_CN_COMMAND_CODES_URL)
            .send()
            .await
            .context("拉取国服指令纹章数据失败")?
            .json::<Vec<Value>>()
            .await
            .context("解析国服指令纹章 JSON 失败")
    };
    let enums_fut = async {
        match client.get(ATLAS_CN_ENUMS_URL).send().await {
            Ok(resp) => resp.json::<Value>().await.ok(),
            Err(_) => None,
        }
    };

    let (svt_res, equip_res, item_res, cc_res, enums_opt) =
        tokio::join!(svt_fut, equip_fut, item_fut, cc_fut, enums_fut);
    let (svt_resp, equip_resp, item_resp, cc_resp) =
        (svt_res?, equip_res?, item_res?, cc_res?);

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
    // Supplement trait_id_map from servant traits so newly added traits are always resolved
    for raw in &svt_resp {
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

    let mut equip_by_id: HashMap<u32, &Value> = HashMap::new();
    let mut parsed_equip_by_id: HashMap<u32, MasterEquip> = HashMap::new();
    let mut equips: Vec<MasterEquip> = Vec::new();
    for eq in &equip_resp {
        let eid = val_u32(eq.get("id"));
        if eid > 0 {
            equip_by_id.insert(eid, eq);
        }
        if let Some(me) = parse_equip(eq) {
            parsed_equip_by_id.insert(me.id, me.clone());
            equips.push(me);
        }
    }

    // Parse Master Items
    let mut items: Vec<MasterItem> = Vec::new();
    for it in &item_resp {
        let id = val_u32(it.get("id"));
        let item_type = val_str(it.get("type"));
        let bg = val_str(it.get("background"));
        if let Some(cat) = classify_item_category(id, &item_type, &bg) {
            items.push(MasterItem {
                id,
                name: val_str(it.get("name")),
                item_type,
                category: cat.to_string(),
                icon: val_str(it.get("icon")),
                background: bg,
            });
        }
    }
    items.sort_by_key(|x| x.id);

    // Parse Master Command Codes
    let mut command_codes: Vec<MasterCommandCode> = Vec::new();
    for cc in &cc_resp {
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
        command_codes.push(MasterCommandCode {
            id,
            collection_no: val_u32(cc.get("collectionNo")),
            name: val_str(cc.get("name")),
            rarity: val_u32(cc.get("rarity")),
            face,
        });
    }
    command_codes.sort_by_key(|c| c.collection_no);

    // Reverse map valentineEquip -> servantId, and aggregate event servant bond bonuses from extraPassive
    let mut valentine_owner: HashMap<u32, u32> = HashMap::new();
    // event_id -> (event_name, HashMap<svt_id, (bonus, is_party_aura)>)
    let mut event_bonus_map: HashMap<u32, (String, HashMap<u32, (f64, bool)>)> = HashMap::new();

    // Map battle-transformed collectionNo==0 entries onto their real playable host servant ID
    // (600710 Hyde -> 600700 Jekyll, 2501500 Super Aoko -> 2501400 Aoko)
    let mut transform_raw_map: HashMap<u32, &Value> = HashMap::new();
    for raw in &svt_resp {
        let rid = val_u32(raw.get("id"));
        if rid == 600710 {
            transform_raw_map.insert(600700, raw);
        } else if rid == 2501500 {
            transform_raw_map.insert(2501400, raw);
        }
    }

    let mut servants: Vec<MasterServant> = Vec::new();
    let mut servant_details: Vec<ServantDetail> = Vec::new();
    for raw in &svt_resp {
        let stype = val_str(raw.get("type"));
        if stype != "normal" && stype != "heroine" {
            continue;
        }
        let id = val_u32(raw.get("id"));
        let collection_no = val_u32(raw.get("collectionNo"));
        // Skip collectionNo == 0 battle-transformed/NPC shells (Hyde 600710, Super Aoko 2501500, Flora 1002100)
        if collection_no == 0 {
            continue;
        }
        let cn_name = val_str(raw.get("name"));
        let name = true_names
            .get(&id.to_string())
            .cloned()
            .unwrap_or_else(|| cn_name.clone());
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
            .map(|a| a.iter().map(|c| normalize_card(Some(c)).to_string()).collect())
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

        let mut chara_graphs: Vec<CharaGraphEntry> = Vec::new();
        if let Some(cg) = raw.get("extraAssets").and_then(|ea| ea.get("charaGraph")) {
            if let Some(asc) = cg.get("ascension").and_then(|v| v.as_object()) {
                for (st, lbl) in [("1", "初始"), ("2", "一破"), ("3", "三破"), ("4", "满破")] {
                    if let Some(url) = asc.get(st).and_then(|x| x.as_str()) {
                        if !url.is_empty() {
                            chara_graphs.push(CharaGraphEntry {
                                stage: st.to_string(),
                                label: lbl.to_string(),
                                url: url.to_string(),
                            });
                        }
                    }
                }
            }
            if let Some(costumes) = cg.get("costume").and_then(|v| v.as_object()) {
                let cmeta = raw
                    .get("profile")
                    .and_then(|p| p.get("costume"))
                    .and_then(|c| c.as_object());
                for (cid, url_val) in costumes {
                    if let Some(url) = url_val.as_str() {
                        if !url.is_empty() {
                            let lbl = cmeta
                                .and_then(|m| m.get(cid))
                                .and_then(|c| c.get("shortName").or_else(|| c.get("name")))
                                .and_then(|n| n.as_str())
                                .map(|s| format!("灵衣·{}", s))
                                .unwrap_or_else(|| "灵衣".to_string());
                            chara_graphs.push(CharaGraphEntry {
                                stage: format!("costume:{}", cid),
                                label: lbl,
                                url: url.to_string(),
                            });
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

        // Extract event-specific servant bond bonuses from extraPassive
        // Keep Mash's +5% party auras (which also say 作为助战时无效); only skip 15-bond 梦火的引导.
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
                        if val_str(f.get("funcType")) == "servantFriendshipUp" {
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
                                let party = t == "ptAll" || t == "ptFull" || t == "ptAllIndiv";
                                if ratio > best_bonus {
                                    best_bonus = ratio;
                                    is_party_aura = party;
                                }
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

        let costume_meta = raw
            .get("profile")
            .and_then(|p| p.get("costume"))
            .and_then(|c| c.as_object());
        let has_costume = base_trait_set.contains("hasCostume")
            || costume_meta.map(|m| !m.is_empty()).unwrap_or(false);
        if has_costume {
            base_trait_set.insert("hasCostume".to_string());
        }

        let mut trait_set: HashSet<String> = base_trait_set.clone();
        let mut stage_traits: Vec<StageTraitVariant> = Vec::new();

        if let Some(asc_add) = raw.get("ascensionAdd").and_then(|v| v.get("individuality")) {
            let mut has_diff = false;
            let mut asc_sets: Vec<(&str, Vec<String>)> = Vec::new();
            let asc_obj = asc_add.get("ascension").and_then(|v| v.as_object());
            for (k, lbl) in [("0", "初始"), ("1", "一破"), ("2", "二破"), ("3", "三破")] {
                let ov: Vec<String> = asc_obj
                    .and_then(|o| o.get(k))
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        let mut s: HashSet<String> = HashSet::new();
                        s.insert(format!("svt:{}", id));
                        if has_costume {
                            s.insert("hasCostume".to_string());
                        }
                        for t in arr {
                            let tn = val_str(t.get("name"));
                            if !tn.is_empty() && tn != "unknown" {
                                s.insert(tn);
                            }
                        }
                        let mut v: Vec<String> = s.into_iter().collect();
                        v.sort();
                        v
                    })
                    .unwrap_or_default();

                if ov.len() > 2 {
                    for tn in &ov {
                        trait_set.insert(tn.clone());
                    }
                    let mut base_vec: Vec<String> = base_trait_set.iter().cloned().collect();
                    base_vec.sort();
                    if ov != base_vec {
                        has_diff = true;
                    }
                    asc_sets.push((lbl, ov));
                } else {
                    let mut base_vec: Vec<String> = base_trait_set.iter().cloned().collect();
                    base_vec.sort();
                    asc_sets.push((lbl, base_vec));
                }
            }

            let mut costume_variants: Vec<(String, Vec<String>)> = Vec::new();
            if let Some(c_obj) = asc_add.get("costume").and_then(|v| v.as_object()) {
                for (cid, arr_val) in c_obj {
                    if let Some(items_arr) = arr_val.as_array() {
                        if items_arr.is_empty() {
                            continue;
                        }
                        let mut s: HashSet<String> = HashSet::new();
                        s.insert(format!("svt:{}", id));
                        s.insert("hasCostume".to_string());
                        for t in items_arr {
                            let tn = val_str(t.get("name"));
                            if !tn.is_empty() && tn != "unknown" {
                                s.insert(tn.clone());
                                trait_set.insert(tn);
                            }
                        }
                        let mut v: Vec<String> = s.into_iter().collect();
                        v.sort();
                        let mut base_vec: Vec<String> = base_trait_set.iter().cloned().collect();
                        base_vec.sort();
                        if v != base_vec {
                            has_diff = true;
                        }
                        let cname = costume_meta
                            .and_then(|m| m.get(cid))
                            .and_then(|c| c.get("shortName").or_else(|| c.get("name")))
                            .and_then(|n| n.as_str())
                            .map(|s| format!("灵衣·{}", s))
                            .unwrap_or_else(|| "灵衣".to_string());
                        costume_variants.push((cname, v));
                    }
                }
            }

            if has_diff {
                // Merge identical ascension stages (e.g. "初始/一破/二破" vs "三破")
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
        }

        let mut traits: Vec<String> = trait_set.into_iter().collect();
        traits.sort();

        let mut buff_tags: Vec<BuffTag> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        let mut bond_aura_bonus = 0.0_f64;

        let mut latest_skills: HashMap<u32, &Value> = HashMap::new();
        let mut skill_details: Vec<ServantSkillDetail> = Vec::new();
        let mut skill_num_max_prio: HashMap<u32, u32> = HashMap::new();
        let mut skill_num_counts: HashMap<u32, usize> = HashMap::new();

        if let Some(skills) = raw.get("skills").and_then(|v| v.as_array()) {
            for sk in skills {
                let num = val_u32(sk.get("num"));
                let prio = val_u32(sk.get("priority"));
                *skill_num_counts.entry(num).or_insert(0) += 1;
                let max_p = skill_num_max_prio.entry(num).or_insert(0);
                if prio > *max_p {
                    *max_p = prio;
                }
                match latest_skills.get(&num) {
                    Some(prev) if val_u32(prev.get("priority")) > prio => {}
                    _ => {
                        latest_skills.insert(num, sk);
                    }
                }
            }
            for sk in skills {
                let num = val_u32(sk.get("num"));
                if num == 0 {
                    continue;
                }
                let prio = val_u32(sk.get("priority"));
                let strength_status = val_u32(sk.get("strengthStatus"));
                let detail_str = val_str(sk.get("detail"));
                let has_multi = skill_num_counts.get(&num).copied().unwrap_or(0) > 1;
                let is_latest = prio >= skill_num_max_prio.get(&num).copied().unwrap_or(0);
                let is_strengthened =
                    (has_multi && is_latest) || strength_status >= 2 || detail_str.contains('▲');
                let cool_down: Vec<u32> = sk
                    .get("coolDown")
                    .and_then(|v| v.as_array())
                    .map(|a| a.iter().map(|x| val_u32(Some(x))).collect())
                    .unwrap_or_default();
                let scalings = sk
                    .get("functions")
                    .and_then(|v| v.as_array())
                    .map(|fns| extract_skill_scalings(fns, &trait_names))
                    .unwrap_or_default();
                skill_details.push(ServantSkillDetail {
                    id: val_u32(sk.get("id")),
                    num,
                    priority: prio,
                    is_strengthened,
                    name: val_str(sk.get("name")),
                    icon: val_str(sk.get("icon")),
                    detail: detail_str,
                    cool_down,
                    scalings,
                });
            }
            skill_details.sort_by(|a, b| a.num.cmp(&b.num).then(b.priority.cmp(&a.priority)));
        }

        let mut skill_special_targets: Vec<NpSpecialTarget> = Vec::new();
        let mut seen_skill_sp: HashSet<(String, String)> = HashSet::new();
        let mut self_np_charge: u32 = 0;
        let mut conditional_self_np_charge: u32 = 0;
        let mut conditional_slot_hints: Vec<String> = Vec::new();

        let extract_skill_self_np = |sk: &Value| -> u32 {
            let mut max_np: u32 = 0;
            if let Some(fns) = sk.get("functions").and_then(|v| v.as_array()) {
                for f in fns {
                    if val_str(f.get("funcType")) == "gainNp" {
                        let tgt = val_str(f.get("funcTargetType"));
                        if matches!(
                            tgt.as_str(),
                            "self" | "ptAll" | "ptFull" | "ptAllIndiv" | "ptOne"
                        ) {
                            let sv = extract_sval_value(f);
                            if sv > 0 {
                                let np = ((sv as f64) / 100.0).round() as u32;
                                if np > max_np {
                                    max_np = np;
                                }
                            }
                        }
                    }
                }
            }
            max_np
        };

        let all_raw_skills: Vec<&Value> = raw
            .get("skills")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().collect())
            .unwrap_or_default();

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
                        &trait_names,
                        &mut buff_tags,
                        &mut seen,
                    );
                    for f in fns {
                        extract_func_special_targets(
                            f,
                            Some("skill_buff"),
                            &trait_id_map,
                            &trait_names,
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
            for sk in &all_raw_skills {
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
            conditional_self_np_charge =
                conditional_self_np_charge.saturating_add(slot_branch_max_np);
            if slot_branch_max_np > slot_latest_np {
                conditional_slot_hints.push(format!(
                    "技能{}({})分支 {}%",
                    num, slot_branch_name, slot_branch_max_np
                ));
            }
        }

        let (mut np_forms, mut np_details) = parse_servant_nps(raw, &trait_id_map, &trait_names);

        // Build multi-form / costume / transform profiles for ServantDetail
        let mut forms: Vec<ServantFormProfile> = Vec::new();
        let existing_sk_ids: HashSet<u32> = skill_details.iter().map(|s| s.id).collect();
        let existing_np_ids: HashSet<u32> = np_details.iter().map(|n| n.id).collect();
        let filter_ids = |ids: &[u32], set: &HashSet<u32>| -> Vec<u32> {
            ids.iter().copied().filter(|x| set.contains(x)).collect()
        };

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
            let ortinax_sk = filter_ids(&[744450, 460250, 2162350, 459550, 457000], &existing_sk_ids);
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
        } else if let Some(alt_raw) = transform_raw_map.get(&id) {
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
                        .map(|fns| extract_skill_scalings(fns, &trait_names))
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
                        });
                    }
                    alt_sk_ids.push(sid);
                }
            }
            let alt_total_np: u32 = alt_slot_max_np.values().copied().sum();
            if alt_total_np > conditional_self_np_charge {
                conditional_self_np_charge = alt_total_np;
                conditional_slot_hints.push(format!("变身形态可达 {}%", alt_total_np));
            }
            let (alt_forms, alt_nps) = parse_servant_nps(alt_raw, &trait_id_map, &trait_names);
            for mut af in alt_forms {
                af.is_switchable = true;
                if !np_forms.iter().any(|x| x.id == af.id) {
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
            // Multi-NP switchable servants (Melusine, Space Ishtar, EMIYA, UDK-Barghest, etc.)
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
                    label: format!("{}·{}{}", card_cn, tgt_cn, if idx == 0 { "（默认）" } else { "（切换）" }),
                    subtitle: f.name.clone(),
                    class_name: class_name.clone(),
                    skill_ids: vec![],
                    np_ids: vec![f.id],
                });
            }
        }

        if let Some(nps) = raw.get("noblePhantasms").and_then(|v| v.as_array()) {
            // Parse buff tags from all selected active NP forms
            let active_np_ids: HashSet<u32> = np_forms.iter().map(|f| f.id).collect();
            for np in nps {
                let np_id = val_u32(np.get("id"));
                if !active_np_ids.is_empty() && !active_np_ids.contains(&np_id) {
                    continue;
                }
                let np_name = val_str(np.get("name"));
                if let Some(fns) = np.get("functions").and_then(|v| v.as_array()) {
                    bond_aura_bonus += parse_functions_into_buffs(
                        fns,
                        "np",
                        None,
                        &np_name,
                        &trait_names,
                        &mut buff_tags,
                        &mut seen,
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
                    bond_aura_bonus += parse_functions_into_buffs(
                        fns,
                        "passive",
                        None,
                        &pname,
                        &trait_names,
                        &mut buff_tags,
                        &mut seen,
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
        if bond_equip_id_raw > 0 {
            if let Some(beq_parsed) = parsed_equip_by_id.get(&bond_equip_id_raw) {
                bond_equip_name = beq_parsed.name.clone();
                bond_equip_detail = beq_parsed.detail.clone();
                bond_equip_face = beq_parsed.face.clone();
            }
            if let Some(beq) = equip_by_id.get(&bond_equip_id_raw) {
                let bname = val_str(beq.get("name"));
                if let Some(skills) = beq.get("skills").and_then(|v| v.as_array()) {
                    for sk in skills {
                        if let Some(fns) = sk.get("functions").and_then(|v| v.as_array()) {
                            parse_functions_into_buffs(
                                fns,
                                "bond_ce",
                                None,
                                &bname,
                                &trait_names,
                                &mut buff_tags,
                                &mut seen,
                            );
                        }
                    }
                }
            }
        }

        servant_details.push(ServantDetail {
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
        });

        let (cond_charge_final, cond_hint_final) = if conditional_self_np_charge > self_np_charge {
            (
                conditional_self_np_charge,
                conditional_slot_hints.join(" / "),
            )
        } else {
            (0, String::new())
        };

        servants.push(MasterServant {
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
            skill_special_targets,
            self_np_charge,
            conditional_self_np_charge: cond_charge_final,
            conditional_self_np_hint: cond_hint_final,
            bond_growth,
            traits,
            stage_traits,
            has_costume,
            buff_tags,
            bond_aura_bonus,
            bond_equip_id: if bond_equip_id_raw > 0 {
                Some(bond_equip_id_raw)
            } else {
                None
            },
            bond_equip_name,
            bond_equip_detail,
            bond_equip_face,
        });
    }

    // Apply valentine_svt_id back onto equips AND ensure CE-only bond events (e.g. 80273) appear in event_bonus_map
    for eq in &mut equips {
        if let Some(&svt_id) = valentine_owner.get(&eq.id) {
            eq.valentine_svt_id = Some(svt_id);
        }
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

    let revision = format!("v10-{}", Local::now().timestamp_millis());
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
    };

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
        let db = Database::open(&tmp_dir.join("m.db")).unwrap();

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
        };

        // 1. Initial good commit rev-1 (atk_max = 11221)
        commit_master_update(&db, &tmp_dir, &mk_master("rev-1"), &[mk_detail(11221)]).unwrap();
        assert_eq!(db.get_servant_details_revision().unwrap().as_deref(), Some("rev-1"));
        assert_eq!(
            db.get_servant_detail(100100, Some("rev-1")).unwrap().unwrap().atk_max,
            11221
        );

        // 2. Inject JSON write failure by creating a directory at tmp JSON path
        let blocking_tmp = tmp_dir.join(format!("master_cn_v10.{}.tmp", std::process::id()));
        std::fs::create_dir_all(&blocking_tmp).unwrap();
        let err = commit_master_update(&db, &tmp_dir, &mk_master("rev-2"), &[mk_detail(123456)]);
        assert!(err.is_err());

        // 3. Old summary JSON, old active revision, and old details MUST all remain untouched!
        let disk = load_cached_master(&tmp_dir).unwrap().unwrap();
        assert_eq!(disk.revision, "rev-1");
        assert_eq!(db.get_servant_details_revision().unwrap().as_deref(), Some("rev-1"));
        assert_eq!(
            db.get_servant_detail(100100, Some("rev-1")).unwrap().unwrap().atk_max,
            11221
        );
        assert!(db.get_servant_detail(100100, Some("rev-2")).unwrap().is_none());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
