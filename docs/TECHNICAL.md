# FGO 御主工具箱 — 技术架构文档

本文档记录 **FGO 御主工具箱（v0.8.7）** 的系统架构、模块职责、多账号与数据解析规范、本地图片缓存安全隔离与迁移机制、内置只读代理与脱敏抓包导出、托盘轻量模式及核心算法实现，便于后续维护与二次开发。

---

## 1. 系统总览

项目采用 **Tauri v2** 桌面架构：Rust 后端负责高性能数据包解码（全量 + 增量合并）、SQLite 持久化、国/日服图鉴与开放时间戳聚合、本地离线图片缓存协议（`fgoimg://`）、Windows 系统托盘与真轻量模式、文件系统监控、ADB 自动化与只读 HTTPS MITM 代理；React + TypeScript 前端负责低延迟筛选、从者/礼装图鉴、国/日服差分切换、羁绊实时计算、三层自定义拖拽交互与全局缩放。

```mermaid
flowchart TB
    subgraph Frontend["前端渲染层 (React 18 + TypeScript + Tailwind v4)"]
        App["App.tsx (主状态/多账号草稿隔离/国日服开关/缩放/路由/增量提示)"]
        AS["AccountSwitcher.tsx (顶栏多账号切换/备注/删除面板)"]
        SFS["ServantFilterSidebar.tsx (可折叠左侧筛选栏)"]
        SC["ServantCard.tsx (极简/详细/表格 + 从者拖拽 + 自绘右键)"]
        SDP["ServantDetailPanel.tsx (无限循环立绘灯箱/国日服对比/离线日译)"]
        GCM["GlobalContextMenu.tsx + FloatingBackToTop.tsx (自绘右键/原生保存图片/悬浮回顶)"]
        CC["CeCodexPage.tsx (礼装图鉴/高清灯箱/9维排序/当前白值/盘点)"]
        TD["TeamDrawer.tsx (冻结配队/三层拖拽/冠位双礼装并排/草稿持久化)"]
        IS["InventoryStatsPage.tsx (纯国服仓库/保管室/礼物箱/材料统计)"]
        RC["ResourceCenterModal.tsx + LightweightButton.tsx (离线资源/关闭行为/轻量入口)"]
        DC["dragContext.tsx (三层自定义指针拖拽)"]
        BC["bondCalc.ts + uiScale.ts + fgoAliases.ts + imageUrl.ts"]
    end

    subgraph IPC["Tauri v2 IPC & Custom Protocol"]
        CMD["Commands (lib.rs)"]
        PROTO["fgoimg:// 本地图片缓存协议 (img_cache.rs)"]
        EVT["Events: account-updated / proxy-captured / proxy-incremental / proxy-error / proxy-status-changed / proxy-logs / offline-download-progress / img-cache-migrate-progress"]
    end

    subgraph Backend["Rust 后端 (src-tauri/src)"]
        Parser["parser.rs (ac.php 全量解析、脱敏原始抓包保存、100..104 附加技能与增量合并)"]
        Master["master.rs (Atlas CN/JP 双波拉取、traitAdd 合并、自充+群充累加、灵基形态标签与差分聚合)"]
        ImgCache["img_cache.rs (优先日服无和谐缓存 + 专用子目录 fgo_img_cache 清单隔离与无损迁移)"]
        DB["db.rs (SQLite 多账号存储 + 账号/快照/原始包单事务绑定 + shrink_memory)"]
        Proxy["proxy.rs (0 阻塞后台解析、证书缓存与长挂加固 MITM 代理)"]
        Tray["tray.rs (Windows 系统托盘、销毁 WebView2 轻量模式与工作集修剪)"]
        ADB["adb.rs (模拟器发现/adb reverse 隧道/残留代理启动自愈/Android 15 系统证书)"]
        Watch["watcher.rs (Reqable 目录监听)"]
    end

    subgraph External["外部输入与数据源"]
        Atlas["Atlas Academy CN / JP 静态资源"]
        Game["FGO 客户端 (模拟器 / 同 Wi-Fi 手机)"]
        LocalDB["AppData SQLite + master_cn_v16.json + 自定义/默认 img_cache/"]
    end

    Frontend <--> IPC <--> Backend
    Master <--> Atlas
    ImgCache <--> Atlas
    Game -.-> Proxy
    Proxy --> Parser --> DB --> LocalDB
    ImgCache --> LocalDB
    Watch --> Parser
    ADB -.-> Game
```

---

## 2. 目录结构与模块职责

### 2.1 Rust 后端 (`src-tauri/`)

| 路径 | 职责说明 |
|---|---|
| `src/lib.rs` | Tauri 入口、全局 `AppState` 管理、全部 `#[tauri::command]` 注册、`fgoimg` 自定义协议注册、窗口尺寸记忆、启动时自动清理残留 ADB 代理与 `RunEvent::ExitRequested` 轻量驻留拦截 |
| `src/tray.rs` | Windows 系统托盘图标与右键菜单、关闭窗口行为持久化（`exit` / `tray` / `lightweight`）、销毁 WebView2 真轻量模式与重建主窗口、以及进入轻量模式时的 `master_cache` 释放 + SQLite `PRAGMA shrink_memory` + Win32 `SetProcessWorkingSetSize` 内存修剪 |
| `src/models.rs` | 前后端共享数据结构（`ParsedAccount` 含 `account_key`/`bag_instances`/`present_box_entries`、`AccountSummary`、`RawPacketMeta`、`MasterData`、`MasterServant` 含 `server_status`/`jp_*` 影子字段、`ServantSkillDetail` 含 `form_label`、`MasterQuest` 含 `is_ended`、`CustomTeamSlot` 含 `cost_override`、`AppSettings` 含 `image_cache_dir` 等），均启用 `#[serde(rename_all = "camelCase")]` 与 `#[serde(default)]` |
| `src/parser.rs` | `ac.php` 登录全量包解析（直出 JSON 与 Base64）、100..104 附加技能、按实例 ID 追踪礼装/种火/芙芙与按礼物 ID 追踪礼物箱的增量合并 `merge_ac_incremental`（含跨账号拦截与显式空礼物箱清空）；并提供 `sanitize_raw_ac_packet`（剔除登录凭证）与 `merge_raw_ac_incremental`（区分整表快照表与实体增量表，支持附加技能平行数组原地去重合并） |
| `src/master.rs` | 两波低并发（每阶段至多 2 路）+ 指数退避重试（`system-proxy` 自动走系统代理）拉取 Atlas CN/JP 数据：完整合并常驻 `traitAdd`、精确累加同技能 `self + party` 充能、精准区分技能强化本与灵基形态切换技能（`form_label`）、剥离国服预载未开放内容；内嵌约 0.97 MB 的国+日服压缩图鉴种子（`data/master_bundle_seed.fgomaster.gz`），支持首启 0 秒离线初始化与新版 `.exe` 自动静默升级旧缓存；摘要 JSON 按 revision 版本化落盘，保证失败时旧版 100% 离线可用 |
| `src/img_cache.rs` | 本地磁盘图片缓存引擎：通过 `fgoimg://` 协议服务前端请求（优先 JP 无和谐回退 CN）；启动时自动识别 `.exe` 同目录便携 `fgo_img_cache/` 或 `Faces/` 实现解压即用；支持离线图片包（`.zip`）增量合并导入（含实时进度条、外层目录自动剥离、单图 25 MB 上限、原子临时文件落盘、路径穿越防护与导入/下载/迁移/清空四方并发互斥锁）；自定义目录落入专用子目录 `fgo_img_cache` 并维护 `.fgo_cache_manifest.txt` 严格保护用户无关文件 |
| `src/db.rs` | `rusqlite`（bundled）本地数据库，管理多账号表 `accounts`（按 `friendCode` 自动识别、老库单账号无感迁移）、按账号隔离的 `account_snapshots`（每账号保留最近 3 份，单事务绑定 `payload + raw_packet + raw_packet_meta`，恢复旧版无原始包快照自动清空导出缓存）、`custom_teams`、`import_history`，以及全局共享的 `kv_store`（应用设置、关闭行为、常用礼装池 `favorite_ce_ids`）与版本化从者详情表 |
| `src/proxy.rs` | 只读 HTTPS/HTTP 旁路代理：按域名缓存 365 天标准 `ServerAuth` 叶子证书、Win32 注册表直读上游系统代理自动串联（3s 超时 + 15s 失效熔断）、多账号并发后台静默增量同步（`proxy-background-incremental`）、放行流量诊断日志、超时与 Chunked/Keep-Alive 加固、0 阻塞后台解析 |
| `src/adb.rs` | 全异步 ADB 自动化（不阻塞主线程）：Win32 进程路径自动定位任意自定义安装目录模拟器（支持手动指定 `adb.exe`）、雷电/MuMu 双开共存与 `android_id` 去重、优先 `adb reverse` 本机隧道 + 8 秒后台保活 + 写代理前真实端到端连通探测、POSIX LF 脚本与 `tmpfs` 内存挂载兼容只读 `/system` 及 Android 14/15 Conscrypt APEX 证书注入、国服 `com.bilibili.fatego` 检测与一键重启 |
| `src/watcher.rs` | 基于 `notify` 监听 Reqable / MuMu 共享目录，发现新的 `ac.php` 文件自动解析并同步保存脱敏原始抓包 |
| `data/quests_cn.json` | 内嵌的 541 个国服关卡精确羁绊表（含 `isRepeatable` 与 `isEnded` 标记，终章 8 组已结束空想树追忆战默认折叠） |
| `data/trait_names.json` | FGO 特性英文键到中文显示名映射表 |
| `data/svt_true_names.json` | 国服和谐从者 ID 到原名映射表 |
| `data/jp_names.json` | 日服未实装从者及重点 20% 特性礼装中文译名补充映射表 |

### 2.2 前端 (`src/`)

| 路径 | 职责说明 |
|---|---|
| `src/App.tsx` | 顶栏四分页导航（`overflow: clip` + `flex-1 min-h-0` 全页视口锁定防滚动偏移）、独立去重计算顶栏持有数、多账号草稿/隐藏列表按 `accountKey` 隔离、全局「国服 \| 日服」进度开关、单按钮循环「小/中/大」缩放切换、主题切换、独立 `[增伤标签]` 展示开关、玛修帕拉丁形态同步、选冠位戴冠战自动职阶筛选与增量事件处理 |
| `src/components/AccountSwitcher.tsx` | 顶栏左上角多账号切换与管理下拉面板：支持一键切换账号、行内自定义备注（大号/小号）、二次确认删除及快捷导入新账号 |
| `src/types.ts` | 与 Rust `models.rs` 1:1 对应的 TypeScript 类型定义（含 `AccountSummary`、`RawPacketMeta`、`ImageCacheMigrateProgress`、`costOverride`、`simulateDreamfire`、`formLabel`、`isEnded`） |
| `src/index.css` | 双主题 CSS 变量、动态 `--app-header-h` 高度适配、`html/body/#root` `overflow: clip; overscroll-behavior: none` 视口锁死、`stable-scroll` 恒定滚动条槽位与纯透明度轻量切页过渡 |
| `src/utils/uiScale.ts` | 全局界面缩放管理（`小 100% / 中 110% / 大 120%` 单按钮循环），通过根 `html { font-size }` 与 CSS 变量缩放 |
| `src/utils/bondCalc.ts` | 统一游戏内官方 5×3 职阶顺序 `OFFICIAL_CLASS_ORDER` 与官方中文职阶全名 `CLASS_CN_FULL_MAP`、冠位戴冠战职阶映射 `getGrandQuestClasses`、从者数据聚合、国/日服投影、精确羁绊与冠位/玛修 `costOverride` Cost 结算、满上限从者临时模拟喂梦火预览（`simulateDreamfire`）、实时队内礼装前后排羁绊区间估算（`estimateCandidateServantBond`）、官方关卡基础羁绊档位步进（`FGO_BASE_BOND_TIERS` / `stepBaseBondTier`）、纪念礼装占位封面解析（`collapseCommemorativeCes`）、`[servantName]` 文本清洗与三层拖拽纯函数 |
| `src/utils/bondOptimizer.ts` | 智能配礼装求解器：在 Cost 上限、英灵肖像（+50/5C）、冠位 0C 槽位与已选战斗礼装约束下求解自出队伍最大羁绊礼装组合，支持助战多套礼装推荐与差距对比、允许调位与位置锁定，以及防满绊溢出自动换后排重排（含说明提示） |
| `src/components/BondOptimizerModal.tsx` | 智能配礼装交互弹窗：一键预览/应用最优礼装与调位方案、切换「仅用已持有礼装」「允许自动调整自出位置」「防羁绊溢出浪费」及对比多套助战礼装收益 |
| `src/utils/fgoAliases.ts` | FGO 国服高频黑话与别名词典（支持从者与礼装双向模糊搜索） |
| `src/utils/imageUrl.ts` | 将远程 Atlas 图片 URL 映射为 `fgoimg://` 本地缓存协议地址 |
| `src/utils/dragContext.tsx` | 三层自定义指针拖拽上下文（`AppDragProvider`），支持 `servant-from-pool`、`team-servant`、`ce-from-pool`、`team-ce`（含助战冠位同槽互换）、`team-slot` |
| `src/utils/useSmoothScroll.ts` | 轻量平滑滚轮滚动钩子 |
| `src/components/AppCheckbox.tsx` | 统一无方框对号的语义色切换胶囊按钮（带加粗内描边开启态）与圆角滑动开关，替代全项目浏览器原生复选框 |
| `src/components/ServantFilterSidebar.tsx` | 可折叠左侧筛选栏：两行填满对齐的羁绊状态胶囊、20% 特性礼装/挂件技能固定高度零弹跳槽位、官方 5×3 职阶网格、3×4 技能网格与单行对象筛选、宝具/特攻/自定义特性筛选 |
| `src/utils/fgoJpTranslate.ts` | 离线 FGO 日服技能/宝具/被动/礼装效果自动中文化管线（纯中文原样跳过），搭配详情页 `中文译文 / 日文原文` 切换 |
| `src/components/GlobalContextMenu.tsx` | 全局迦勒底风格自绘右键菜单系统（屏蔽浏览器默认菜单、输入框剪切/复制/粘贴/全选/清空、选区复制、立绘/卡面复制与真实 PNG 保存，配合后端 `save_image_file` 校验） |
| `src/components/FloatingBackToTop.tsx` | 支持 Pointer 锁定拖动与位置记忆的长列表悬浮「返回顶部」按钮 |
| `src/components/ServantCard.tsx` | 从者展示组件（极简/详细/表格）：统一 `1宝~5宝` 文案、玛修卡片直接一键切换 `常规 0C ↔ 帕拉丁 16C`、支持拖拽入队、自绘右键与隐藏管理 |
| `src/components/ServantDetailPanel.tsx` | 从者全量详情面板：脱离抽屉 `Portal` 全窗居中高清立绘灯箱（点击四周留白退出 + 无回卷循环切图）、无和谐立绘/灵衣切换、日服效果自动离线中文化与原文切换、精准区分强化本与灵基切换技能、主动与附加技能 A1–A5 真实等级表 |
| `src/components/CeCodexPage.tsx` | 统一「礼装图鉴」页：2×3 六大视图模式（效果筛选与配队 / 活动礼装整理 / 从者10绊礼装 / 纪念赠送礼装 / 经验礼装收集 / 情人节礼装）、隐藏偏好自动记忆、固定高度零弹跳效果筛选槽、左侧盘点筛选与统一升降序排序、个人当前最高练度白值对比 |
| `src/components/CeInventoryPage.tsx` | 礼装五大盘点与收集子视图（活动礼装整理表、从者10绊礼装、纪念赠送礼装、经验礼装、情人节礼装），均支持统一正序/倒序排序与详情联动 |
| `src/components/TeamDrawer.tsx` | 冻结配队栏：`@container` 响应式排版、左键单击从者位弹出快速搜索、满上限从者单槽/全队一键「拟梦火」临时突破预览、方案面板直接收起按钮与强化分段 Tab（自定义方案展示队内从者名）、冠位双礼装并排、助战冠位双礼装同槽互换 |
| `src/components/ServantQuickPicker.tsx` | 配队栏槽位左键单击弹出的轻量从者快搜浮层：绕过主列表筛选、支持黑话与「名字 职阶」复合搜索区分同位体、富信息候选行与全键盘操作 |
| `src/components/LightweightButton.tsx` | 顶栏 `轻量` 快捷按钮，同步 `localStorage` 缓存关闭窗口行为消除首帧闪烁 |
| `src/components/QuestPickerModal.tsx` | 固定高度关卡选择器：冠位战及特殊敌人精确职阶图标映射、默认隐藏一次性与已结束追忆战（`isEnded`），选戴冠战自动联动职阶筛选 |
| `src/components/CePickerModal.tsx` | 固定高度配队槽位礼装选择器：默认单列「常驻羁绊礼装」并独立拆分「常用礼装」、「全部礼装」剔除常驻羁绊并支持 9 维升降序与直接图钉加入常用、三大纪念占位礼装支持自动优先已持有与就地「换卡面」持久化 |
| `src/components/ResourceCenterModal.tsx` | 离线资源与设置中心：刷新图鉴、自定义图片缓存目录与跨盘符无损迁移进度条、批量离线下载、GitHub 更新下载、无闪烁关闭行为三选一 |
| `src/components/InventoryStatsPage.tsx` | 全量资产统计页（纯国服数据）：独立「从者硬币」与「指令纹章」分页签、纹章高清卡面/效果弹窗与 `userSvtCommandCode` 刻印从者卡槽追踪、自动过滤过期/禁用占位占星茶壶批次、顶部 12 张官方道具图标核心资源卡 |
| `src/components/FilterStepper.tsx` | 紧凑固定高度 `h-7`「备选至少 − K/N +」步进器组件 |
| `src/components/ImportModal.tsx` | 三合一数据导入与导出中心（一键抓包 / 目录监控 / 手动导入 + **导出最新脱敏抓包 JSON / 一键复制**，已自动合入局后实时增量，兼容 Chaldea 等第三方软件） |
| `src/components/FgoIcons.tsx` | 游戏内官方职阶图标（支持 `grand*` 冠位前缀与 `aquaFragment` 解析及未知职阶 `?` 徽章）与 Buff 图标组件（资源位于 `public/fgo-icons/`） |

---

## 3. 数据解析与存储规范

### 3.1 `ac.php` 登录全量包与局后增量包
FGO 登录响应（`ac.php?_key=toplogin` 或 `login`）主体为 URL-encoded Base64 JSON，核心数据位于 `cache.replaced`：

- **全量包严格校验 (`parse_ac_response`)**：强制校验 `userGame`、`userSvt`、`userItem` 与 `userSvtCollection` 完整，避免非全量包覆盖本地存档。
- **局后增量实时合并 (`merge_ac_incremental`)**：当本地 SQLite 已有完整账号基线时，代理捕获的战斗结算/养成/抽卡等增量包（`cache.updated` / 局部 `cache.replaced` / `cache.deleted`）会按主键增量合并 12 张追踪表（`userGame`、`userSvtCollection`、`userItem`、`userQuest`、`userSvt`、`userSvtStorage`、`userSvtAppendPassiveSkill`、`userSvtAppendPassiveSkillLv`、`userSvtCoin`、`userSvtGrand`、`userCommandCode`、`userPresentBox`），实时刷新前端并推送 `proxy-incremental` 事件（不触发停代理打断弹窗）。
- **ID 区间分类规则**（同时适用于 `userSvt`、`userSvtStorage`、`userPresentBox` `giftType=1`）：
  - `< 9,000,000`：**从者**（含所有 Extra 职阶与兽/反兽）
  - `9,500,000 ~ 9,599,999`：**HP 芙芙**；`9,600,000 ~ 9,699,999`：**ATK 芙芙**
  - `9,700,000 ~ 9,799,999`：**种火**
  - `9,300,000+ / 9,400,000+ / 9,800,000+ / 90,086,xxx`：**概念礼装**（同时记录每个礼装 ID 最高等级副本的 `bestLv`、`bestLimitCount`、`bestAtk`、`bestHp`）
- **附加技能（A1–A5）精确解析**：
  - `userSvtAppendPassiveSkillLv`：按 `userSvtId` 解析平行数组 `appendPassiveSkillNums` 与 `appendPassiveSkillLvs`；
  - `userSvtAppendPassiveSkill`：按 `svtId` 解析 `unlockNums`（已解锁保底 Lv.1）；
  - 真实 FGO 协议采用 **100 起跳编号（`100..=104` 对应 A1–A5）**，解析器同时兼容 `100..=104` 与历史 `1..=5`，并同时扫描 `cache.replaced` 与 `cache.updated`，确保同从者多卡等级独立隔离。

### 3.2 图鉴数据聚合与国/日服差分 (`master.rs`, `master_cn_v16.json`)
采用**两波并发 + 指数退避重试**拉取 Atlas Academy CN/JP 导出文件并原子提交缓存 `master_cn_v16.json`：
- **Wave 1（CN 核心）**：`CN/nice_servant.json`、`CN/nice_equip.json`、`CN/nice_item.json`、`CN/nice_command_code.json`、`CN/nice_enums.json`。
- **Wave 2（时间差与日服差分，失败自动降级不影响 CN 主流程）**：
  - `CN/nice_war.json`、`CN/nice_shop.json`：提取强化本与灵衣开放时间戳；
  - `JP/nice_servant.json`、`JP/nice_equip.json`：识别日服未实装从者/礼装与日服强化差分；
- **底层 `traitAdd`（`mstSvtIndividuality`）完整合并**：
  - 过滤 `eventId > 0` 的活动临时标签，将 `limitCount = -1` 常驻特性同步合并至基础与全部灵基/灵衣变体（修复暗之高扬斯卡娅、光之高扬斯卡娅、玉藻前、梅柳齐娜、巴格斯特、Kingprotea 等 23 骑兽科从者及德拉科/兽埃列什基伽勒/术呆/玛修等特性），并将 `limitCount >= 0` 按灵基/灵衣精确映射。
- **单技能多段充能精准累加 & 灵基切换技能识别**：
  - `extract_skill_self_np` 按目标分组（`self_max + party_max`）累加自充与群充/单充，避免互斥分支重复累加；
  - 区分 `strengthStatus == 0 && condQuestId == 0` 的灵基切换技能（奥尔加玛丽、托勒密、梅柳齐娜、玛修）与真正的强化本技能，防止误标「已强化 / 强化前 / 强化后」。
- **国服预载时间差治理**：未到开放时间的强化本标记为 `cn_upcoming`，未开放预载灵衣在国服当前特性中严格剥离 `hasCostume`。

### 3.3 本地离线图片缓存协议与安全隔离迁移 (`img_cache.rs`)
- 前端通过 `resolveFgoImageUrl()` 将 Atlas 图片地址改写为 `http://fgoimg.localhost/<type>/<path>`。
- 默认存放于 `%APPDATA%/com.fgo.bond.tool/img_cache/`；在资源中心指定自定义目录时自动落入专用子目录 `<目标目录>/fgo_img_cache/` 并维护写入清单 `.fgo_cache_manifest.txt`，清空与跨盘符迁移均严格限于托管文件，绝不误删用户同目录内的其他文档或文件（且拒绝父子目录重叠与下载中并发迁移）。

### 3.4 多账号隔离与脱敏原始抓包导出 (`parser.rs` & `db.rs`)
- **多账号边界**：按 `friendCode`（兜底 `userId` / 御主名）自动分账存储；每个账号独立拥有账号数据、脱敏原始抓包、最近 3 份快照、自定义配队方案、当前配队草稿与隐藏从者列表；图鉴数据、图片缓存目录、应用设置与常用礼装池（仅存礼装 ID 书签，实际等级/白值按账号隔离）全局共享。
- **单事务绑定与导出一致性**：全量导入、增量同步、账号切换与快照恢复均在单个 SQLite 事务内原子更新 `payload + raw_packet + raw_packet_meta`（恢复无原始包的旧快照时主动清空导出缓存）；`merge_raw_ac_incremental` 区分整表快照表与实体增量表，确保局部 `cache.replaced.userItem`、空礼物箱 `userPresentBox: []` 与附加技能平行数组升级均与解析结果 100% 一致。

---

## 4. 核心算法与交互设计

### 4.1 1:1 游戏内精确羁绊与冠位 Cost 计算
在 `src/utils/bondCalc.ts` 中实现，与游戏内结算结果保持完全一致：

$$\text{step}_1 = \lfloor \text{baseBond} \times (1 + \text{frontBonus}) + 10^{-9} \rfloor$$

$$\text{finalBond} = \lfloor \text{step}_1 \times \text{innerMultiplier} + 10^{-9} \rfloor + \lfloor \text{flatBonus} + 10^{-9} \rfloor$$

- **助战位从者隔离**：支持把从者拖入助战位（允许与己方重复，如双拐），助战从者不计入己方 Cost、不计入 15 绊人数统计，也不参与己方防溢出与收菜估算。
- **冠位 Cost 规则**：冠位从者第 1 张自选礼装正常计入 Cost；第 2 张自选礼装与专属 10 绊礼装均按 **0 Cost** 计算。

### 4.2 三层自定义指针拖拽 (`dragContext.tsx` & `TeamDrawer.tsx`)
在 `tauri.conf.json` 设置 `"dragDropEnabled": false`，基于 `pointerdown` / `pointermove` / `pointerup` + `document.elementsFromPoint` 实现 6px 阈值拖拽与分层命中：
- **从者行（`team-servant`）**：仅互换 `svtId`，礼装、冠位状态（`isGrand`）、专属 10 绊礼装与助战身份全部留在原槽位不动；
- **礼装格（`team-ce`）**：仅互换礼装（禁止助战礼装与己方礼装互拖）；
- **卡片顶栏/空白（`team-slot`）**：整列卡片互换；
- **从者列表/图鉴（`servant-from-pool`）**：可直接拖入配队栏任意槽位（含助战位）。

---

## 5. 托盘轻量模式、内置只读抓包与 ADB 自动化

### 5.1 系统托盘与真·轻量模式 (`tray.rs`)
- 启用 Tauri v2 `tray-icon` 特性，窗口关闭行为支持 `exit` / `tray` / `lightweight` 三档持久化；
- 进入轻量模式时保存窗口几何信息并**销毁 `main` WebView2 窗口**（`RunEvent::ExitRequested` 在 `!is_exiting` 时调用 `api.prevent_exit()`），同时清空 `master_cache`、执行 SQLite `PRAGMA shrink_memory` 并调用 Win32 `SetProcessWorkingSetSize` 主动修剪进程工作集；
- 点击托盘图标后从配置重建隐藏窗口并在首次绘制时平滑恢复，代理与目录监控全程不中断；仅在「完全退出」时执行幂等的 `shutdown_on_exit` 停止代理并恢复 ADB 直连。

### 5.2 只读 MITM 代理 (`proxy.rs`)
- **精准主机白名单**：仅对 FGO 游戏接口主机（`gameinfo*.biligame.net`、`*bili-fate*.bilibiligame.net`、`*game-box-api*.biligame.com`、`game.fate-go.jp`、`game.fate-go.us`）做 TLS 解密与旁路读取，其余流量纯 TCP 透传；
- **长挂加固**：按域名缓存签发的 `ServerConfig`、连接超时 15s / 空闲超时 120s、Keep-Alive 持久化读取缓冲、RFC 9112 Chunked 解码，以及 `spawn_blocking` 异步后台解析，保障长期挂机实时同步不阻塞游戏网络。

### 5.3 ADB 自动化与残留代理自愈 (`adb.rs` & `lib.rs`)
- 自动发现常见模拟器与 USB 设备，支持 Android 14/15 Conscrypt APEX 系统证书推送；
- 托管的设备代理记录持久化在 SQLite `managed_adb_proxies` 中：若上次因 `Ctrl+C` 或异常崩溃未正常清理，下次软件启动时自动在后台将其恢复直连；同时在同步弹窗提供 `adb_force_clear_proxy` 一键强制清除残留代理救援入口。

---

## 6. 隐私与安全边界
- **不存储会话凭证**：`parser.rs` 仅提取游戏展示与统计字段，完全丢弃 `usk`、`sign`、`accessToken` 等登录凭证；
- **纯本地存储**：账号数据、自建编队、设置与图片缓存均保存在用户本地 `%APPDATA%` 目录下，不向任何第三方服务器上传个人数据；
- **只读原则**：内置代理对所有请求与响应均原样透传，不做任何字段修改或重放。

---

## 7. 构建与发布说明

```bash
# 1. 运行 Rust 后端单元测试与全目标检查
cd src-tauri && cargo test && cargo check --all-targets

# 2. 运行前端单元测试与 TypeScript 检查 / 生产构建
cd .. && npm test && npm run build

# 3. 编译单文件独立 Windows .exe（无需安装器）
npm run tauri build -- --no-bundle
```

产物位于 `src-tauri/target/release/fgo-bond-tool.exe`；本地发布交付统一命名为 `E:\FGO御主工具箱\FGO御主工具箱.exe`（不附加版本号后缀），GitHub Release 附件统一使用纯英文命名 `FGO-Master-Toolkit_v<version>.exe`（避免 GitHub 服务端过滤中文字符）。

### 发布流程备忘
1. 完成前后端单测与 `npm run tauri build` 编译，将产物复制为 `E:\FGO御主工具箱\FGO御主工具箱.exe`；
2. 提交代码并打版本标签（如 `git tag -a v0.8.3 -m "v0.8.3"`），执行 `git push origin main && git push origin v0.8.3`；
3. 本机未安装 `gh` CLI 时，可直接通过内置浏览器打开 `https://github.com/kmc130908/fgo-master-toolkit/releases/new?tag=v0.8.3` 填写更新日志、上传 `FGO-Master-Toolkit_v0.8.3.exe` 并发布正式 Release；
4. 通过内置浏览器打开百度网盘目录 `全部文件 / Vibe / FGO御主工具箱-新`，上传中文命名版本包 `FGO御主工具箱_v<version>.exe`（如 `FGO御主工具箱_v0.8.3.exe`）完成同步。
