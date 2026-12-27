import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  Feather,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  Minimize2,
  Power,
  RefreshCw,
  Sparkles,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  ImageCacheStats,
  MasterData,
  OfflineDownloadProgress,
  UpdateCheckResult,
  UpdateDownloadProgress,
} from "../types";
import { formatBytes } from "../utils/imageUrl";
import { CloseBehavior } from "./LightweightButton";

const GITHUB_RELEASES_URL =
  "https://github.com/kmc130908/fgo-master-toolkit/releases";

interface ResourceCenterModalProps {
  isOpen: boolean;
  onClose: () => void;
  master: MasterData | null;
  masterLoading: boolean;
  onRefreshMaster: () => void;
  updateInfo: UpdateCheckResult | null;
  onUpdateInfoChange: (info: UpdateCheckResult | null) => void;
}

export const ResourceCenterModal: React.FC<ResourceCenterModalProps> = ({
  isOpen,
  onClose,
  master,
  masterLoading,
  onRefreshMaster,
  updateInfo,
  onUpdateInfoChange,
}) => {
  const [stats, setStats] = useState<ImageCacheStats>({
    cachedFiles: 0,
    totalBytes: 0,
  });
  const [progress, setProgress] = useState<OfflineDownloadProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [updateDl, setUpdateDl] = useState<UpdateDownloadProgress | null>(null);

  const [closeBehavior, setCloseBehavior] = useState<CloseBehavior>("exit");
  const [savingCloseBehavior, setSavingCloseBehavior] = useState(false);
  const [closeBehaviorError, setCloseBehaviorError] = useState<string | null>(
    null
  );

  const loadStats = async () => {
    try {
      const [st, pr, dlPr, cachedUpd, cb] = await Promise.all([
        invoke<ImageCacheStats>("get_image_cache_stats"),
        invoke<OfflineDownloadProgress>("get_offline_download_progress"),
        invoke<UpdateDownloadProgress>("get_app_update_download_progress"),
        invoke<UpdateCheckResult | null>("get_cached_app_update"),
        invoke<CloseBehavior>("get_close_behavior").catch(
          () => "exit" as CloseBehavior
        ),
      ]);
      setStats(st);
      if (pr.total > 0) setProgress(pr);
      if (dlPr.running || dlPr.finished || dlPr.error) setUpdateDl(dlPr);
      if (cachedUpd && !updateInfo) onUpdateInfoChange(cachedUpd);
      if (cb === "exit" || cb === "tray" || cb === "lightweight") {
        setCloseBehavior(cb);
      }
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setUpdateError(null);
    setCloseBehaviorError(null);
    loadStats();
    const unlistenImg = listen<OfflineDownloadProgress>(
      "offline-download-progress",
      (ev) => {
        setProgress(ev.payload);
        if (!ev.payload.running) {
          invoke<ImageCacheStats>("get_image_cache_stats")
            .then(setStats)
            .catch(() => {});
        }
      }
    );
    const unlistenUpd = listen<UpdateDownloadProgress>(
      "update-download-progress",
      (ev) => {
        setUpdateDl(ev.payload);
      }
    );
    return () => {
      unlistenImg.then((fn) => fn());
      unlistenUpd.then((fn) => fn());
    };
  }, [isOpen]);

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setUpdateError(null);
    try {
      const res = await invoke<UpdateCheckResult | null>("check_app_update", {
        silent: false,
      });
      if (res) onUpdateInfoChange(res);
    } catch (e) {
      setUpdateError(String(e));
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleStartAppDownload = async () => {
    if (!updateInfo?.assetUrl || !updateInfo?.assetName) return;
    setUpdateError(null);
    try {
      const init = await invoke<UpdateDownloadProgress>(
        "start_app_update_download",
        {
          assetUrl: updateInfo.assetUrl,
          assetName: updateInfo.assetName,
          expectedSize: updateInfo.assetSize,
        }
      );
      setUpdateDl(init);
    } catch (e) {
      setUpdateError(String(e));
    }
  };

  const handleCancelAppDownload = async () => {
    try {
      const p = await invoke<UpdateDownloadProgress>("cancel_app_update_download");
      setUpdateDl(p);
    } catch (e) {
      console.error(e);
    }
  };

  const handleOpenReleaseUrl = async (url?: string) => {
    try {
      await invoke("open_github_release_url", {
        url: url || updateInfo?.releaseUrl || GITHUB_RELEASES_URL,
      });
    } catch (e) {
      setUpdateError(String(e));
    }
  };

  const handleRevealFile = async (path: string) => {
    try {
      await invoke("reveal_downloaded_file", { path });
    } catch (e) {
      setUpdateError(String(e));
    }
  };

  if (!isOpen) return null;

  const startDownload = async (scope: string) => {
    setErrorMsg(null);
    try {
      const init = await invoke<OfflineDownloadProgress>(
        "start_offline_download",
        { scope }
      );
      setProgress(init);
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const handleCancel = async () => {
    try {
      const p = await invoke<OfflineDownloadProgress>(
        "cancel_offline_download"
      );
      setProgress(p);
    } catch (e) {
      console.error(e);
    }
  };

  const handleClearCache = async () => {
    try {
      const st = await invoke<ImageCacheStats>("clear_image_cache");
      setStats(st);
      setProgress(null);
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const handleChangeCloseBehavior = async (next: CloseBehavior) => {
    if (savingCloseBehavior) return;
    setSavingCloseBehavior(true);
    setCloseBehaviorError(null);
    try {
      const saved = await invoke<CloseBehavior>("set_close_behavior", {
        behavior: next,
      });
      setCloseBehavior(saved);
    } catch (e) {
      setCloseBehaviorError(String(e));
    } finally {
      setSavingCloseBehavior(false);
    }
  };

  const pct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.done / progress.total) * 100))
      : 0;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4 anim-backdrop"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-2xl chaldea-panel shadow-2xl overflow-hidden flex flex-col anim-modal-pop"
      >
        <div className="px-5 py-3.5 border-b chaldea-divider flex items-center justify-between">
          <div
            className="flex items-center gap-2 text-sm font-bold"
            style={{ color: "var(--accent-gold)" }}
          >
            <HardDrive className="w-4 h-4" />
            离线资源与更新中心
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-[var(--bg-subtle)] cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs overflow-y-auto max-h-[80vh]">
          {/* 0. App Version & GitHub Releases Update Checker (Plan B) */}
          <div
            className="rounded-xl border p-3.5 space-y-2.5"
            style={{
              background: "var(--bg-control)",
              borderColor: updateInfo?.hasUpdate
                ? "var(--accent-gold-border)"
                : "var(--border-subtle)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Sparkles
                  className="w-4 h-4 shrink-0"
                  style={{ color: "var(--accent-gold)" }}
                />
                <div className="min-w-0">
                  <div
                    className="font-semibold flex items-center gap-1.5 flex-wrap"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <span>软件版本与 GitHub 更新</span>
                    <span
                      className="px-1.5 py-0 rounded text-[10px] font-semibold"
                      style={{
                        background: "var(--bg-card)",
                        color: "var(--accent-gold)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      v{updateInfo?.currentVersion || "0.8.0"}
                    </span>
                    {updateInfo?.hasUpdate && (
                      <span
                        className="px-1.5 py-0 rounded text-[10px] font-bold"
                        style={{
                          background: "var(--status-safe-bg)",
                          color: "var(--status-safe)",
                          border: "1px solid var(--status-safe)",
                        }}
                      >
                        发现新版 v{updateInfo.latestVersion}
                      </span>
                    )}
                  </div>
                  <div
                    className="text-[11px] mt-0.5 truncate"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {updateInfo
                      ? `${updateInfo.statusNote || (updateInfo.hasUpdate ? "发现新版本" : "已是最新版本")} · 上次检查 ${updateInfo.checkedAt}`
                      : "来自 GitHub Releases（启动静默检查，每日至多 1 次）"}
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={checkingUpdate}
                onClick={handleCheckUpdate}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold shrink-0 disabled:opacity-50 cursor-pointer"
                style={{
                  background: "var(--accent-gold-bg)",
                  color: "var(--accent-gold)",
                  border: "1px solid var(--accent-gold-border)",
                }}
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${checkingUpdate ? "animate-spin" : ""}`}
                />
                {checkingUpdate ? "检查中..." : "检查更新"}
              </button>
            </div>

            {updateInfo?.hasUpdate && (
              <div
                className="rounded-lg p-2.5 border space-y-2"
                style={{
                  background: "var(--bg-card)",
                  borderColor: "var(--accent-gold-border)",
                }}
              >
                {updateInfo.releaseNotes && (
                  <div
                    className="text-[11px] leading-relaxed whitespace-pre-wrap max-h-24 overflow-y-auto pr-1"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {updateInfo.releaseNotes}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  {updateInfo.assetUrl && updateInfo.assetName && !updateDl?.running && !updateDl?.finished && (
                    <button
                      type="button"
                      onClick={handleStartAppDownload}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold cursor-pointer"
                      style={{
                        background: "var(--accent-gold)",
                        color: "var(--accent-gold-ink)",
                      }}
                    >
                      <Download className="w-3.5 h-3.5" />
                      直接下载新版
                      {updateInfo.assetSize
                        ? ` (${formatBytes(updateInfo.assetSize)})`
                        : ""}
                    </button>
                  )}
                  {updateDl?.finished && updateDl.savedPath && (
                    <button
                      type="button"
                      onClick={() => handleRevealFile(updateDl.savedPath!)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold cursor-pointer"
                      style={{
                        background: "var(--status-safe)",
                        color: "#fff",
                      }}
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      已下载，打开所在文件夹
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleOpenReleaseUrl(updateInfo.releaseUrl)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border font-medium cursor-pointer"
                    style={{
                      background: "var(--bg-control)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    在浏览器打开 Release
                  </button>
                </div>

                {updateDl && (updateDl.running || updateDl.finished || updateDl.error || updateDl.cancelled) && (
                  <div className="space-y-1 pt-1">
                    {updateDl.running && (
                      <>
                        <div className="flex items-center justify-between text-[11px] tabular-nums">
                          <span style={{ color: "var(--accent-gold)" }}>
                            正在下载 {updateDl.fileName} ...{" "}
                            {updateDl.totalBytes > 0
                              ? `${Math.min(
                                  100,
                                  Math.round(
                                    (updateDl.downloadedBytes / updateDl.totalBytes) * 100
                                  )
                                )}%`
                              : formatBytes(updateDl.downloadedBytes)}
                          </span>
                          <button
                            type="button"
                            onClick={handleCancelAppDownload}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] cursor-pointer"
                            style={{
                              background: "var(--status-danger-bg)",
                              borderColor: "var(--status-danger)",
                              color: "var(--status-danger)",
                            }}
                          >
                            <Square className="w-2.5 h-2.5" />
                            取消
                          </button>
                        </div>
                        <div
                          className="w-full h-1.5 rounded-full overflow-hidden"
                          style={{ background: "var(--bg-control)" }}
                        >
                          <div
                            className="h-full transition-all duration-150"
                            style={{
                              width: `${
                                updateDl.totalBytes > 0
                                  ? Math.min(
                                      100,
                                      Math.round(
                                        (updateDl.downloadedBytes / updateDl.totalBytes) * 100
                                      )
                                    )
                                  : 100
                              }%`,
                              background: "var(--accent-gold)",
                            }}
                          />
                        </div>
                      </>
                    )}
                    {updateDl.finished && updateDl.savedPath && (
                      <div
                        className="text-[11px] break-all"
                        style={{ color: "var(--status-safe)" }}
                      >
                        下载完成：{updateDl.savedPath}（关闭当前窗口后直接运行新版即可）
                      </div>
                    )}
                    {updateDl.cancelled && (
                      <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                        已取消下载
                      </div>
                    )}
                    {updateDl.error && (
                      <div className="text-[11px]" style={{ color: "var(--status-danger)" }}>
                        {updateDl.error}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {updateError && (
              <div
                className="flex flex-wrap items-center justify-between gap-2 text-[11px] rounded-lg p-2 border"
                style={{
                  background: "var(--status-danger-bg)",
                  borderColor: "var(--status-danger)",
                  color: "var(--status-danger)",
                }}
              >
                <span className="break-all">{updateError}</span>
                <button
                  type="button"
                  onClick={() => handleOpenReleaseUrl(GITHUB_RELEASES_URL)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border shrink-0 cursor-pointer"
                  style={{
                    background: "var(--bg-card)",
                    borderColor: "var(--status-danger)",
                    color: "var(--status-danger)",
                  }}
                >
                  <ExternalLink className="w-3 h-3" />
                  手动打开 Releases
                </button>
              </div>
            )}
          </div>

          {/* 1. Master Data Section */}
          <div
            className="rounded-xl border p-3.5 space-y-2.5"
            style={{
              background: "var(--bg-control)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Database
                  className="w-4 h-4"
                  style={{ color: "var(--accent-cyan)" }}
                />
                <div>
                  <div
                    className="font-semibold"
                    style={{ color: "var(--text-primary)" }}
                  >
                    国服基础图鉴数据（技能 / 宝具 / 形态 / 礼装）
                  </div>
                  <div
                    className="text-[11px] mt-0.5"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {master
                      ? `已缓存 ${master.servants.length} 位从者 · ${master.equips.length} 张礼装 · 上次更新 ${master.updatedAt}`
                      : "尚未同步基础数据"}
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={masterLoading}
                onClick={onRefreshMaster}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold shrink-0 disabled:opacity-50 cursor-pointer"
                style={{
                  background: "var(--accent-cyan-bg)",
                  color: "var(--accent-cyan)",
                  border: "1px solid var(--accent-cyan-border)",
                }}
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${masterLoading ? "animate-spin" : ""}`}
                />
                {masterLoading ? "同步中..." : "更新图鉴数据"}
              </button>
            </div>
          </div>

          {/* 2. Local Disk Image Cache Section */}
          <div
            className="rounded-xl border p-3.5 space-y-3"
            style={{
              background: "var(--bg-control)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ImageIcon
                  className="w-4 h-4"
                  style={{ color: "var(--accent-gold)" }}
                />
                <div>
                  <div
                    className="font-semibold"
                    style={{ color: "var(--text-primary)" }}
                  >
                    本地无和谐图片磁盘缓存（优先 JP 原版，自动回退 CN）
                  </div>
                  <div
                    className="text-[11px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    已本地永久缓存{" "}
                    <strong style={{ color: "var(--accent-gold)" }}>
                      {stats.cachedFiles.toLocaleString()}
                    </strong>{" "}
                    张图片 · 占用{" "}
                    <strong style={{ color: "var(--text-primary)" }}>
                      {formatBytes(stats.totalBytes)}
                    </strong>
                    （已缓存图片 0ms 离线秒开，支持断点续传）
                  </div>
                </div>
              </div>
              {stats.cachedFiles > 0 && !progress?.running && (
                <button
                  type="button"
                  onClick={handleClearCache}
                  title="清空本地图片缓存目录"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] shrink-0 cursor-pointer hover:bg-[var(--status-danger-bg)]"
                  style={{
                    borderColor: "var(--border-subtle)",
                    color: "var(--status-danger)",
                  }}
                >
                  <Trash2 className="w-3 h-3" />
                  清空
                </button>
              )}
            </div>

            {/* Download Scope Buttons */}
            <div className="grid grid-cols-2 gap-2">
              {[
                {
                  scope: "faces",
                  title: "基础头像与技能图标包",
                  desc: "全从者/礼装头像 + 技能/材料/纹章图标（推荐，列表秒开）",
                },
                {
                  scope: "portraits_max",
                  title: "全从者满破无和谐立绘",
                  desc: "所有从者满破大卡面，打开图鉴零等待",
                },
                {
                  scope: "portraits_all",
                  title: "全从者 1~4 破 + 灵衣立绘",
                  desc: "完整切换全部突破阶段与灵衣卡面",
                },
                {
                  scope: "all",
                  title: "全部离线资源（含礼装大图）",
                  desc: "一次性全量离线化，断网也能完整浏览",
                },
              ].map((item) => (
                <button
                  key={item.scope}
                  type="button"
                  disabled={progress?.running || !master}
                  onClick={() => startDownload(item.scope)}
                  className="text-left rounded-xl p-2.5 border transition-colors hover:border-[var(--accent-gold-border)] disabled:opacity-50 cursor-pointer"
                  style={{
                    background: "var(--bg-card)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div
                    className="font-semibold flex items-center gap-1.5"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <Download
                      className="w-3.5 h-3.5 shrink-0"
                      style={{ color: "var(--accent-gold)" }}
                    />
                    {item.title}
                  </div>
                  <div
                    className="text-[10px] mt-1 leading-snug"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {item.desc}
                  </div>
                </button>
              ))}
            </div>

            {/* Live Progress Bar */}
            {progress && progress.total > 0 && (
              <div
                className="rounded-lg p-2.5 border space-y-1.5"
                style={{
                  background: "var(--bg-card)",
                  borderColor: progress.running
                    ? "var(--accent-gold-border)"
                    : "var(--border-subtle)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="font-semibold flex items-center gap-1.5"
                    style={{
                      color: progress.finished
                        ? "var(--status-safe)"
                        : "var(--accent-gold)",
                    }}
                  >
                    {progress.finished && <CheckCircle2 className="w-3.5 h-3.5" />}
                    {progress.running
                      ? `正在后台下载（12 并发）... ${pct}%`
                      : progress.cancelled
                      ? "已暂停下载（下次点击自动续传）"
                      : "离线资源下载完成！"}
                  </span>
                  {progress.running && (
                    <button
                      type="button"
                      onClick={handleCancel}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] cursor-pointer"
                      style={{
                        background: "var(--status-danger-bg)",
                        borderColor: "var(--status-danger)",
                        color: "var(--status-danger)",
                      }}
                    >
                      <Square className="w-2.5 h-2.5" />
                      停止
                    </button>
                  )}
                </div>

                <div
                  className="w-full h-2 rounded-full overflow-hidden"
                  style={{ background: "var(--bg-control)" }}
                >
                  <div
                    className="h-full transition-all duration-200"
                    style={{
                      width: `${pct}%`,
                      background: progress.finished
                        ? "var(--status-safe)"
                        : "var(--accent-gold)",
                    }}
                  />
                </div>

                <div
                  className="flex flex-wrap items-center gap-3 text-[11px] tabular-nums"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span>
                    进度 {progress.done} / {progress.total}
                  </span>
                  <span style={{ color: "var(--status-safe)" }}>
                    新下载 {progress.downloaded}
                  </span>
                  <span style={{ color: "var(--accent-cyan)" }}>
                    已缓存跳过 {progress.skipped}
                  </span>
                  {progress.failed > 0 && (
                    <span style={{ color: "var(--status-warn)" }}>
                      跳过缺失 {progress.failed}
                    </span>
                  )}
                </div>
              </div>
            )}

            {errorMsg && (
              <div
                className="text-xs rounded-lg p-2 border"
                style={{
                  background: "var(--status-danger-bg)",
                  borderColor: "var(--status-danger)",
                  color: "var(--status-danger)",
                }}
              >
                {errorMsg}
              </div>
            )}
          </div>

          {/* 3. Background Residency & Window Close Behavior */}
          <div
            className="rounded-xl border p-3.5 space-y-3"
            style={{
              background: "var(--bg-control)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Feather
                className="w-4 h-4 shrink-0"
                style={{ color: "var(--accent-cyan)" }}
              />
              <div className="min-w-0">
                <div
                  className="font-semibold"
                  style={{ color: "var(--text-primary)" }}
                >
                  后台驻留与关闭窗口行为
                </div>
                <div
                  className="text-[11px] mt-0.5"
                  style={{ color: "var(--text-muted)" }}
                >
                  设置点击窗口右上角「×」时的默认动作
                </div>
              </div>
            </div>

            <div
              role="radiogroup"
              aria-label="关闭窗口行为"
              className="grid grid-cols-1 sm:grid-cols-3 gap-2"
            >
              {(
                [
                  {
                    value: "exit" as CloseBehavior,
                    title: "直接退出",
                    desc: "自动停代理并恢复直连",
                    Icon: Power,
                  },
                  {
                    value: "tray" as CloseBehavior,
                    title: "最小化到托盘",
                    desc: "热保留界面，瞬开",
                    Icon: Minimize2,
                  },
                  {
                    value: "lightweight" as CloseBehavior,
                    title: "轻量模式",
                    desc: "销毁界面释放 WebView2 内存，后台继续抓包",
                    Icon: Feather,
                  },
                ] as const
              ).map(({ value, title, desc, Icon }) => {
                const selected = closeBehavior === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={savingCloseBehavior}
                    onClick={() => handleChangeCloseBehavior(value)}
                    className="text-left rounded-xl p-2.5 border transition-colors cursor-pointer disabled:opacity-60"
                    style={
                      selected
                        ? {
                            background: "var(--accent-gold-bg)",
                            borderColor: "var(--accent-gold-border)",
                          }
                        : {
                            background: "var(--bg-card)",
                            borderColor: "var(--border-subtle)",
                          }
                    }
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        className="font-semibold flex items-center gap-1.5"
                        style={{
                          color: selected
                            ? "var(--accent-gold)"
                            : "var(--text-primary)",
                        }}
                      >
                        <Icon className="w-3.5 h-3.5 shrink-0" />
                        {title}
                      </span>
                      <span
                        className="w-3.5 h-3.5 rounded-full border flex items-center justify-center shrink-0"
                        style={{
                          borderColor: selected
                            ? "var(--accent-gold)"
                            : "var(--border-strong)",
                        }}
                      >
                        {selected && (
                          <span
                            className="w-2 h-2 rounded-full"
                            style={{ background: "var(--accent-gold)" }}
                          />
                        )}
                      </span>
                    </div>
                    <div
                      className="text-[10px] mt-1 leading-snug"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {desc}
                    </div>
                  </button>
                );
              })}
            </div>

            {closeBehaviorError && (
              <div
                className="text-xs rounded-lg p-2 border"
                style={{
                  background: "var(--status-danger-bg)",
                  borderColor: "var(--status-danger)",
                  color: "var(--status-danger)",
                }}
              >
                {closeBehaviorError}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
