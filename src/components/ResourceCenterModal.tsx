import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import pkg from "../../package.json";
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
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  ImageCacheMigrateProgress,
  ImageCacheStats,
  ImagePackImportProgress,
  ImagePackImportResult,
  MasterData,
  OfflineDownloadProgress,
  UpdateCheckResult,
  UpdateDownloadProgress,
} from "../types";
import { formatBytes } from "../utils/imageUrl";
import {
  CloseBehavior,
  readCachedCloseBehavior,
  writeCachedCloseBehavior,
} from "./LightweightButton";

const GITHUB_RELEASES_URL =
  "https://github.com/kmc130908/fgo-master-toolkit/releases";

interface ResourceCenterModalProps {
  isOpen: boolean;
  onClose: () => void;
  master: MasterData | null;
  masterLoading: boolean;
  masterError?: string | null;
  onRefreshMaster: () => void;
  updateInfo: UpdateCheckResult | null;
  onUpdateInfoChange: (info: UpdateCheckResult | null) => void;
}

export const ResourceCenterModal: React.FC<ResourceCenterModalProps> = ({
  isOpen,
  onClose,
  master,
  masterLoading,
  masterError,
  onRefreshMaster,
  updateInfo,
  onUpdateInfoChange,
}) => {
  const [stats, setStats] = useState<ImageCacheStats>({
    cachedFiles: 0,
    totalBytes: 0,
    cacheDir: "",
    isDefaultDir: true,
  });
  const [progress, setProgress] = useState<OfflineDownloadProgress | null>(null);
  const [migrateProg, setMigrateProg] =
    useState<ImageCacheMigrateProgress | null>(null);
  const [migrateNotice, setMigrateNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [importingImagePack, setImportingImagePack] = useState(false);
  const [imagePackProg, setImagePackProg] =
    useState<ImagePackImportProgress | null>(null);
  const [imagePackNotice, setImagePackNotice] = useState<string | null>(null);

  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [updateDl, setUpdateDl] = useState<UpdateDownloadProgress | null>(null);

  const [closeBehavior, setCloseBehavior] = useState<CloseBehavior | null>(() =>
    readCachedCloseBehavior()
  );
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
          () => null as CloseBehavior | null
        ),
      ]);
      setStats(st);
      if (pr.total > 0) setProgress(pr);
      if (dlPr.running || dlPr.finished || dlPr.error) setUpdateDl(dlPr);
      if (cachedUpd && !updateInfo) onUpdateInfoChange(cachedUpd);
      if (cb === "exit" || cb === "tray" || cb === "lightweight") {
        setCloseBehavior(cb);
        writeCachedCloseBehavior(cb);
      }
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setUpdateError(null);
    setCloseBehaviorError(null);
    setMigrateNotice(null);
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
    const unlistenMig = listen<ImageCacheMigrateProgress>(
      "img-cache-migrate-progress",
      (ev) => {
        setMigrateProg(ev.payload);
      }
    );
    const unlistenImagePack = listen<ImagePackImportProgress>(
      "image-pack-import-progress",
      (ev) => {
        setImagePackProg(ev.payload);
      }
    );
    return () => {
      unlistenImg.then((fn) => fn());
      unlistenUpd.then((fn) => fn());
      unlistenMig.then((fn) => fn());
      unlistenImagePack.then((fn) => fn());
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
      setErrorMsg(null);
      setMigrateNotice(null);
      const st = await invoke<ImageCacheStats>("clear_image_cache");
      setStats(st);
      setProgress(null);
    } catch (e) {
      setErrorMsg(String(e));
    }
  };

  const handleChangeCacheDir = async () => {
    if (progress?.running || migrateProg?.running) return;
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "选择图片离线缓存存放文件夹（旧缓存将自动安全迁移）",
        defaultPath: stats.cacheDir || undefined,
      });
      if (!selected || Array.isArray(selected)) return;
      setErrorMsg(null);
      setMigrateNotice(null);
      setMigrateProg({
        running: true,
        done: 0,
        total: stats.cachedFiles,
        finished: false,
        error: null,
        newDir: selected,
      });
      const st = await invoke<ImageCacheStats>("change_image_cache_dir", {
        newDir: selected,
      });
      setStats(st);
      setMigrateProg(null);
      setMigrateNotice(
        `缓存目录已切换并迁移完成：${st.cacheDir || selected}（共 ${st.cachedFiles.toLocaleString()} 张，无需重启）`
      );
    } catch (e) {
      setMigrateProg(null);
      setErrorMsg(String(e));
    }
  };

  const handleResetCacheDir = async () => {
    if (progress?.running || migrateProg?.running) return;
    try {
      setErrorMsg(null);
      setMigrateNotice(null);
      setMigrateProg({
        running: true,
        done: 0,
        total: stats.cachedFiles,
        finished: false,
        error: null,
        newDir: "默认目录",
      });
      const st = await invoke<ImageCacheStats>("reset_image_cache_dir");
      setStats(st);
      setMigrateProg(null);
      setMigrateNotice(
        `已恢复默认缓存目录并迁移完成：${st.cacheDir || ""}（共 ${st.cachedFiles.toLocaleString()} 张）`
      );
    } catch (e) {
      setMigrateProg(null);
      setErrorMsg(String(e));
    }
  };

  const handleOpenCacheDir = async () => {
    try {
      await invoke("open_image_cache_dir");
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
      writeCachedCloseBehavior(saved);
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
                      v{updateInfo?.currentVersion || pkg.version}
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
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 min-w-0">
                <Database
                  className="w-4 h-4 shrink-0"
                  style={{ color: "var(--accent-cyan)" }}
                />
                <div className="min-w-0">
                  <div
                    className="font-semibold flex items-center gap-1.5 flex-wrap"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <span>国 / 日服基础图鉴数据（技能 / 宝具 / 形态 / 礼装）</span>
                    {master?.hasJpData && (
                      <span
                        className="px-1.5 py-0 rounded text-[10px] font-semibold"
                        style={{
                          background: "var(--status-safe-bg)",
                          color: "var(--status-safe)",
                          border: "1px solid var(--status-safe)",
                        }}
                      >
                        含日服未来视
                      </span>
                    )}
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
                {masterLoading ? "同步中..." : "在线更新图鉴"}
              </button>
            </div>

            {masterError && (
              <div
                className="text-[11px] rounded-lg px-2.5 py-1.5 border break-all"
                style={{
                  background: "var(--status-danger-bg)",
                  borderColor: "var(--status-danger)",
                  color: "var(--status-danger)",
                }}
              >
                {masterError}
              </div>
            )}
          </div>

          {/* 2. Local Disk Image Cache Section */}
          <div
            className="rounded-xl border p-3.5 space-y-3"
            style={{
              background: "var(--bg-control)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 min-w-0">
                <ImageIcon
                  className="w-4 h-4 shrink-0"
                  style={{ color: "var(--accent-gold)" }}
                />
                <div className="min-w-0">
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
                    （已缓存图片 0ms 离线秒开，支持增量合并与断点续传）
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={
                    importingImagePack ||
                    progress?.running ||
                    migrateProg?.running
                  }
                  onClick={async () => {
                    setErrorMsg(null);
                    setImagePackNotice(null);
                    try {
                      const selected = await open({
                        title: "选择离线图片压缩包（.zip，可多次叠加导入）",
                        multiple: false,
                        filters: [
                          {
                            name: "离线图片压缩包",
                            extensions: ["zip"],
                          },
                        ],
                      });
                      if (!selected || typeof selected !== "string") return;
                      setImportingImagePack(true);
                      setImagePackProg(null);
                      const res = await invoke<ImagePackImportResult>(
                        "import_offline_image_pack",
                        { zipPath: selected }
                      );
                      setImagePackNotice(
                        `图片包导入完成：新增 ${res.imported.toLocaleString()} 张（${formatBytes(res.importedBytes)}），跳过已有 ${res.skipped.toLocaleString()} 张；当前共缓存 ${res.totalCachedFiles.toLocaleString()} 张（若当前列表仍有裂图，切换页面或重开软件即可显示）`
                      );
                      await loadStats();
                    } catch (e) {
                      setErrorMsg(String(e));
                    } finally {
                      setImportingImagePack(false);
                      setImagePackProg(null);
                    }
                  }}
                  title="导入网盘下载的离线图片包（.zip），自动与现有缓存增量合并，不覆盖已有正常图片"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium shrink-0 disabled:opacity-50 cursor-pointer"
                  style={{
                    background: "var(--accent-gold-bg)",
                    borderColor: "var(--accent-gold-border)",
                    color: "var(--accent-gold)",
                  }}
                >
                  <Upload className="w-3 h-3" />
                  {importingImagePack ? "导入中..." : "导入图片包 (.zip)"}
                </button>
                {stats.cachedFiles > 0 &&
                  !progress?.running &&
                  !migrateProg?.running &&
                  !importingImagePack && (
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
            </div>

            {importingImagePack && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px] tabular-nums">
                  <span style={{ color: "var(--accent-gold)" }}>
                    正在解压导入离线图片包...{" "}
                    {imagePackProg && imagePackProg.total > 0
                      ? `${imagePackProg.done.toLocaleString()} / ${imagePackProg.total.toLocaleString()} (${Math.min(
                          100,
                          Math.round(
                            (imagePackProg.done / imagePackProg.total) * 100
                          )
                        )}%) · 新增 ${imagePackProg.imported.toLocaleString()} · 跳过 ${imagePackProg.skipped.toLocaleString()}`
                      : "读取压缩包目录中"}
                  </span>
                </div>
                <div
                  className="w-full h-1.5 rounded-full overflow-hidden"
                  style={{ background: "var(--bg-card)" }}
                >
                  <div
                    className="h-full transition-all duration-150"
                    style={{
                      width: `${
                        imagePackProg && imagePackProg.total > 0
                          ? Math.min(
                              100,
                              Math.round(
                                (imagePackProg.done / imagePackProg.total) * 100
                              )
                            )
                          : 15
                      }%`,
                      background: "var(--accent-gold)",
                    }}
                  />
                </div>
              </div>
            )}

            {imagePackNotice && (
              <div
                className="text-[11px] rounded-lg px-2.5 py-1.5 border break-all"
                style={{
                  background: "var(--status-safe-bg)",
                  borderColor: "var(--status-safe)",
                  color: "var(--status-safe)",
                }}
              >
                {imagePackNotice}
              </div>
            )}

            {/* Cache Directory Location & Migration Bar (Desktop only — mobile uses app-private storage automatically) */}
            <div
              className="hidden md:flex rounded-lg border px-2.5 py-2 flex-wrap items-center justify-between gap-2 text-[11px]"
              style={{
                background: "var(--bg-card)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span
                    className="shrink-0 font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    存放位置：
                  </span>
                  <span
                    className="truncate font-mono text-[10px]"
                    style={{ color: "var(--text-primary)" }}
                    title={stats.cacheDir || "默认 AppData 目录"}
                  >
                    {stats.cacheDir || "默认 AppData 目录"}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={
                    progress?.running ||
                    migrateProg?.running ||
                    importingImagePack
                  }
                  onClick={handleChangeCacheDir}
                  title="选择新的图片缓存文件夹，切换后将自动安全迁移现有缓存（支持跨盘符）"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md border font-medium cursor-pointer disabled:opacity-45 hover:border-[var(--accent-gold-border)]"
                  style={{
                    background: "var(--accent-gold-bg)",
                    borderColor: "var(--accent-gold-border)",
                    color: "var(--accent-gold)",
                  }}
                >
                  <FolderOpen className="w-3 h-3" />
                  {migrateProg?.running ? "迁移中..." : "更改位置"}
                </button>
                <button
                  type="button"
                  disabled={migrateProg?.running}
                  onClick={handleOpenCacheDir}
                  title="在资源管理器中打开当前图片缓存目录"
                  className="px-2 py-1 rounded-md border cursor-pointer disabled:opacity-45 hover:bg-[var(--bg-subtle)]"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  打开
                </button>
                {stats.isDefaultDir === false && (
                  <button
                    type="button"
                    disabled={
                      progress?.running ||
                      migrateProg?.running ||
                      importingImagePack
                    }
                    onClick={handleResetCacheDir}
                    title="迁回默认 AppData 目录"
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border cursor-pointer disabled:opacity-45 hover:bg-[var(--bg-subtle)]"
                    style={{
                      background: "var(--bg-control)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <RotateCcw className="w-3 h-3" />
                    恢复默认
                  </button>
                )}
              </div>
            </div>

            {migrateProg?.running && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px] tabular-nums">
                  <span style={{ color: "var(--accent-cyan)" }}>
                    正在安全迁移图片缓存至新目录...{" "}
                    {migrateProg.total > 0
                      ? `${migrateProg.done.toLocaleString()} / ${migrateProg.total.toLocaleString()} (${Math.min(
                          100,
                          Math.round((migrateProg.done / migrateProg.total) * 100)
                        )}%)`
                      : "准备中"}
                  </span>
                </div>
                <div
                  className="w-full h-1.5 rounded-full overflow-hidden"
                  style={{ background: "var(--bg-card)" }}
                >
                  <div
                    className="h-full transition-all duration-150"
                    style={{
                      width: `${
                        migrateProg.total > 0
                          ? Math.min(
                              100,
                              Math.round(
                                (migrateProg.done / migrateProg.total) * 100
                              )
                            )
                          : 100
                      }%`,
                      background: "var(--accent-cyan)",
                    }}
                  />
                </div>
              </div>
            )}

            {migrateNotice && (
              <div
                className="text-[11px] rounded-lg px-2.5 py-1.5 border break-all"
                style={{
                  background: "var(--status-safe-bg)",
                  borderColor: "var(--status-safe)",
                  color: "var(--status-safe)",
                }}
              >
                {migrateNotice}
              </div>
            )}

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
                  title: "全部离线资源（含礼装/纹章大图）",
                  desc: "一次性全量离线化（已缓存在本地的会自动跳过），断网也能完整浏览",
                },
              ].map((item) => (
                <button
                  key={item.scope}
                  type="button"
                  disabled={
                    progress?.running ||
                    migrateProg?.running ||
                    importingImagePack ||
                    !master
                  }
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

          {/* 3. Background Residency & Window Close Behavior (Desktop only) */}
          <div
            className="hidden md:block rounded-xl border p-3.5 space-y-3"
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
