# v0.7.3 阻断修复与边界加固（已完成）

> **状态**：[CODE_REVIEW_v0.7.2.md](./CODE_REVIEW_v0.7.2.md) 全部 12 项发现（含 1 项阻断发布、2 项高优、7 项中优、2 项低优）及文档/锁文件同步均已修复并通过前后端单测与生产构建验证。

---

## 阻断发布与高优先级修复
- **R01 最大化后重启主窗口一直隐藏**（`lib.rs`）：
  - 统一 `reveal_main_window` 函数供前端首帧通知与 1.5s 兜底共用，通过 `run_on_main_thread` 严格串行在主 UI 线程按需调用 `maximize()`、无条件显式调用 `show()`，仅在 `is_visible()` 确认为真后才标记完成并调用 `set_focus()`，彻底解决 Windows Tao 0.38 最大化窗口一直隐藏的问题，同时保留零白屏、零默认大小闪动体验。
- **R02 跨进程 ADB 代理持久化与安全核验恢复**（`adb.rs` / `lib.rs` / `ImportModal.tsx`）：
  - 将受控设备记录 `ManagedAdbProxyEntry { serial, original_proxy, applied_proxy }` 持久化至 SQLite `kv_store`，重启后自动重载，未恢复设备仍可重试；
  - 恢复前先核验设备当前代理是否仍为本工具写入的 `applied_proxy`，若用户已手动修改则跳过覆写并清理记录；未执行任何恢复操作时不再清空未解决告警。
- **R03 旧方案唯一礼装上限与满破库存审计**（`bondCalc.ts` / `TeamDrawer.tsx`）：
  - `evaluateTeamBond` 统一审计自有槽（优先保留有从者的槽位，排除助战）的礼装总数与满破库存；旧方案中超出唯一/持有上限的重复礼装保留展示并标「重复·超上限未计入」，结算不再重复叠加；
  - 手动切换超出仓库满破库存时明确标出「模拟满破」并在配队栏提供「按库存修正」一键还原，同时支持 `strictInventoryMlb` 严格库存模式。

## 中优先级修复
- **R04 助战换位礼装优先级修正**（`bondCalc.ts` / `TeamDrawer.tsx`）：
  - 抽出 `reconcileOwnSlotsAfterSupportChange`，优先保留原有已占自有从者槽位的礼装，空的前助战槽绝不挤掉后排自有从者的礼装，且由助战转回自有的礼装自动按实际自有满破库存重算突破状态。
- **R05 快照恢复不再误触抓包成功提示**（`proxy.rs` / `App.tsx`）：
  - 新增专用 `proxy-captured` 事件仅在实时抓包成功时触发停代理提示；恢复历史快照（包括 `proxy` 来源）仅发送 `account-updated`，不弹抓包提示、不停代理。
- **R06 图鉴更新版本化原子提交**（`db.rs` / `master.rs` / `lib.rs` / `ServantDetailPanel.tsx`）：
  - 新增 `servant_details_versioned (revision, svt_id, payload)` 表与 `commit_master_update`：先在独立 revision 下暂存新详情 -> 原子写入 `master_cn_v10.json` -> 两边均成功后才切换生效版本号并清理旧版本；JSON 写入失败时丢弃暂存数据，旧摘要、旧版本与旧详情 100% 完好；`get_servant_detail` 强制按调用方传入的 `revision` 查询。
- **R07 活动礼装关卡作用范围隔离**（`master.rs` / `bondCalc.ts` / `QuestPickerModal.tsx` / `TeamDrawer.tsx` / `App.tsx`）：
  - 规则新增 `quest_scope`（识别主线/团体战限定礼装如「越过大洪水」「空荡庭园」等 6 张礼装）；持久化并传递 `questId` 与 `questCategory`，已选常驻非活动关卡自动排除活动限定加成，并在配队栏提供一键切换「活动自由本 / 主线·团体战」模拟场景。
- **R08 从者别名表与匹配规则校准**（`fgoAliases.ts`）：
  - 修正安徒生（`500500`）与童谣（`500400`）错配；将“杀狐/暗狐”移出高扬斯卡娅通用名称规则（仅归属各自 ID）；移除 `matchesServantSearch` 中的反向包含 `q.includes(a)`，消除“黑贞德”误命中白贞的问题。
- **R09 目录监控真实运行态与一键重试**（`watcher.rs` / `lib.rs` / `ImportModal.tsx`）：
  - 新增 `get_watcher_status` 与 `retry_watch_dir`，区分“已勾选”与“实际运行中”，启动因目录缺失失败时界面明确展示原因并提供一键重试，切换失败自动回滚展示原目录。
- **R10 原子字段级设置合并**（`db.rs` / `lib.rs` / `App.tsx` / `ImportModal.tsx`）：
  - 新增 `update_settings_atomic` 与 `patch_settings`，主题、代理端口、监听目录、选关与窗口尺寸均按字段在单事务内合并更新，互不覆盖；选关立即落盘、输入框失焦与关窗前即时 flush。

## 低优先级与维护项
- **R11 礼装槽位标签与实际结算统一**（`bondCalc.ts` / `TeamDrawer.tsx`）：
  - `evaluateTeamBond` 直接输出每个槽位礼装的 `ceEvaluations`，自有午茶显示 `+5%`、助战禁用礼装显示 `[助战无效]`、未满破特性礼装及形态提示均使用实际结算百分比。
- **R12 20% 特性礼装角标按单形态最大值统计**（`bondCalc.ts` / `App.tsx` / `ServantCard.tsx`）：
  - 新增 `computeMaxSingleStageCeCount`，角标以同一形态最多同时触发张数为准（美游 `×3/4`、Ｕ－奥尔加玛丽 `×4/5`），并在悬停提示中同时说明可选种类与单形态上限。
- **文档与锁文件同步**：更新 [TECHNICAL.md](./TECHNICAL.md) 至 v0.7.3 / `master_cn_v10.json`，同步 `package-lock.json` 根包名与版本至 `fgo-master-toolkit@0.7.3`。
