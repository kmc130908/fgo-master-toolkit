# FGO 御主工具箱 — 技术架构文档

本文档记录 **FGO 御主工具箱（v0.8.0）** 的系统架构、模块职责、数据解析规范、本地图片缓存协议、内置只读代理与增量同步机制、托盘轻量模式及核心算法实现，便于后续维护与二次开发。

---

## 1. 系统总览

项目采用 **Tauri v2** 桌面架构：Rust 后端负责高性能数据包解码（全量 + 增量合并）、SQLite 持久化、国/日服图鉴与开放时间戳聚合、本地离线图片缓存协议（`fgoimg://`）、Windows 系统托盘与真轻量模式、文件系统监控、ADB 自动化与只读 HTTPS MITM 代理；React + TypeScript 前端负责低延迟筛选、从者/礼装图鉴、国/日服差分切换、羁绊实时计算、三层自定义拖拽交互与全局缩放。

```mermaid
flowchart TB
    subgraph Frontend["前端渲染层 (React 18 + TypeScript + Tailwind v4)"]
        App["App.tsx (主状态/国日服开关/缩放/路由/增量提示)"]
        SFS["ServantFilterSidebar.tsx (可折叠左侧筛选栏)"]
        SC["ServantCard.tsx (极简/详细/表格 + 从者拖拽)"]
        SCP["ServantCodexPage.tsx + ServantDetailPanel.tsx (网格/分栏图鉴/8维排序/国日服对比)"]
        CC["CeCodexPage.tsx (礼装图鉴/9维排序/当前白值/盘点)"]
        TD["TeamDrawer.tsx (冻结配队/三层拖拽/冠位双礼装并排/草稿持久化)"]
        IS["InventoryStatsPage.tsx (纯国服仓库/保管室/礼物箱/材料统计)"]
        RC["ResourceCenterModal.tsx + LightweightButton.tsx (离线资源/关闭行为/轻量入口)"]
        DC["dragContext.tsx (三层自定义指针拖拽)"]
        BC["bondCalc.ts + uiScale.ts + fgoAliases.ts + imageUrl.ts"]
    end

    subgraph IPC["Tauri v2 IPC & Custom Protocol"]
        CMD["Commands (lib.rs)"]
        PROTO["fgoimg:// 本地图片缓存协议 (img_cache.rs)"]
        EVT["Events: account-updated / proxy-captured / proxy-incremental / proxy-error / proxy-status-changed / proxy-logs / offline-download-progress"]
    end

    subgraph Backend["Rust 后端 (src-tauri/src)"]
        Parser["parser.rs (ac.php 全量解析、100..104 附加技能与增量合并)"]
        Master["master.rs (Atlas CN/JP 双波拉取、预载时间差过滤与差分聚合)"]
        ImgCache["img_cache.rs (优先日服无和谐立绘/头像本地磁盘缓存)"]
        DB["db.rs (SQLite 持久化 + shrink_memory)"]
        Proxy["proxy.rs (0 阻塞后台解析、证书缓存与长挂加固 MITM 代理)"]
        Tray["tray.rs (Windows 系统托盘、销毁 WebView2 轻量模式与工作集修剪)"]
        ADB["adb.rs (模拟器发现/残留代理启动自愈/强制清理/Android 15 系统证书)"]
        Watch["watcher.rs (Reqable 目录监听)"]
    end

    subgraph External["外部输入与数据源"]
        Atlas["Atlas Academy CN / JP 静态资源"]
        Game["FGO 客户端 (模拟器 / 同 Wi-Fi 手机)"]
        LocalDB["AppData SQLite + master_cn_v11.json + img_cache/"]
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
| `src/models.rs` | 前后端共享数据结构（`ParsedAccount`、`OwnedServant`、`MasterData`、`MasterServant` 含 `server_status`/`jp_*` 未来视影子字段、`ServantSkillDetail`/`ServantNpDetail`/`CharaGraphEntry` 含 `availability`/`cond_quest_id`/`open_at`、`CeHolding`、`MasterEquip`、`AppSettings`、`CustomTeam` 等），均启用 `#[serde(rename_all = "camelCase")]` 与向后兼容 `#[serde(default)]` |
| `src/parser.rs` | `ac.php` 登录全量包解析（支持直出 JSON 与 URL-encoded Base64 JSON），准确解析 `userSvtAppendPassiveSkillLv`（平行数组 `appendPassiveSkillNums` / `appendPassiveSkillLvs`）与 `userSvtAppendPassiveSkill.unlockNums` 的 100 起跳槽位（`100..=104` → A1–A5）并兼容 `cache.updated`；同时提供 `merge_ac_incremental` 支持局后增量补丁（`cache.updated` / 局部 `replaced` / `deleted`）实时合并 |
| `src/master.rs` | 采用两波并发 + 指数退避重试拉取 Atlas Academy CN/JP 数据（Wave 1：CN 从者/礼装/道具/纹章/枚举；Wave 2：CN `nice_war.json` 关卡开放时间戳、`nice_shop.json` 灵衣商店时间、JP 从者与礼装）；严格剥离国服未到开放时间的预载强化本与预载灵衣特性（含奥尔加玛丽 `4000100`）；合并日服未实装从者/礼装及日服强化差分；配合 SQLite 版本化详情表原子写入缓存 `master_cn_v11.json` |
| `src/img_cache.rs` | 本地磁盘图片缓存引擎：通过 `fgoimg://` 协议透明服务前端图片请求，优先拉取日服（JP）无和谐立绘/头像并自动回退国服（CN），支持并发批量预下载与进度事件推送 |
| `src/db.rs` | `rusqlite`（bundled）本地数据库，管理 `kv_store`（最新账号、应用设置、关闭行为、常用礼装池）、`custom_teams`、`import_history` 与版本化从者详情表，并提供 `shrink_memory()` |
| `src/proxy.rs` | 只读 HTTPS/HTTP 旁路代理：按域名缓存 TLS 叶子证书、15s 连接超时与 120s 空闲超时、HTTP/1.1 Keep-Alive 余留缓冲与 RFC 9112 Chunked 解析；响应解压/全量或增量解析/写库全部放入 `tokio::task::spawn_blocking`（串行锁保护），对游戏转发 0 阻塞；仅对 FGO 游戏接口域名解密，其余流量纯 TCP 透传 |
| `src/adb.rs` | 自动发现本机模拟器（MuMu 12/15、雷电、夜神、蓝叠、逍遥）与 USB 设备；支持安全托管代理开关、`adb_force_clear_proxy` 强制清除残留代理，以及 Android 14/15 Conscrypt APEX 系统证书推送 |
| `src/watcher.rs` | 基于 `notify` 监听 Reqable / MuMu 共享目录，发现新的 `ac.php` 文件自动解析并推送 `account-updated` 事件 |
| `data/quests_cn.json` | 内嵌的 541 个国服当前有效关卡精确羁绊表（含 `isRepeatable` 标记，体积约 130 KB） |
| `data/trait_names.json` | FGO 特性英文键到中文显示名映射表 |
| `data/svt_true_names.json` | 国服和谐从者 ID 到原名映射表 |
| `data/jp_names.json` | 日服未实装从者及重点 20% 特性礼装中文译名补充映射表 |

### 2.2 前端 (`src/`)

| 路径 | 职责说明 |
|---|---|
| `src/App.tsx` | 顶栏四分页导航（从者羁绊 / 从者图鉴 / 礼装图鉴 / 资产统计）、全局「国服 \| 日服」进度开关（缺日服缓存时点击自动拉取）、`100% / 110% / 120%` 缩放切换、主题切换、`LightweightButton` 挂载、配队草稿自动持久化、`proxy-incremental` / `proxy-error` / `proxy-captured` 双模式处理与严格滚动位置恢复 |
| `src/types.ts` | 与 Rust `models.rs` 1:1 对应的 TypeScript 类型定义（含 `ServerProgressMode`、`ContentAvailability`） |
| `src/index.css` | 双主题 CSS 变量、动态 `--app-header-h` 高度适配与纯合成层轻量过渡动效 |
| `src/utils/uiScale.ts` | 全局界面缩放管理（`100% / 110% / 120%`），通过根 `html { font-size }` 与 CSS 变量缩放（不使用 CSS `zoom`，确保全高分栏与 `elementsFromPoint` 拖拽坐标 100% 精准） |
| `src/utils/bondCalc.ts` | 从者数据聚合（`enrichServants`）、国/日服进度数据投影（`projectServantForProgressMode` / `filterServantsForProgressMode` / `filterEquipsForProgressMode`）、1:1 精确游戏羁绊与冠位 Cost 计算（`evaluateTeamBond`）、助战位 Cost/羁绊隔离、三层拖拽纯函数（`applyServantDropToSlots` / `swapTeamServantsOnly`） |
| `src/utils/fgoAliases.ts` | FGO 国服高频黑话与别名词典（支持从者与礼装双向模糊搜索） |
| `src/utils/imageUrl.ts` | 将远程 Atlas 图片 URL 映射为 `fgoimg://` 本地缓存协议地址 |
| `src/utils/dragContext.tsx` | 三层自定义指针拖拽上下文（`AppDragProvider`），支持 `servant-from-pool`、`team-servant`、`ce-from-pool`、`team-ce`、`team-slot` 五种载荷与分层悬停高亮 |
| `src/utils/useSmoothScroll.ts` | 轻量平滑滚轮滚动钩子 |
| `src/components/ServantFilterSidebar.tsx` | 可折叠左侧筛选栏（羁绊状态 / 20% 特性礼装 / 职阶&星级 / 挂件增伤 / 宝具筛选 / 宝具特攻 / 自定义特性） |
| `src/components/ServantCard.tsx` | 从者展示组件（极简头像墙 / 紧凑详细卡 / 表格行）：支持按住拖拽入队、日服/日服强化徽章展示，点卡片看详情、点 `+` 按钮速加入队 |
| `src/components/ServantCodexPage.tsx` | 全量从者图鉴页：支持「网格总览 ↔ 分栏详情」双视图切换（严格保留网格滚动进度）、8 维升降序排序、从者拖拽入队与「仅看日服/新强化」快捷筛 |
| `src/components/ServantDetailPanel.tsx` | 从者全量详情面板：无和谐立绘/灵衣切换（标示未开放灵衣状态）、多形态切换、国服当前 / 即将开放 / 日服强化对比、结合 `clearedQuestIds` 提示「强化本未通关」、主动技能与附加技能 A1–A5 真实等级表 |
| `src/components/CeCodexPage.tsx` | 统一「礼装图鉴」页：9 维升降序排序、默认隐藏活动限定、列表卡片优先展示个人当前最高练度白值、详情弹窗对比 Lv.1 / 当前最高 / 满级满破三段白值，支持日服未实装筛选 |
| `src/components/TeamDrawer.tsx` | 顶部吸顶冻结配队栏：三层精确拖拽（拖从者行仅换从者且冠位留原槽位、拖礼装换礼装、拖顶栏/空白换整列）、助战位支持双拐与独立清除、槽位标号 `1~6`、合并冠位按钮、冠位双礼装左右并排一行 |
| `src/components/LightweightButton.tsx` | 顶栏 `轻量` 快捷按钮（左键直接进轻量模式销毁 WebView2，右键弹出菜单切换关闭窗口默认行为） |
| `src/components/QuestPickerModal.tsx` | 固定高度关卡选择器：一次性关卡开关 + 同关卡多档位折叠与行内切换 |
| `src/components/CePickerModal.tsx` | 固定高度配队槽位礼装选择器 |
| `src/components/ResourceCenterModal.tsx` | 离线资源与设置中心：刷新图鉴、批量离线预下载图片、GitHub 更新检查与下载、关闭窗口默认行为三选一 |
| `src/components/InventoryStatsPage.tsx` | 全量资产统计页（严格使用纯国服数据，避免日服未来视污染个人资产统计） |
| `src/components/FilterStepper.tsx` | 统一的「备选至少命中 − K +」步进器组件 |
| `src/components/ImportModal.tsx` | 三合一数据导入中心（手动导入 / 目录监控 / 内置只读抓包 + ADB 双模式一键按钮与残留代理救援提示） |
| `src/components/FgoIcons.tsx` | 游戏内官方职阶图标与 Buff 图标组件（资源位于 `public/fgo-icons/`） |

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

### 3.2 图鉴数据聚合与国/日服差分 (`master.rs`, `master_cn_v11.json`)
采用**两波并发 + 指数退避重试**拉取 Atlas Academy CN/JP 导出文件并原子提交缓存 `master_cn_v11.json`：
- **Wave 1（CN 核心）**：`CN/nice_servant.json`、`CN/nice_equip.json`、`CN/nice_item.json`、`CN/nice_command_code.json`、`CN/nice_enums.json`。
- **Wave 2（时间差与日服差分，失败自动降级不影响 CN 主流程）**：
  - `CN/nice_war.json`：提取全部国服强化本 `condQuestId` 的精确 `openedAt` 时间戳及关卡奖励灵衣开放时间；
  - `CN/nice_shop.json`：提取灵衣商店开放权 `openedAt` 时间戳；
  - `JP/nice_servant.json`、`JP/nice_equip.json`：识别日服未实装从者/礼装（`serverStatus = "jp_only"`）与国服已有从者的日服新增技能/宝具/灵衣强化（`availability = "jp_only"`）；
- **国服预载时间差治理**：
  - 若强化本 `condQuestId` 的 `openedAt > now_ts`，标记为 `cn_upcoming` 且不提前计入国服当前生效技能/宝具；
  - 若从者灵衣尚未到开放时间或属于客户端预载但无国服 `hasCostume` 特性（如 `4000100` 奥尔加玛丽终章预载灵衣），在国服当前 `traits` 与 `stageTraits` 中严格剥离 `hasCostume`，仅保留在日服影子字段 `jpTraits` 中。

### 3.3 本地离线图片缓存协议 (`img_cache.rs`)
- 前端通过 `resolveFgoImageUrl()` 将 Atlas 图片地址改写为 `http://fgoimg.localhost/<type>/<path>`。
- Rust 先查本地 `%APPDATA%/.../img_cache/` 磁盘缓存，未命中优先拉取 **JP 无和谐源** 并自动回退 **CN 源**，落盘后返回。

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

产物位于 `src-tauri/target/release/fgo-bond-tool.exe`。
