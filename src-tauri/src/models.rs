use serde::{Deserialize, Serialize};
use std::collections::HashMap;

fn default_true() -> bool {
    true
}

fn default_cn_status() -> String {
    "cn".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MasterUserInfo {
    pub name: String,
    pub lv: u32,
    pub cost_max: u32,
    pub friend_code: String,
    #[serde(default)]
    pub user_id: String,
    #[serde(default)]
    pub qp: u64,
    #[serde(default)]
    pub stone: u32,
    #[serde(default)]
    pub free_stone: u32,
    #[serde(default)]
    pub charge_stone: u32,
    #[serde(default)]
    pub mana: u32,
    #[serde(default)]
    pub rare_pri: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnedServant {
    pub user_svt_id: String,
    pub svt_id: u32,
    pub lv: u32,
    pub limit_count: u32,
    pub exceed_count: u32,
    pub skill_lv1: u32,
    pub skill_lv2: u32,
    pub skill_lv3: u32,
    #[serde(default)]
    pub append_skill_lvs: Vec<u32>,
    pub np_lv: u32,
    pub in_storage: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BondRecord {
    pub svt_id: u32,
    pub friendship: u64,
    pub friendship_rank: u32,
    pub friendship_exceed_count: u32,
    pub max_lv: u32,
    pub costume_ids: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InGameDeckSlot {
    pub position: usize,
    pub svt_id: Option<u32>,
    pub ce_svt_id: Option<u32>,
    #[serde(default)]
    pub ce_is_mlb: Option<bool>,
    pub is_support: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InGameDeck {
    pub deck_no: u32,
    pub name: String,
    pub slots: Vec<InGameDeckSlot>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CeHolding {
    pub ce_id: u32,
    pub warehouse_total: u32,
    pub warehouse_mlb: u32,
    pub warehouse_loose: u32,
    pub warehouse_locked: u32,
    pub storage_total: u32,
    pub storage_mlb: u32,
    pub storage_loose: u32,
    pub storage_locked: u32,
    pub present_box: u32,
    #[serde(default)]
    pub best_lv: u32,
    #[serde(default)]
    pub best_limit_count: u32,
    #[serde(default)]
    pub best_atk: u32,
    #[serde(default)]
    pub best_hp: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdCountLocations {
    pub id: u32,
    pub warehouse: u32,
    pub storage: u32,
    pub present_box: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BagItemInstance {
    pub svt_id: u32,
    pub kind: String, // "ce" | "exp" | "fou"
    pub in_storage: bool,
    pub lv: u32,
    pub limit_count: u32,
    pub atk: u32,
    pub hp: u32,
    pub is_lock: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresentBoxEntry {
    pub gift_type: u32,
    pub object_id: u32,
    pub num: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandCodeEngraving {
    pub svt_id: u32,
    /// 0-based card index in servant's 5-card deck (0..4)
    pub card_index: u8,
}

// v2 could mark partial command-code maps as complete after a background update.
// v3 rebuilds them once from the account's own merged packet.
pub const CURRENT_ACCOUNT_SCHEMA_VERSION: u32 = 3;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedAccount {
    #[serde(default)]
    pub account_key: String,
    #[serde(default)]
    pub schema_version: u32,
    pub user_info: MasterUserInfo,
    pub owned_servants: Vec<OwnedServant>,
    pub bond_records: HashMap<u32, BondRecord>,
    pub in_game_decks: Vec<InGameDeck>,
    pub owned_ce_ids: Vec<u32>,
    #[serde(default)]
    pub grand_svt_ids: Vec<u32>,
    /// Map of `grandGraphId -> svtId` from `userSvtGrand` (9 classes Grand Servant selection).
    #[serde(default)]
    pub grand_by_graph: HashMap<u32, u32>,
    /// Map of `classBoardBaseId -> sorted unlocked squareIds` from `userClassBoardSquare` (1..9 & 10001..10009).
    #[serde(default)]
    pub class_board_squares: HashMap<u32, Vec<u32>>,
    #[serde(default)]
    pub cleared_quest_ids: Vec<u32>,
    #[serde(default)]
    pub ce_holdings: Vec<CeHolding>,
    #[serde(default)]
    pub exp_cards: Vec<IdCountLocations>,
    #[serde(default)]
    pub fou_cards: Vec<IdCountLocations>,
    #[serde(default)]
    pub present_box_servants: HashMap<u32, u32>,
    #[serde(default)]
    pub items: Vec<IdCountLocations>,
    #[serde(default)]
    pub servant_coins: HashMap<u32, u32>,
    #[serde(default)]
    pub command_codes: HashMap<u32, u32>,
    #[serde(default)]
    pub command_code_engravings: HashMap<u32, Vec<CommandCodeEngraving>>,
    /// Internal `userCommandCode.id -> commandCodeId` table persisted for incremental `userSvtCommandCode` merges.
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub user_cc_id_map: HashMap<String, u32>,
    /// Internal `svtId -> [slot0..slot4 userCommandCodeId]` table persisted for exact incremental
    /// engraving delete & partial-update parity with raw packet re-parse (R06).
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub svt_cc_slots: HashMap<u32, Vec<String>>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub bag_instances: HashMap<String, BagItemInstance>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub present_box_entries: HashMap<String, PresentBoxEntry>,
    #[serde(default)]
    pub has_full_inventory: bool,
    pub imported_at: String,
    pub source_type: String,
    pub source_label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuffTag {
    pub category: String,
    pub label: String,
    pub source: String, // "skill" | "np" | "passive" | "bond_ce"
    pub target: String, // "self" | "pt_all" | "pt_one" | "pt_other" | "enemy_all" | "enemy_one"
    pub skill_num: Option<u32>,
    pub skill_name: String,
    pub value_text: String,
    #[serde(default)]
    pub condition_text: String, // e.g. "男性" / "善" / "恶" when restricted by functvals
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StageTraitVariant {
    pub label: String, // e.g. "初始/一破", "三破", "灵衣·xxx"
    pub traits: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NpSpecialTarget {
    pub key: String,
    pub label: String,
    pub kind: String, // "np_damage" | "np_pre_buff" | "skill_buff"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NpFormSummary {
    pub id: u32,
    pub name: String,
    pub card: String,        // "buster" | "arts" | "quick"
    pub target_type: String, // "single" | "aoe" | "support"
    #[serde(default)]
    pub is_switchable: bool,
    #[serde(default)]
    pub is_strengthened: bool,
    #[serde(default)]
    pub special_targets: Vec<NpSpecialTarget>,
    #[serde(default)]
    pub np_damage_values: Vec<u32>,
    #[serde(default)]
    pub special_oc_values: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillEffectScaling {
    pub label: String,
    pub values: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServantSkillDetail {
    pub id: u32,
    pub num: u32,
    pub priority: u32,
    pub is_strengthened: bool,
    pub name: String,
    pub icon: String,
    pub detail: String,
    pub cool_down: Vec<u32>,
    pub scalings: Vec<SkillEffectScaling>,
    #[serde(default = "default_cn_status")]
    pub availability: String, // "cn" | "cn_upcoming" | "jp_only"
    #[serde(default)]
    pub cond_quest_id: u32,
    #[serde(default)]
    pub open_at: Option<i64>,
    #[serde(default)]
    pub form_label: String, // e.g. "1~2再临" / "3再临" / "帕拉丁" / "奥尔特瑙斯" / "常规" (empty for normal rank-up)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServantNpDetail {
    pub id: u32,
    pub num: u32,
    pub priority: u32,
    pub is_strengthened: bool,
    pub is_switchable: bool,
    pub name: String,
    pub ruby: String,
    pub rank: String,
    pub np_type: String,
    pub card: String,
    pub target_type: String,
    pub hits: u32,
    pub detail: String,
    pub special_targets: Vec<NpSpecialTarget>,
    pub np_damage_values: Vec<u32>,
    pub special_oc_values: Vec<u32>,
    pub oc_scalings: Vec<SkillEffectScaling>,
    #[serde(default = "default_cn_status")]
    pub availability: String, // "cn" | "cn_upcoming" | "jp_only"
    #[serde(default)]
    pub cond_quest_id: u32,
    #[serde(default)]
    pub open_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServantPassiveDetail {
    pub id: u32,
    pub name: String,
    pub icon: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharaGraphEntry {
    pub stage: String,
    pub label: String,
    pub url: String,
    #[serde(default = "default_cn_status")]
    pub availability: String, // "cn" | "cn_upcoming" | "jp_only"
    #[serde(default)]
    pub open_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServantFormProfile {
    pub key: String,
    pub label: String,
    pub subtitle: String,
    #[serde(default)]
    pub class_name: String,
    #[serde(default)]
    pub skill_ids: Vec<u32>,
    #[serde(default)]
    pub np_ids: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialCostItem {
    pub id: u32,
    pub amount: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialStageCost {
    pub qp: u64,
    pub items: Vec<MaterialCostItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServantDetail {
    pub id: u32,
    pub atk_base: u32,
    pub atk_max: u32,
    pub hp_base: u32,
    pub hp_max: u32,
    pub atk_lv90: u32,
    pub hp_lv90: u32,
    pub atk_lv100: u32,
    pub hp_lv100: u32,
    pub atk_lv120: u32,
    pub hp_lv120: u32,
    pub atk_growth: Vec<u32>,
    pub hp_growth: Vec<u32>,
    pub star_absorb: u32,
    pub star_gen: u32,
    pub instant_death_chance: u32,
    pub attribute: String,
    pub gender: String,
    pub cards: Vec<String>,
    pub hits: HashMap<String, u32>,
    pub np_rate: HashMap<String, f64>,
    pub illustrator: String,
    pub cv: String,
    pub chara_graphs: Vec<CharaGraphEntry>,
    #[serde(default)]
    pub forms: Vec<ServantFormProfile>,
    pub skills: Vec<ServantSkillDetail>,
    pub noble_phantasms: Vec<ServantNpDetail>,
    pub class_passives: Vec<ServantPassiveDetail>,
    pub append_passives: Vec<ServantPassiveDetail>,
    #[serde(default)]
    pub skill_materials: Vec<MaterialStageCost>,
    #[serde(default)]
    pub append_skill_materials: Vec<MaterialStageCost>,
    #[serde(default)]
    pub ascension_materials: Vec<MaterialStageCost>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MasterServant {
    pub id: u32,
    pub collection_no: u32,
    pub name: String,    // Uncensored true name
    pub cn_name: String, // Official Bilibili CN name
    pub class_name: String,
    pub rarity: u32,
    pub cost: u32,
    pub face: String,
    #[serde(default)]
    pub atk_max: u32,
    #[serde(default)]
    pub hp_max: u32,
    #[serde(default)]
    pub attribute: String,
    #[serde(default)]
    pub gender: String,
    #[serde(default)]
    pub cards: Vec<String>,
    #[serde(default)]
    pub np_forms: Vec<NpFormSummary>,
    #[serde(default)]
    pub skill_special_targets: Vec<NpSpecialTarget>,
    #[serde(default)]
    pub self_np_charge: u32,
    #[serde(default)]
    pub conditional_self_np_charge: u32,
    #[serde(default)]
    pub conditional_self_np_hint: String,
    pub bond_growth: Vec<u64>,
    pub traits: Vec<String>,
    #[serde(default)]
    pub stage_traits: Vec<StageTraitVariant>,
    pub has_costume: bool,
    pub buff_tags: Vec<BuffTag>,
    pub bond_aura_bonus: f64,
    pub bond_equip_id: Option<u32>,
    pub bond_equip_name: String,
    pub bond_equip_detail: String,
    pub bond_equip_face: String,
    #[serde(default = "default_cn_status")]
    pub server_status: String, // "cn" | "jp_only"
    #[serde(default)]
    pub has_upcoming_cn_content: bool,
    #[serde(default)]
    pub has_jp_upgrade: bool,
    #[serde(default)]
    pub upcoming_costume_open_at: Option<i64>,
    #[serde(default)]
    pub jp_traits: Vec<String>,
    #[serde(default)]
    pub jp_stage_traits: Vec<StageTraitVariant>,
    #[serde(default)]
    pub jp_buff_tags: Vec<BuffTag>,
    #[serde(default)]
    pub jp_np_forms: Vec<NpFormSummary>,
    #[serde(default)]
    pub jp_self_np_charge: u32,
    #[serde(default)]
    pub jp_conditional_self_np_charge: u32,
    #[serde(default)]
    pub jp_conditional_charge_hint: String,
    #[serde(default)]
    pub jp_skill_special_targets: Vec<NpSpecialTarget>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EquipBondRule {
    pub base_value: f64,
    pub mlb_value: f64,
    pub support_base_value: f64,
    pub support_mlb_value: f64,
    pub base_flat_bonus: u64,
    pub mlb_flat_bonus: u64,
    pub target: String, // "self" | "pt_all"
    #[serde(default)]
    pub event_id: Option<u32>,
    #[serde(default)]
    pub is_event_limited: bool,
    #[serde(default)]
    pub support_invalid: bool,
    #[serde(default)]
    pub equipper_traits: Vec<String>,
    #[serde(default)]
    pub trigger_trait_groups: Vec<Vec<String>>,
    /// Quest scope restriction: "any" (default) | "event_main_or_raid"
    #[serde(default)]
    pub quest_scope: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MasterEquip {
    pub id: u32,
    pub collection_no: u32,
    pub name: String,
    pub rarity: u32,
    pub cost: u32,
    pub face: String,
    #[serde(default)]
    pub chara_graph: String,
    #[serde(default)]
    pub atk_base: u32,
    #[serde(default)]
    pub atk_max: u32,
    #[serde(default)]
    pub hp_base: u32,
    #[serde(default)]
    pub hp_max: u32,
    #[serde(default)]
    pub base_detail: String,
    pub detail: String,
    #[serde(default)]
    pub flag: String,
    #[serde(default)]
    pub event_detail: String,
    #[serde(default)]
    pub valentine_svt_id: Option<u32>,
    pub is_event_limited: bool,
    pub is_servant_bond_ce: bool, // 10-bond exclusive CE
    pub is_bond_ce: bool,         // Grants bond bonus
    pub bonus_type: String,       // "universal" | "trait" | "support_only" | "none"
    #[serde(default)]
    pub base_bonus_value: f64,    // Un-MLB bond %
    pub bonus_value: f64,         // Permanent/Event MLB bond %
    #[serde(default)]
    pub base_support_bonus: f64,  // Un-MLB support bond %
    pub support_bonus: f64,       // Permanent MLB support bond %
    #[serde(default)]
    pub base_flat_bonus: u64,     // Un-MLB flat bond
    pub flat_bonus: u64,          // e.g. +50 Heroic Spirit Portrait
    #[serde(default)]
    pub bond_target: String,      // "self" | "pt_all" | "none"
    #[serde(default)]
    pub bond_event_id: Option<u32>,
    #[serde(default)]
    pub bond_support_invalid: bool,
    #[serde(default)]
    pub bond_rules: Vec<EquipBondRule>,
    pub trigger_trait_groups: Vec<Vec<String>>,
    pub effect_tags: Vec<String>,
    pub initial_np: u32,
    #[serde(default = "default_cn_status")]
    pub server_status: String, // "cn" | "jp_only"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MasterQuest {
    pub id: u32,
    pub name: String,
    pub war_id: u32,
    pub war_name: String,
    pub spot_name: String,
    pub category: String, // "bleached" | "grand" | "daily" | "free" | "event"
    pub ap: u32,
    pub bond: u64,
    pub recommend_lv: String,
    #[serde(default)]
    pub classes: Vec<String>,
    #[serde(default = "default_true")]
    pub is_repeatable: bool,
    #[serde(default)]
    pub is_ended: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MasterItem {
    pub id: u32,
    pub name: String,
    pub item_type: String,
    pub category: String, // "currency" | "apple" | "rare" | "mat_gold" | "mat_silver" | "mat_bronze" | "gem" | "piece" | "class_score" | "other"
    pub icon: String,
    pub background: String,
    /// Optional expiration unix timestamp (seconds) for timed batches such as Starlight Teapots (friendshipUpItem).
    #[serde(default)]
    pub ended_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MasterCommandCode {
    pub id: u32,
    pub collection_no: u32,
    pub name: String,
    pub rarity: u32,
    pub face: String,
    #[serde(default)]
    pub chara_graph: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub comment: String,
    #[serde(default)]
    pub illustrator: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventServantBonus {
    pub svt_id: u32,
    pub bonus: f64,
    pub is_party_aura: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventBondPreset {
    pub event_id: u32,
    pub name: String,
    pub bonuses: Vec<EventServantBonus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MasterData {
    #[serde(default)]
    pub revision: String,
    pub updated_at: String,
    pub region: String,
    pub servants: Vec<MasterServant>,
    pub equips: Vec<MasterEquip>,
    #[serde(default)]
    pub quests: Vec<MasterQuest>,
    #[serde(default)]
    pub items: Vec<MasterItem>,
    #[serde(default)]
    pub command_codes: Vec<MasterCommandCode>,
    #[serde(default)]
    pub event_bonuses: Vec<EventBondPreset>,
    pub trait_names: HashMap<String, String>,
    #[serde(default)]
    pub has_jp_data: bool,
    #[serde(default)]
    pub jp_servant_count: u32,
    #[serde(default)]
    pub jp_equip_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomTeamSlot {
    pub position: usize, // 0..5 (0,1,2 frontline; 3,4,5 backline)
    pub svt_id: Option<u32>,
    pub ce_id: Option<u32>,
    #[serde(default)]
    pub ce_mlb: Option<bool>,
    #[serde(default)]
    pub second_ce_id: Option<u32>, // Grand slot 2nd custom CE
    #[serde(default)]
    pub second_ce_mlb: Option<bool>,
    #[serde(default)]
    pub is_grand: bool,
    #[serde(default = "default_bond_ce_mode")]
    pub grand_bond_ce_mode: String, // "none" | "original" | "np50"
    pub is_support: bool,
    pub personal_bonus: f64,
    pub aura_bonus: f64,
    #[serde(default)]
    pub cost_override: Option<u32>, // e.g. Mash Paladin form (16 Cost vs default 0 Cost)
}

fn default_bond_ce_mode() -> String {
    "none".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomTeam {
    pub id: String,
    pub name: String,
    pub note: String,
    pub base_bond: u64,
    pub activity_bonus: f64,
    #[serde(default)]
    pub quest_label: String,
    #[serde(default)]
    pub quest_id: Option<u32>,
    #[serde(default)]
    pub quest_category: String,
    #[serde(default)]
    pub event_quest_scope: String,
    #[serde(default)]
    pub selected_event_id: Option<u32>,
    pub slots: Vec<CustomTeamSlot>,
    pub updated_at: String,
}

fn default_theme() -> String {
    "dark".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub watch_dir: String,
    pub watch_enabled: bool,
    pub proxy_port: u16,
    #[serde(default)]
    pub window_width: Option<f64>,
    #[serde(default)]
    pub window_height: Option<f64>,
    #[serde(default)]
    pub window_maximized: bool,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default)]
    pub last_quest_bond: Option<u64>,
    #[serde(default)]
    pub last_quest_label: String,
    #[serde(default)]
    pub last_quest_id: Option<u32>,
    #[serde(default)]
    pub last_quest_category: String,
    #[serde(default)]
    pub image_cache_dir: String,
    #[serde(default)]
    pub custom_adb_path: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            watch_dir: String::new(),
            watch_enabled: false,
            proxy_port: 8888,
            window_width: None,
            window_height: None,
            window_maximized: false,
            theme: default_theme(),
            last_quest_bond: None,
            last_quest_label: String::new(),
            last_quest_id: None,
            last_quest_category: String::new(),
            image_cache_dir: String::new(),
            custom_adb_path: String::new(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettingsPatch {
    pub watch_dir: Option<String>,
    pub watch_enabled: Option<bool>,
    pub proxy_port: Option<u16>,
    pub theme: Option<String>,
    pub last_quest_bond: Option<u64>,
    pub last_quest_label: Option<String>,
    /// Outer Option = field provided; inner Option = Some(id) or None to clear
    pub last_quest_id: Option<Option<u32>>,
    pub last_quest_category: Option<String>,
    pub image_cache_dir: Option<String>,
    pub custom_adb_path: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatcherStatus {
    pub running: bool,
    pub active_dir: Option<String>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyStatus {
    pub running: bool,
    pub lan_ip: String,
    pub port: u16,
    pub cert_path: String,
    pub captured_count: u32,
    pub last_capture_at: Option<String>,
    pub tls_handshake_failed: bool,
    pub logs: Vec<String>,
    #[serde(default)]
    pub restore_warnings: Vec<String>,
    #[serde(default)]
    pub managed_devices: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdbDevice {
    pub serial: String,
    pub state: String,
    pub model: String,
    pub current_proxy: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdbDiscovery {
    pub adb_path: Option<String>,
    pub devices: Vec<AdbDevice>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdbDeviceHealth {
    pub serial: String,
    pub cert_installed: bool,
    pub cert_check_error: Option<String>,
    pub reverse_active: bool,
    pub current_proxy: String,
    pub running_fgo_packages: Vec<String>,
    pub is_local_emulator: bool,
    pub adb_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdbSetProxyResult {
    pub summary: String,
    pub cert_auto_installed: bool,
    pub cert_method: Option<String>,
    pub used_reverse: bool,
    pub proxy_addr: String,
    pub probe_verified: bool,
    pub running_fgo_packages: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdbCertInstallResult {
    pub message: String,
    pub method: String,
    pub tunnel_restored: bool,
    pub running_fgo_packages: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportHistoryItem {
    pub id: i64,
    pub source_type: String,
    pub source_label: String,
    pub servant_count: u32,
    pub imported_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSummary {
    pub account_key: String,
    pub alias: String,
    pub master_name: String,
    pub master_lv: u32,
    pub friend_code: String,
    pub servant_count: u32,
    pub imported_at: String,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSnapshotSummary {
    pub id: i64,
    #[serde(default)]
    pub account_key: String,
    pub master_name: String,
    pub master_lv: u32,
    pub servant_count: u32,
    pub source_type: String,
    pub source_label: String,
    pub imported_at: String,
    #[serde(default)]
    pub has_raw_packet: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawPacketMeta {
    pub updated_at: String,
    pub source_type: String,
    pub source_label: String,
    pub master_name: String,
    pub master_lv: u32,
    pub servant_count: u32,
    pub incremental_updates: u32,
    pub size_bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassBoardCostItem {
    pub item_id: u32,
    pub name: String,
    pub icon: String,
    pub amount: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassBoardSquare {
    pub id: u32,
    pub pos_x: f64,
    pub pos_y: f64,
    pub icon: String,
    /// "passive" | "commandSpell" | "none"
    pub skill_type: String,
    pub is_start: bool,
    pub is_lock: bool,
    #[serde(default)]
    pub is_blank: bool,
    pub name: String,
    pub detail: String,
    pub items: Vec<ClassBoardCostItem>,
    #[serde(default)]
    pub cond_type: String,
    #[serde(default)]
    pub cond_num: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassBoardLine {
    pub id: u32,
    pub prev_square_id: u32,
    pub next_square_id: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassBoardData {
    pub id: u32,
    pub parent_id: Option<u32>,
    pub is_grand: bool,
    pub name: String,
    pub icon: String,
    pub classes: Vec<String>,
    pub squares: Vec<ClassBoardSquare>,
    pub lines: Vec<ClassBoardLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassBoardBundle {
    pub region: String,
    pub updated_at: String,
    pub boards: Vec<ClassBoardData>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GachaBannerInfo {
    pub id: u32,
    pub name: String,
    #[serde(default)]
    pub raw_name: String,
    pub gacha_type: String,
    pub opened_at: u64,
    pub closed_at: u64,
    #[serde(default)]
    pub featured_svt_ids: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GachaBannerBundle {
    pub region: String,
    pub updated_at: String,
    pub banners: Vec<GachaBannerInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GachaPoolCount {
    pub gacha_id: u32,
    pub num: u32,
    #[serde(default)]
    pub created_at: u64,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServantAcquisitionRecord {
    pub svt_id: u32,
    pub get_num: u32,
    pub first_obtained_at: u64,
    #[serde(default)]
    pub copy_timestamps: Vec<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GachaSnapshotData {
    pub has_raw_packet: bool,
    pub pool_counts: Vec<GachaPoolCount>,
    pub servant_acquisitions: Vec<ServantAcquisitionRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GachaDrawRecord {
    pub draw_key: String,
    pub batch_id: String,
    pub gacha_id: u32,
    pub gacha_sub_id: u32,
    pub drawn_at: u64,
    pub seq_in_batch: u32,
    pub batch_size: u32,
    pub object_id: u32,
    pub is_servant: bool,
    pub is_new: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GachaAnalysisPayload {
    pub account_key: String,
    #[serde(default)]
    pub data_version: u64,
    pub snapshot: GachaSnapshotData,
    pub live_draws: Vec<GachaDrawRecord>,
}
