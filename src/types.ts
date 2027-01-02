export interface MasterUserInfo {
  name: string;
  lv: number;
  costMax: number;
  friendCode: string;
  userId?: string;
  qp?: number;
  stone?: number;
  freeStone?: number;
  chargeStone?: number;
  mana?: number;
  rarePri?: number;
}

export interface OwnedServant {
  userSvtId: string;
  svtId: number;
  lv: number;
  limitCount: number;
  exceedCount: number;
  skillLv1: number;
  skillLv2: number;
  skillLv3: number;
  appendSkillLvs?: number[];
  npLv: number;
  inStorage: boolean;
}

export interface BondRecord {
  svtId: number;
  friendship: number;
  friendshipRank: number;
  friendshipExceedCount: number;
  maxLv: number;
  costumeIds: number[];
}

export interface InGameDeckSlot {
  position: number;
  svtId: number | null;
  ceSvtId: number | null;
  ceIsMlb?: boolean | null;
  isSupport: boolean;
}

export interface InGameDeck {
  deckNo: number;
  name: string;
  slots: InGameDeckSlot[];
}

export interface CeHolding {
  ceId: number;
  warehouseTotal: number;
  warehouseMlb: number;
  warehouseLoose: number;
  warehouseLocked: number;
  storageTotal: number;
  storageMlb: number;
  storageLoose: number;
  storageLocked: number;
  presentBox: number;
  bestLv?: number;
  bestLimitCount?: number;
  bestAtk?: number;
  bestHp?: number;
}

export interface IdCountLocations {
  id: number;
  warehouse: number;
  storage: number;
  presentBox: number;
}

export interface CommandCodeEngraving {
  svtId: number;
  /** 0-based card index in servant's 5-card deck (0..4) */
  cardIndex: number;
}

export interface ParsedAccount {
  accountKey?: string;
  userInfo: MasterUserInfo;
  ownedServants: OwnedServant[];
  bondRecords: Record<string, BondRecord>;
  inGameDecks: InGameDeck[];
  ownedCeIds: number[];
  grandSvtIds: number[];
  grandByGraph?: Record<string, number>;
  classBoardSquares?: Record<string, number[]>;
  clearedQuestIds?: number[];
  ceHoldings?: CeHolding[];
  expCards?: IdCountLocations[];
  fouCards?: IdCountLocations[];
  presentBoxServants?: Record<string, number>;
  items?: IdCountLocations[];
  servantCoins?: Record<string, number>;
  commandCodes?: Record<string, number>;
  commandCodeEngravings?: Record<string, CommandCodeEngraving[]>;
  hasFullInventory?: boolean;
  importedAt: string;
  sourceType: string;
  sourceLabel: string;
}

export type BuffSource = "skill" | "np" | "passive" | "bond_ce";
export type BuffTarget =
  | "self"
  | "pt_all"
  | "pt_one"
  | "pt_other"
  | "enemy_all"
  | "enemy_one";

export interface BuffTag {
  category: string;
  label: string;
  source: BuffSource;
  target: BuffTarget;
  skillNum: number | null;
  skillName: string;
  valueText: string;
  conditionText?: string;
}

export interface StageTraitVariant {
  label: string;
  traits: string[];
}

export type NpCardType = "buster" | "arts" | "quick";
export type NpTargetType = "single" | "aoe" | "support";

export interface NpSpecialTarget {
  key: string;
  label: string;
  kind: "np_damage" | "np_pre_buff" | "skill_buff" | string;
}

export interface NpFormSummary {
  id: number;
  name: string;
  card: NpCardType;
  targetType: NpTargetType;
  isSwitchable?: boolean;
  isStrengthened?: boolean;
  specialTargets: NpSpecialTarget[];
  npDamageValues: number[];
  specialOcValues: number[];
}

export interface SkillEffectScaling {
  label: string;
  values: string[];
}

export type ServerProgressMode = "cn" | "jp";
export type ContentAvailability = "cn" | "cn_upcoming" | "jp_only";

export interface ServantSkillDetail {
  id: number;
  num: number;
  priority: number;
  isStrengthened: boolean;
  name: string;
  icon: string;
  detail: string;
  coolDown: number[];
  scalings: SkillEffectScaling[];
  availability?: ContentAvailability;
  condQuestId?: number;
  openAt?: number | null;
  formLabel?: string;
}

export interface ServantNpDetail {
  id: number;
  num: number;
  priority: number;
  isStrengthened: boolean;
  isSwitchable: boolean;
  name: string;
  ruby: string;
  rank: string;
  npType: string;
  card: NpCardType;
  targetType: NpTargetType;
  hits: number;
  detail: string;
  specialTargets: NpSpecialTarget[];
  npDamageValues: number[];
  specialOcValues: number[];
  ocScalings: SkillEffectScaling[];
  availability?: ContentAvailability;
  condQuestId?: number;
  openAt?: number | null;
}

export interface ServantPassiveDetail {
  id: number;
  name: string;
  icon: string;
  detail: string;
}

export interface CharaGraphEntry {
  stage: string;
  label: string;
  url: string;
  availability?: ContentAvailability;
  openAt?: number | null;
}

export interface ServantFormProfile {
  key: string;
  label: string;
  subtitle: string;
  className?: string;
  skillIds: number[];
  npIds: number[];
}

export interface ImageCacheStats {
  cachedFiles: number;
  totalBytes: number;
  cacheDir?: string;
  isDefaultDir?: boolean;
}

export interface ImageCacheMigrateProgress {
  running: boolean;
  done: number;
  total: number;
  finished: boolean;
  error: string | null;
  newDir: string;
}

export interface OfflineDownloadProgress {
  running: boolean;
  scope: string;
  done: number;
  total: number;
  downloaded: number;
  skipped: number;
  failed: number;
  finished: boolean;
  cancelled: boolean;
}

export interface MaterialCostItem {
  id: number;
  amount: number;
}

export interface MaterialStageCost {
  qp: number;
  items: MaterialCostItem[];
}

export interface ServantDetail {
  id: number;
  atkBase: number;
  atkMax: number;
  hpBase: number;
  hpMax: number;
  atkLv90: number;
  hpLv90: number;
  atkLv100: number;
  hpLv100: number;
  atkLv120: number;
  hpLv120: number;
  atkGrowth: number[];
  hpGrowth: number[];
  starAbsorb: number;
  starGen: number;
  instantDeathChance: number;
  attribute: string;
  gender: string;
  cards: string[];
  hits: Record<string, number>;
  npRate: Record<string, number>;
  illustrator: string;
  cv: string;
  charaGraphs: CharaGraphEntry[];
  forms?: ServantFormProfile[];
  skills: ServantSkillDetail[];
  noblePhantasms: ServantNpDetail[];
  classPassives: ServantPassiveDetail[];
  appendPassives: ServantPassiveDetail[];
  skillMaterials?: MaterialStageCost[];
  appendSkillMaterials?: MaterialStageCost[];
  ascensionMaterials?: MaterialStageCost[];
}

export interface MasterServant {
  id: number;
  collectionNo: number;
  name: string;
  cnName: string;
  className: string;
  rarity: number;
  cost: number;
  face: string;
  atkMax?: number;
  hpMax?: number;
  attribute?: string;
  gender?: string;
  cards?: string[];
  npForms?: NpFormSummary[];
  skillSpecialTargets?: NpSpecialTarget[];
  selfNpCharge?: number;
  conditionalSelfNpCharge?: number;
  conditionalSelfNpHint?: string;
  bondGrowth: number[];
  traits: string[];
  stageTraits?: StageTraitVariant[];
  hasCostume: boolean;
  buffTags: BuffTag[];
  bondAuraBonus: number;
  bondEquipId: number | null;
  bondEquipName: string;
  bondEquipDetail: string;
  bondEquipFace: string;
  serverStatus?: "cn" | "jp_only";
  hasUpcomingCnContent?: boolean;
  hasJpUpgrade?: boolean;
  upcomingCostumeOpenAt?: number | null;
  jpTraits?: string[];
  jpStageTraits?: StageTraitVariant[];
  jpBuffTags?: BuffTag[];
  jpNpForms?: NpFormSummary[];
  jpSelfNpCharge?: number;
  jpConditionalSelfNpCharge?: number;
  jpConditionalChargeHint?: string;
  jpSkillSpecialTargets?: NpSpecialTarget[];
}

export interface EquipBondRule {
  baseValue: number;
  mlbValue: number;
  supportBaseValue: number;
  supportMlbValue: number;
  baseFlatBonus: number;
  mlbFlatBonus: number;
  target: "self" | "pt_all" | string;
  eventId?: number | null;
  isEventLimited?: boolean;
  supportInvalid?: boolean;
  equipperTraits?: string[];
  triggerTraitGroups?: string[][];
  questScope?: "any" | "event_main_or_raid" | string;
}

export interface MasterEquip {
  id: number;
  collectionNo: number;
  name: string;
  rarity: number;
  cost: number;
  face: string;
  charaGraph?: string;
  atkBase?: number;
  atkMax?: number;
  hpBase?: number;
  hpMax?: number;
  baseDetail?: string;
  detail: string;
  flag?: string;
  eventDetail?: string;
  valentineSvtId?: number | null;
  isEventLimited: boolean;
  isServantBondCe: boolean;
  isBondCe: boolean;
  bonusType: "universal" | "trait" | "support_only" | "none";
  baseBonusValue?: number;
  bonusValue: number;
  baseSupportBonus?: number;
  supportBonus: number;
  baseFlatBonus?: number;
  flatBonus: number;
  bondTarget?: "self" | "pt_all" | "none" | string;
  bondEventId?: number | null;
  bondSupportInvalid?: boolean;
  bondRules?: EquipBondRule[];
  triggerTraitGroups: string[][];
  effectTags: string[];
  initialNp: number;
  serverStatus?: "cn" | "jp_only";
}

export interface MasterQuest {
  id: number;
  name: string;
  warId: number;
  warName: string;
  spotName: string;
  category: "bleached" | "grand" | "daily" | "free" | "event" | string;
  ap: number;
  bond: number;
  recommendLv: string;
  classes: string[];
  isRepeatable?: boolean;
  isEnded?: boolean;
}

export interface MasterItem {
  id: number;
  name: string;
  itemType: string;
  category:
    | "currency"
    | "apple"
    | "rare"
    | "mat_gold"
    | "mat_silver"
    | "mat_bronze"
    | "gem"
    | "piece"
    | "class_score"
    | "other"
    | string;
  icon: string;
  background: string;
  /** Optional expiration unix timestamp (seconds) for timed batches like Starlight Teapots */
  endedAt?: number;
}

export interface MasterCommandCode {
  id: number;
  collectionNo: number;
  name: string;
  rarity: number;
  face: string;
  charaGraph?: string;
  detail?: string;
  comment?: string;
  illustrator?: string;
}

export interface EventServantBonus {
  svtId: number;
  bonus: number;
  isPartyAura: boolean;
}

export interface EventBondPreset {
  eventId: number;
  name: string;
  bonuses: EventServantBonus[];
}

export interface MasterData {
  revision?: string;
  updatedAt: string;
  region: string;
  servants: MasterServant[];
  equips: MasterEquip[];
  quests: MasterQuest[];
  items?: MasterItem[];
  commandCodes?: MasterCommandCode[];
  eventBonuses?: EventBondPreset[];
  traitNames: Record<string, string>;
  hasJpData?: boolean;
  jpServantCount?: number;
  jpEquipCount?: number;
}

export type GrandBondCeMode = "none" | "original" | "np50";

export interface CustomTeamSlot {
  position: number;
  svtId: number | null;
  ceId: number | null;
  /** Explicit MLB state: true=MLB, false=un-MLB, undefined/null=legacy team assumed MLB */
  ceMlb?: boolean | null;
  secondCeId: number | null;
  secondCeMlb?: boolean | null;
  isGrand: boolean;
  grandBondCeMode: GrandBondCeMode;
  isSupport: boolean;
  personalBonus: number;
  auraBonus: number;
  costOverride?: number | null;
  /** Temporary preview flag: simulate feeding 1 Chaldea Dreamfire (+1 bond cap) for a capped 10~14 bond servant */
  simulateDreamfire?: boolean;
}

export interface CustomTeam {
  id: string;
  name: string;
  note: string;
  baseBond: number;
  activityBonus: number;
  questLabel?: string;
  questId?: number | null;
  questCategory?: string;
  eventQuestScope?: "event_free" | "event_main_or_raid" | string;
  selectedEventId?: number | null;
  slots: CustomTeamSlot[];
  updatedAt: string;
}

export type AppTheme = "dark" | "light";

export interface AppSettings {
  watchDir: string;
  watchEnabled: boolean;
  proxyPort: number;
  windowWidth?: number | null;
  windowHeight?: number | null;
  windowMaximized?: boolean;
  theme?: AppTheme;
  lastQuestBond?: number | null;
  lastQuestLabel?: string;
  lastQuestId?: number | null;
  lastQuestCategory?: string;
  imageCacheDir?: string;
  customAdbPath?: string;
}

export interface WatcherStatus {
  running: boolean;
  activeDir: string | null;
  lastError: string | null;
}

export interface ClassBoardCostItem {
  itemId: number;
  name: string;
  icon: string;
  amount: number;
}

export interface ClassBoardSquare {
  id: number;
  posX: number;
  posY: number;
  icon: string;
  skillType: string; // "passive" | "commandSpell" | "none"
  isStart: boolean;
  isLock: boolean;
  isBlank?: boolean;
  name: string;
  detail: string;
  items: ClassBoardCostItem[];
  condType?: string;
  condNum?: number;
}

export interface ClassBoardLine {
  id: number;
  prevSquareId: number;
  nextSquareId: number;
}

export interface ClassBoardData {
  id: number;
  parentId?: number | null;
  isGrand: boolean;
  name: string;
  icon: string;
  classes: string[];
  squares: ClassBoardSquare[];
  lines: ClassBoardLine[];
}

export interface ClassBoardBundle {
  region: string;
  updatedAt: string;
  boards: ClassBoardData[];
}

export interface GachaBannerInfo {
  id: number;
  name: string;
  rawName?: string;
  gachaType: string;
  openedAt: number;
  closedAt: number;
  featuredSvtIds: number[];
}

export interface GachaBannerBundle {
  region: string;
  updatedAt: string;
  banners: GachaBannerInfo[];
}

export interface GachaPoolCount {
  gachaId: number;
  num: number;
  createdAt?: number;
  updatedAt: number;
}

export interface ServantAcquisitionRecord {
  svtId: number;
  getNum: number;
  firstObtainedAt: number;
  copyTimestamps?: number[];
}

export interface GachaSnapshotData {
  hasRawPacket: boolean;
  poolCounts: GachaPoolCount[];
  servantAcquisitions: ServantAcquisitionRecord[];
}

export interface GachaDrawRecord {
  drawKey: string;
  batchId: string;
  gachaId: number;
  gachaSubId: number;
  drawnAt: number;
  seqInBatch: number;
  batchSize: number;
  objectId: number;
  isServant: boolean;
  isNew: boolean;
}

export interface GachaAnalysisPayload {
  accountKey: string;
  dataVersion?: number;
  snapshot: GachaSnapshotData;
  liveDraws: GachaDrawRecord[];
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseName: string;
  releaseNotes: string;
  releaseUrl: string;
  publishedAt: string;
  assetName: string | null;
  assetUrl: string | null;
  assetSize: number | null;
  checkedAt: string;
  statusNote?: string;
}

export interface UpdateDownloadProgress {
  running: boolean;
  downloadedBytes: number;
  totalBytes: number;
  fileName: string;
  savedPath: string | null;
  finished: boolean;
  cancelled: boolean;
  error: string | null;
}

export interface ProxyStatus {
  running: boolean;
  lanIp: string;
  port: number;
  certPath: string;
  capturedCount: number;
  lastCaptureAt: string | null;
  tlsHandshakeFailed: boolean;
  logs: string[];
  restoreWarnings?: string[];
  managedDevices?: string[];
}

export interface AdbDevice {
  serial: string;
  state: string;
  model: string;
  currentProxy: string;
}

export interface AdbDiscovery {
  adbPath: string | null;
  devices: AdbDevice[];
}

export interface AdbDeviceHealth {
  serial: string;
  certInstalled: boolean;
  certCheckError: string | null;
  reverseActive: boolean;
  currentProxy: string;
  runningFgoPackages: string[];
  isLocalEmulator: boolean;
  adbPath: string | null;
}

export interface AdbSetProxyResult {
  summary: string;
  certAutoInstalled: boolean;
  certMethod: string | null;
  usedReverse: boolean;
  proxyAddr: string;
  probeVerified: boolean;
  runningFgoPackages: string[];
}

export interface AdbCertInstallResult {
  message: string;
  method: string;
  tunnelRestored: boolean;
  runningFgoPackages: string[];
}

export interface ImagePackImportResult {
  imported: number;
  skipped: number;
  ignored: number;
  importedBytes: number;
  totalCachedFiles: number;
  totalCachedBytes: number;
}

export interface ImagePackImportProgress {
  running: boolean;
  done: number;
  total: number;
  imported: number;
  skipped: number;
  ignored: number;
  finished: boolean;
}

export interface ImportHistoryItem {
  id: number;
  sourceType: string;
  sourceLabel: string;
  servantCount: number;
  importedAt: string;
}

export interface AccountSummary {
  accountKey: string;
  alias: string;
  masterName: string;
  masterLv: number;
  friendCode: string;
  servantCount: number;
  importedAt: string;
  isActive: boolean;
}

export interface AccountSnapshotSummary {
  id: number;
  accountKey?: string;
  masterName: string;
  masterLv: number;
  servantCount: number;
  sourceType: string;
  sourceLabel: string;
  importedAt: string;
  hasRawPacket?: boolean;
}

export interface RawPacketMeta {
  updatedAt: string;
  sourceType: string;
  sourceLabel: string;
  masterName: string;
  masterLv: number;
  servantCount: number;
  incrementalUpdates: number;
  sizeBytes: number;
}

export type BondCategory = "active" | "capped" | "max15";

export interface EnrichedServant {
  master: MasterServant;
  owned: boolean;
  inStorageOnly: boolean;
  isInGameGrand: boolean;
  bestOwned: OwnedServant | null;
  ownedCopies?: OwnedServant[];
  presentBoxCount?: number;
  coinCount?: number;
  bondPoints: number;
  bondRank: number;
  bondExceed: number;
  bondCap: number;
  bondCategory: BondCategory;
  needNextLv: number;
  needCurrentCap: number;
  needMax15: number;
  rankProgress: number;
  nextLevelSqReward: number;
}
