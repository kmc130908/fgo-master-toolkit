# FGO 御主工具箱 — 技术架构文档

本文档记录 **FGO 御主工具箱（v0.7.3）** 的系统架构、模块职责、数据解析规范、本地图片缓存协议、内置只读代理机制与核心算法实现，便于后续维护与二次开发。

---

## 1. 系统总览

项目采用 **Tauri v2** 桌面架构：Rust 后端负责高性能数据包解码、SQLite 持久化、图鉴聚合、本地离线图片缓存协议（`fgoimg://`）、文件系统监控、ADB 自动化与只读 HTTPS MITM 代理；React + TypeScript 前端负责低延迟筛选、从者/礼装图鉴、羁绊实时计算、自定义拖拽交互与轻量合成层动效。

```mermaid
flowchart TB
    subgraph Frontend["前端渲染层 (React 18 + TypeScript + Tailwind v4)"]
        App["App.tsx (主状态/筛选/路由/滚动恢复)"]
        SFS["ServantFilterSidebar.tsx (可折叠左侧筛选栏)"]
        SC["ServantCard.tsx (极简/详细/表格)"]
        SCP["ServantCodexPage.tsx + ServantDetailPanel.tsx (从者图鉴/形态切换/详表)"]
        CC["CeCodexPage.tsx (礼装图鉴/效果筛选/活动&经验&情人节盘点)"]
        TD["TeamDrawer.tsx (冻结配队/冠位双礼装/活动加成/换位)"]
        IS["InventoryStatsPage.tsx (仓库/保管室/礼物箱/材料统计)"]
        RC["ResourceCenterModal.tsx (离线图鉴与图片资源下载中心)"]
        DC["dragContext.tsx (自定义指针拖拽)"]
        BC["bondCalc.ts + fgoAliases.ts + imageUrl.ts"]
    end

    subgraph IPC["Tauri v2 IPC & Custom Protocol"]
        CMD["Commands (lib.rs)"]
        PROTO["fgoimg:// 本地图片缓存协议 (img_cache.rs)"]
        EVT["Events: account-updated / proxy-captured / proxy-logs / offline-download-progress"]
    end

    subgraph Backend["Rust 后端 (src-tauri/src)"]
        Parser["parser.rs (ac.php URL+Base64 解码、附加技能与礼装练度)"]
        Master["master.rs (Atlas CN 图鉴聚合、多形态/灵衣与特攻提取)"]
        ImgCache["img_cache.rs (优先日服无和谐立绘/头像本地磁盘缓存)"]
        DB["db.rs (SQLite 持久化)"]
        Proxy["proxy.rs (只读 HTTPS MITM 代理)"]
        ADB["adb.rs (模拟器发现/代理开关/Android 15 系统证书)"]
        Watch["watcher.rs (Reqable 目录监听)"]
    end

    subgraph External["外部输入与数据源"]
        Atlas["Atlas Academy CN / JP 静态资源"]
        Game["FGO 客户端 (模拟器 / 同 Wi-Fi 手机)"]
        LocalDB["AppData SQLite + master_cn_v10.json + img_cache/"]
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
| `src/lib.rs` | Tauri 入口、全局 `AppState` 管理、全部 `#[tauri::command]` 注册、`fgoimg` 自定义协议注册、窗口尺寸记忆与退出时自动清理 ADB 代理 |
| `src/models.rs` | 前后端共享数据结构（`ParsedAccount`、`OwnedServant` 含 `append_skill_lvs`、`MasterData`、`ServantFormProfile`、`CeHolding` 含 `best_*`、`MasterEquip` 含 `base_detail`、`AppSettings` 含持久化关卡 `last_quest_bond`/`last_quest_label`、`CustomTeam` 等），均启用 `#[serde(rename_all = "camelCase")]` 与向后兼容 `#[serde(default)]` |
| `src/parser.rs` | `ac.php` 登录包解码（支持直出 JSON 与 URL-encoded Base64 JSON），提取御主信息、从者、附加技能 A1–A5 等级、羁绊记录、编队、冠位、通关记录、礼装持仓及最高等级副本实时 ATK/HP、种火/芙芙、道具、礼物箱、从者硬币与指令纹章 |
| `src/master.rs` | 并发拉取 Atlas Academy CN 全量从者、礼装、道具、指令纹章及枚举表；注入特性译名、国服和谐名原名表与关卡索引；过滤 `collectionNo == 0` 战斗变身幽灵条目并合并多形态（杰基尔↔海德、苍崎青子↔超级青子、玛修三灵衣、托勒密、妖兰等）；提取宝具多形态 `npForms`、特攻、常态与阶段分支自充、礼装未满破/满破多规则与关卡范围；修正英灵肖像（含 `9401060` 达赖斯三世）全队 `+50` 固定羁绊；配合 SQLite 版本化详情表原子写入缓存 `master_cn_v10.json` |
| `src/img_cache.rs` | 本地磁盘图片缓存引擎：通过 `fgoimg://` 协议透明服务前端图片请求，优先拉取日服（JP）无和谐立绘/头像并自动回退国服（CN），支持并发批量预下载与进度事件推送（`img-prefetch-progress`） |
| `src/db.rs` | `rusqlite`（bundled）本地数据库，管理 `kv_store`（最新账号、应用设置、常用礼装池）、`custom_teams`（手动方案）与 `import_history` |
| `src/proxy.rs` | 只读 HTTPS/HTTP 旁路代理：动态签发 CA 与站点证书，仅对 4 组 Bilibili/FGO 登录主机做 TLS 解密与 `ac.php` 响应嗅探，其余域名全走透明 TCP 隧道 |
| `src/adb.rs` | 自动发现本机模拟器（MuMu 12/15、雷电、夜神、蓝叠、逍遥）与 USB 设备；支持一键设置/清除 `global http_proxy`；计算 OpenSSL `-subject_hash_old` 并将根证书推送至 Android 14/15 Conscrypt APEX 与 `/system/etc/security/cacerts/` |
| `src/watcher.rs` | 基于 `notify` 监听 Reqable / MuMu 共享目录，发现新的 `ac.php` 文件自动解析并推送 `account-updated` 事件 |
| `data/quests_cn.json` | 内嵌的 541 个国服当前有效关卡精确羁绊表（含 `isRepeatable` 标记，体积约 130 KB） |
| `data/trait_names.json` | FGO 特性英文键到中文显示名映射表 |
| `data/svt_true_names.json` | 国服和谐从者 ID 到原名映射表 |

### 2.2 前端 (`src/`)

| 路径 | 职责说明 |
|---|---|
| `src/App.tsx` | 顶栏四分页导航（从者羁绊 / 从者图鉴 / 礼装图鉴 / 资产统计）、主题切换、选定关卡持久化与单次羁绊自动联动均绊、多维度筛选与排序引擎、右侧详情滑出抽屉与严格滚动位置恢复 |
| `src/types.ts` | 与 Rust `models.rs` 1:1 对应的 TypeScript 类型定义 |
| `src/index.css` | 双主题 CSS 变量与纯合成层轻量过渡动效（`.anim-page-enter`、`.anim-drawer-right`、`.anim-modal-pop`、`.anim-backdrop`、`.anim-soft-fade`） |
| `src/utils/bondCalc.ts` | 从者数据聚合（`enrichServants`）、1:1 精确游戏羁绊与冠位 Cost 计算（`evaluateTeamBond` / `calcExactGameBondPoints`）、宝具形态筛选、纪念礼装折叠、兽/反兽职阶归一化 |
| `src/utils/fgoAliases.ts` | FGO 国服高频黑话与别名词典（支持从者如 C呆/狂呆/杀狐/奥伯龙/水伊吹，礼装如 黑杯/宝石翁/午餐/午茶/肖像 等双向模糊搜索） |
| `src/utils/imageUrl.ts` | 将远程 Atlas 图片 URL 映射为 `fgoimg://` 本地缓存协议地址，消除反复联网延迟 |
| `src/utils/dragContext.tsx` | 自定义指针事件拖拽上下文（`AppDragProvider`），绕过 Tauri WebView2 原生文件拖放限制，支持悬浮预览与助战礼装防误拖校验 |
| `src/utils/useSmoothScroll.ts` | 轻量平滑滚轮滚动钩子 |
| `src/components/ServantFilterSidebar.tsx` | 统一 Lucide 图标风格的可折叠左侧筛选栏（羁绊状态 / 20% 特性礼装 / 职阶&星级 / 挂件增伤 / 宝具筛选 / 宝具特攻 / 自定义特性） |
| `src/components/ServantCard.tsx` | 从者展示组件（极简头像墙 / 紧凑详细卡 / 表格行）：显示宝具等级、色卡/目标类型、20% 礼装缩略图条，点卡片看详情、点 `+` 按钮入队 |
| `src/components/ServantCodexPage.tsx` | 全量从者图鉴页（左侧可折叠列表 + 右侧详情面板），支持真名/国服名/黑话/编号检索与持有状态筛选 |
| `src/components/ServantDetailPanel.tsx` | 从者全量详情面板：无和谐立绘/灵衣切换（带骨架占位防模糊闪屏）、多形态/灵衣技能宝具切换、宝具倍率/OC 表、主动技能与附加技能 A1–A5 当前等级表 |
| `src/components/CeCodexPage.tsx` | 统一「礼装图鉴」页（合并原礼装筛选与礼装盘点）：左侧可折叠效果筛选与模式切换（全量/常用池/活动礼装/经验礼装/情人节礼装），卡片紧凑显示 ATK/HP 与个人最高练度，详情弹窗分栏对比未满破与满破效果及实时 ATK/HP |
| `src/components/TeamDrawer.tsx` | 顶部吸顶冻结配队栏、6 槽位拖拽换位、单张礼装独立卸载（`×`）、冠位双礼装（第二张与 10 绊礼装 0 Cost）、当期活动加成选择器、手动方案与 `userDeck` 隔离面板 |
| `src/components/QuestPickerModal.tsx` | 固定高度关卡选择器：一次性关卡开关 + 同关卡多档位折叠与行内切换 |
| `src/components/CePickerModal.tsx` | 固定高度配队槽位礼装选择器（常用池 / 常驻羁绊 / 活动限定 / 全部，支持黑话搜索） |
| `src/components/ResourceCenterModal.tsx` | 离线资源中心：一键刷新图鉴数据、批量离线预下载全部从者头像/满破立绘与礼装图标，实时展示缓存体积与下载进度 |
| `src/components/InventoryStatsPage.tsx` | 全量资产统计页（仓库 / 灵基保管室 / 礼物箱单列统计、材料图标库存、从者硬币、指令纹章） |
| `src/components/FilterStepper.tsx` | 统一的「备选至少命中 − K +」高辨识度步进器组件 |
| `src/components/ImportModal.tsx` | 三合一数据导入中心（手动导入 / 目录监控 / 内置只读抓包 + ADB 面板） |
| `src/components/FgoIcons.tsx` | 游戏内官方职阶图标与 Buff 图标组件（资源位于 `public/fgo-icons/`） |

---

## 3. 数据解析与存储规范

### 3.1 `ac.php` 登录包结构与资产 ID 分类
FGO 登录响应（`ac.php?_key=toplogin` 或 `login`）主体为 URL-encoded Base64 JSON，核心数据位于 `cache.replaced`：

- **非全量包过滤**：增量包（如 `_key=home`）不含完整从者与图鉴记录，`parser.rs` 强制校验 `owned_servants` 与 `bond_records` 均非空，避免覆盖已有完整数据。
- **ID 区间分类规则**（同时适用于 `userSvt` 普通仓库、`userSvtStorage` 灵基保管室、`userPresentBox` 礼物箱 `giftType=1`）：
  - `< 9,000,000`：**从者**（含所有 Extra 职阶与兽/反兽）
  - `9,500,000 ~ 9,599,999`：**HP 芙芙**（`(id / 100) % 10` 为星级：`3`=银+50、`4`=金+20、`5`=金+100）
  - `9,600,000 ~ 9,699,999`：**ATK 芙芙**（星级编码同上）
  - `9,700,000 ~ 9,799,999`：**种火**（`(id / 100) % 10` 为星级 `1~5`，`(id / 1000) % 100` 为职阶：`01~07` 对应七职阶，`70` 为全职阶）
  - `9,300,000+ / 9,400,000+ / 9,800,000+ / 90,086,xxx`：**概念礼装**（`98xxxxx` 为经验/情人节礼装，`90086xxx` 为简中周年纪念礼装；`limitCount >= 4` 判定满破；同时记录每个礼装 ID 最高等级副本的 `bestLv`、`bestLimitCount`、`bestAtk`、`bestHp`）
- **其他独立表**：
  - `userSvtCollection`：精确羁绊点数 `friendship`、等级 `friendshipRank`、梦火数 `friendshipExceedCount`
  - `userSvtAppendPassiveSkill` / `userSvtAppendPassive`（及 `userSvt` 内联回退字段）：提取每个从者附加技能 A1–A5 当前等级（`appendSkillLvs`）
  - `userItem` & `userPresentBox (giftType=2)`：材料、技能石、棋子、苹果、梦火、圣杯、结晶等
  - `userGame`：`qp`、`stone`、`freeStone`、`chargeStone`、`mana`（绿方块）、`rarePri`（金方块）
  - `userSvtCoin` / `userCommandCode`：从者硬币与指令纹章
  - `userSvtGrand` / `userDeck` / `userQuest`：冠位从者、游戏内编队与已通关关卡

### 3.2 图鉴数据聚合 (`master.rs`, `master_cn_v10.json`)
首次启动或手动刷新时，并发拉取 Atlas Academy CN 静态导出文件并配合 SQLite 版本化详情表原子提交紧凑缓存 `master_cn_v10.json`：
1. `export/CN/nice_servant.json` — 从者基础信息、特性、全量技能/宝具/被动/附加技能倍率表、多形态 `npForms`、特攻与自充幅度、多形态/灵衣档案 `forms`（跳过 `collectionNo == 0` 战斗变身独立条目，并将海德 `600710` / 超级青子 `2501500` 归并为主从者形态页签）、`valentineEquip` 反向映射、`extraPassive` 活动羁绊加成。
2. `export/CN/nice_equip.json` — 全量礼装基础/满级 ATK 与 HP、官方 `flag`、**未满破效果 `baseDetail` 与最大解放效果 `detail`**、20% 特性条件组与 `AddCount` 固定加成（并修正英灵肖像 `9401060` 在源数据中 `funcTargetType = "self"` 的特例为全队生效）。
3. `export/CN/nice_item.json` — 材料与道具中文名、图标 URL、稀有度底色与自动分类。
4. `export/CN/nice_command_code.json` — 指令纹章中文名、星级与图标。
5. `export/CN/nice_enums.json` — 特性与状态枚举补充映射。

### 3.3 本地离线图片缓存协议 (`img_cache.rs`)
- 前端通过 `resolveCachedImageUrl()` 将 Atlas 图片地址改写为 `http://fgoimg.localhost/<type>/<path>`（Windows WebView2 自定义协议映射）。
- Rust 拦截请求后先查本地 `%APPDATA%/.../img_cache/` 磁盘缓存，命中即毫秒级直出；未命中则优先尝试拉取 **JP 无和谐源**（`static.atlasacademy.io/JP/...`），404 时自动回退 **CN 源**，落盘后返回并设置强缓存头。
- `ResourceCenterModal` 支持按需一键批量预下载全部从者头像、满破卡面与礼装图标，彻底脱离反复联网依赖。

---

## 4. 核心算法与交互设计

### 4.1 1:1 游戏内精确羁绊与冠位 Cost 计算
在 `src/utils/bondCalc.ts` 中实现，与游戏内结算结果保持完全一致：

$$\text{step}_1 = \lfloor \text{baseBond} \times (1 + \text{frontBonus}) + 10^{-9} \rfloor$$

$$\text{finalBond} = \lfloor \text{step}_1 \times \text{innerMultiplier} + 10^{-9} \rfloor + \lfloor \text{flatBonus} + 10^{-9} \rfloor$$

其中：
- `frontBonus` = 前排位置 `+0.20` + 前排有助战从者 `+0.04`
- `innerMultiplier` = `1 + 通用礼装% + 助战礼装% + 命中的特性礼装% + 15绊光环(0.25×人数) + 全局活动% + 技能/活动光环% + 个人手动/活动自动%`
- `flatBonus` = 固定羁绊礼装（如英灵肖像 `+50`，全队生效）
- 满上限（`capped`）或 15 绊（`max15`）从者单次有效收益记为 `0`，不计入防溢出均绊。
- **冠位 Cost 规则**：冠位从者的第 1 张自选礼装正常计入 Cost；第 2 张自选礼装与专属 10 绊礼装均按 **0 Cost** 计算。
- **选定关卡持久化与单次羁绊自动联动**：选定关卡后通过防抖写入 `AppSettings` 持久化；侧栏「单次羁绊」默认自动同步当前编队的人均羁绊（无己方有效从者时回退为选定关卡基础羁绊），手动编辑则切换为手动模式。

### 4.2 宝具形态与「🔒 必选 + 备选至少命中 K 项」筛选模型
- **按真实形态判定宝具**：多形态从者（如妖精骑士兰斯洛特：1/2 破蓝单体 + 3 破红群体）将每个真实宝具形态存入 `npForms`，筛「色卡 + 目标类型」时要求**同一形态**同时命中，避免跨形态误匹配。
- **组合筛选模型**：在 20% 特性礼装、挂件增伤、礼装效果三处统一采用「必选集（AND）+ 备选池至少命中 K 项（`hits >= min(K, optional.length)`）」判定模型。

### 4.3 多档位关卡自动合并 (`QuestPickerModal.tsx`)
按关卡命名模式提取 `(groupKey, baseName, tierLabel)`：
- 冠位戴冠战：剥离末尾罗马数字 `Ⅰ~Ⅹ`
- 终章追忆战：剥离末尾希腊字母 `α~θ`
- 日常周回：剥离 `极级 / 超级 / 上级 / 中级 / 初级`
- 奥尔加玛丽关卡：剥离 `·非常认真 / ·稍稍认真`

每组默认按基础羁绊降序取最高档展示，组内通过行内胶囊按钮原地切换档位。

### 4.4 自定义指针事件拖拽与滚动位置恢复
- **自定义拖拽 (`dragContext.tsx`)**：在 `tauri.conf.json` 设置 `"dragDropEnabled": false`，基于 `pointerdown` / `pointermove` / `pointerup` + `document.elementsFromPoint` 实现 6px 阈值拖拽、悬浮预览卡与助战礼装双向防误拖。
- **严格滚动位置恢复**：切入/退出详情抽屉或跨分页跳转返回时，基于快照恢复原有容器滚动偏移量，不回跳顶部。

---

## 5. 内置只读抓包与 ADB 自动化

### 5.1 只读 MITM 代理 (`proxy.rs`)
- **精准主机白名单**：仅对以下 FGO 游戏接口主机做 TLS 解密与响应旁路读取，其他一切流量（含 Bilibili 统计上报 `line1-log.biligame.net` 与第三方应用）全部走透明 TCP 隧道：
  - `gameinfo*.biligame.net`
  - `*bili-fate*.bilibiligame.net`
  - `*game-box-api*.biligame.com`
  - `game.fate-go.jp` / `game.fate-go.us`
- **协议兼容性处理**：
  - 针对 Unity 客户端发送的 `Expect: 100-continue`，代理立即响应 `HTTP/1.1 100 Continue` 并剥离请求头后转发，避免 50 秒连接超时死锁；
  - 支持 `gzip` / `deflate` 解压与 `chunked` 传输解码；
  - 局域网 IP 选择自动排除 `198.18.0.0/15` 等 TUN 虚拟网卡地址。

### 5.2 Android 14 / 15 系统证书推送 (`adb.rs`)
- 自动扫描常见模拟器安装路径与系统 `PATH` 中的 `adb.exe`；
- 在 Rust 内使用 `x509-parser` + `md-5` 直接计算 OpenSSL `-subject_hash_old` 生成 `<8hex>.0` 证书文件名（无需用户本机安装 OpenSSL）；
- 兼容 Android 14/15（如 MuMu 15 SDK 35）：执行 `adb root` 后同时推送至 `/apex/com.android.conscrypt/cacerts/` 与 `/system/etc/security/cacerts/` 并设置权限 `644` 与 SELinux 上下文；
- 点击停止代理、确认捕获完成或关闭软件窗口（`WindowEvent::CloseRequested`）时，自动清除设备 `global http_proxy`，防止模拟器断网。

---

## 6. 隐私与安全边界
- **不存储会话凭证**：`parser.rs` 仅提取游戏展示与统计字段，完全丢弃 `usk`、`sign`、`accessToken` 等登录凭证；
- **纯本地存储**：账号数据、自建编队、设置与图片缓存均保存在用户本地 `%APPDATA%` 目录下，不向任何第三方服务器上传个人数据；
- **只读原则**：内置代理对所有请求与响应均原样透传，不做任何字段修改或重放。

---

## 7. 构建与发布说明

```bash
# 1. 运行 Rust 后端单元测试
cd src-tauri && cargo test

# 2. 运行前端单元测试与 TypeScript 检查 / 生产构建
cd .. && npm test && npm run build

# 3. 编译单文件独立 Windows .exe（无需安装器）
npm run tauri build -- --no-bundle
```

产物位于 `src-tauri/target/release/fgo-bond-tool.exe`，可直接重命名分发（如 `release/FGO御主工具箱_v0.7.1.exe`）。
