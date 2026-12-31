import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  FileUp,
  FolderSync,
  Radio,
  X,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Download,
  RefreshCw,
  Copy,
  ChevronDown,
  ChevronRight,
  Smartphone,
  Terminal,
  ShieldCheck,
  RotateCcw,
  Feather,
  Zap,
} from "lucide-react";
import {
  AccountSnapshotSummary,
  AdbCertInstallResult,
  AdbDeviceHealth,
  AdbDiscovery,
  AdbSetProxyResult,
  AppSettings,
  ImportHistoryItem,
  ParsedAccount,
  ProxyStatus,
  RawPacketMeta,
  WatcherStatus,
} from "../types";
import { AppCheckbox } from "./AppCheckbox";

const POST_CAPTURE_MODE_KEY = "fgo-proxy-post-capture-mode";
type PostCaptureMode = "auto_stop" | "keep_live" | "prompt";

function readPostCaptureMode(): PostCaptureMode {
  try {
    const raw = localStorage.getItem(POST_CAPTURE_MODE_KEY);
    if (raw === "auto_stop" || raw === "keep_live" || raw === "prompt") {
      return raw;
    }
  } catch {}
  return "prompt";
}

function writePostCaptureMode(mode: PostCaptureMode) {
  try {
    localStorage.setItem(POST_CAPTURE_MODE_KEY, mode);
  } catch {}
}

function formatFgoPackageLabel(pkg: string): string {
  if (pkg === "com.bilibili.fatego" || pkg === "com.bilibili.fgo") return "国服 FGO";
  if (pkg.startsWith("com.bilibili.fatego.") || pkg.startsWith("com.bilibili.fgo.")) {
    return `国服渠道 FGO (${pkg.split(".").pop()})`;
  }
  if (pkg === "com.aniplex.fategrandorder") return "日服 FGO";
  if (pkg === "com.aniplex.fategrandorder.en") return "美服 FGO";
  if (pkg === "com.komoe.fgomycard" || pkg === "com.xiaomeng.fategrandorder") return "繁中服 FGO";
  return pkg;
}

interface ImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported: (acc: ParsedAccount) => void;
}

export const ImportModal: React.FC<ImportModalProps> = ({
  isOpen,
  onClose,
  onImported,
}) => {
  const [tab, setTab] = useState<"proxy" | "watch" | "manual">("proxy");
  const [pasteText, setPasteText] = useState("");
  const [busy, setBusy] = useState(false);
  const [showManualGuide, setShowManualGuide] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [message, setMessage] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  const [settings, setSettings] = useState<AppSettings>({
    watchDir: "",
    watchEnabled: false,
    proxyPort: 8888,
  });
  const [proxyStatus, setProxyStatus] = useState<ProxyStatus | null>(null);
  const [proxyError, setProxyError] = useState<string | null>(null);
  const [lastIncrementalHint, setLastIncrementalHint] = useState<string | null>(
    null
  );
  const [postCaptureMode, setPostCaptureMode] = useState<PostCaptureMode>(() =>
    readPostCaptureMode()
  );
  const [selectedCaptureMode, setSelectedCaptureMode] = useState<"auto_stop" | "keep_live">(() => {
    const saved = readPostCaptureMode();
    return saved === "keep_live" ? "keep_live" : "auto_stop";
  });
  const [adbInfo, setAdbInfo] = useState<AdbDiscovery | null>(null);
  const [selectedSerial, setSelectedSerial] = useState<string>("");
  const selectedSerialRef = useRef<string>("");
  const healthReqSeqRef = useRef(0);
  const [refreshingAdb, setRefreshingAdb] = useState(false);
  const [deviceHealth, setDeviceHealth] = useState<AdbDeviceHealth | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [pendingFgoRestartPkgs, setPendingFgoRestartPkgs] = useState<string[]>([]);

  useEffect(() => {
    selectedSerialRef.current = selectedSerial;
  }, [selectedSerial]);
  const [history, setHistory] = useState<ImportHistoryItem[]>([]);
  const [snapshots, setSnapshots] = useState<AccountSnapshotSummary[]>([]);
  const [rawPacketMeta, setRawPacketMeta] = useState<RawPacketMeta | null>(null);
  const [watcherStatus, setWatcherStatus] = useState<WatcherStatus>({
    running: false,
    activeDir: null,
    lastError: null,
  });

  const loadState = async () => {
    try {
      const [s, p, h, snaps, ws, rawMeta] = await Promise.all([
        invoke<AppSettings>("get_settings"),
        invoke<ProxyStatus>("get_proxy_status"),
        invoke<ImportHistoryItem[]>("get_import_history"),
        invoke<AccountSnapshotSummary[]>("list_account_snapshots"),
        invoke<WatcherStatus>("get_watcher_status"),
        invoke<RawPacketMeta | null>("get_raw_packet_meta"),
      ]);
      setSettings(s);
      setProxyStatus(p);
      setHistory(h);
      setSnapshots(snaps);
      setWatcherStatus(ws);
      setRawPacketMeta(rawMeta);
      if (p.restoreWarnings && p.restoreWarnings.length > 0) {
        setMessage({
          type: "err",
          text: `上次退出或停止代理时存在未恢复设备：${p.restoreWarnings.join("；")}`,
        });
      }
      // Run ADB discovery independently so opening the modal is instant
      void handleRefreshAdb();
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    }
  };

  const refreshDeviceHealth = async (serial: string) => {
    const reqId = ++healthReqSeqRef.current;
    if (!serial) {
      setDeviceHealth(null);
      setHealthLoading(false);
      return;
    }
    try {
      setHealthLoading(true);
      const health = await invoke<AdbDeviceHealth>("adb_check_device_health", {
        serial,
        customAdb: null,
      });
      // Ignore stale responses if user switched device or triggered a newer check while in-flight
      if (reqId !== healthReqSeqRef.current || selectedSerialRef.current !== serial) {
        return;
      }
      setDeviceHealth(health);
    } catch {
      if (reqId === healthReqSeqRef.current && selectedSerialRef.current === serial) {
        setDeviceHealth(null);
      }
    } finally {
      if (reqId === healthReqSeqRef.current) {
        setHealthLoading(false);
      }
    }
  };

  useEffect(() => {
    if (isOpen) {
      setMessage(null);
      setProxyError(null);
      const savedMode = readPostCaptureMode();
      setPostCaptureMode(savedMode);
      if (savedMode === "auto_stop" || savedMode === "keep_live") {
        setSelectedCaptureMode(savedMode);
      }
      loadState();
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    if (selectedSerial) {
      refreshDeviceHealth(selectedSerial);
    } else {
      setDeviceHealth(null);
    }
  }, [isOpen, selectedSerial]);

  useEffect(() => {
    if (!isOpen) return;
    let disposed = false;

    const unlistenPromises = [
      listen<string[]>("proxy-logs", (ev) => {
        if (disposed) return;
        setProxyStatus((prev) => (prev ? { ...prev, logs: ev.payload } : prev));
      }),
      listen<boolean>("proxy-tls-failed", (ev) => {
        if (disposed) return;
        setProxyStatus((prev) =>
          prev ? { ...prev, tlsHandshakeFailed: ev.payload } : prev
        );
        const curSerial = selectedSerialRef.current;
        if (ev.payload && curSerial) {
          void refreshDeviceHealth(curSerial);
        }
      }),
      listen<ProxyStatus>("proxy-status-changed", (ev) => {
        if (disposed) return;
        setProxyStatus(ev.payload);
        if (!ev.payload.running) {
          setProxyError(null);
        }
        if (ev.payload.restoreWarnings && ev.payload.restoreWarnings.length > 0) {
          setMessage({
            type: "err",
            text: `代理状态更新，部分设备未恢复直连：${ev.payload.restoreWarnings.join("；")}`,
          });
        }
        invoke<AdbDiscovery>("adb_discover", { customAdb: null })
          .then((adb) => {
            if (!disposed) setAdbInfo(adb);
          })
          .catch(() => {});
      }),
      listen<string>("proxy-error", (ev) => {
        if (disposed) return;
        setProxyError(ev.payload);
      }),
      listen<ParsedAccount>("proxy-incremental", (ev) => {
        if (disposed) return;
        setProxyError(null);
        onImported(ev.payload);
        setLastIncrementalHint(
          `最近局后增量同步：御主 ${ev.payload.userInfo.name}（${ev.payload.importedAt}）`
        );
      }),
      listen<{ accountKey: string; masterName: string; importedAt: string }>(
        "proxy-background-incremental",
        (ev) => {
          if (disposed) return;
          setProxyError(null);
          setLastIncrementalHint(
            `后台静默增量同步：御主 ${ev.payload.masterName}（${ev.payload.importedAt}，当前界面未切换）`
          );
        }
      ),
      listen<ParsedAccount>("account-updated", () => {
        if (disposed) return;
        loadState();
      }),
      listen<void>("account-cleared", () => {
        if (disposed) return;
        loadState();
      }),
    ];

    return () => {
      disposed = true;
      for (const p of unlistenPromises) {
        p.then((fn) => fn());
      }
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handlePickFile = async () => {
    try {
      const selected = await open({
        multiple: false,
        title: "选择 FGO 抓包响应文件（ac.php 或 JSON）",
      });
      if (!selected || Array.isArray(selected)) return;
      setBusy(true);
      setMessage(null);
      const acc = await invoke<ParsedAccount>("import_packet_file", {
        path: selected,
      });
      onImported(acc);
      setMessage({
        type: "ok",
        text: `已同步御主 ${acc.userInfo.name}（Lv.${acc.userInfo.lv}），共 ${acc.ownedServants.length} 张从者。`,
      });
      loadState();
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleImportPaste = async () => {
    if (!pasteText.trim()) return;
    try {
      setBusy(true);
      setMessage(null);
      const acc = await invoke<ParsedAccount>("import_packet_text", {
        raw: pasteText,
        label: "手动粘贴",
      });
      onImported(acc);
      setPasteText("");
      setMessage({
        type: "ok",
        text: `解析成功：御主 ${acc.userInfo.name}（Lv.${acc.userInfo.lv}）`,
      });
      loadState();
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handlePickWatchDir = async () => {
    const selected = await open({
      directory: true,
      multiple: false,
      title: "选择 MuMu / Reqable 抓包保存目录",
    });
    if (!selected || Array.isArray(selected)) return;
    const prevSettings = settings;
    try {
      // Patch ONLY watchDir so concurrent quest/theme saves are never overwritten (R10),
      // and only update local state after backend succeeds so failed switch keeps actual path (R09)!
      const updated = await invoke<AppSettings>("patch_settings", {
        patch: { watchDir: selected },
      });
      setSettings(updated);
      const ws = await invoke<WatcherStatus>("get_watcher_status");
      setWatcherStatus(ws);
      setMessage({ type: "ok", text: "监控目录已更新" });
    } catch (e) {
      setSettings(prevSettings);
      const ws = await invoke<WatcherStatus>("get_watcher_status").catch(() => watcherStatus);
      setWatcherStatus(ws);
      setMessage({ type: "err", text: String(e) });
    }
  };

  const handleApplyManualWatchDir = async () => {
    const prevSettings = await invoke<AppSettings>("get_settings").catch(() => settings);
    try {
      const updated = await invoke<AppSettings>("patch_settings", {
        patch: { watchDir: settings.watchDir },
      });
      setSettings(updated);
      const ws = await invoke<WatcherStatus>("get_watcher_status");
      setWatcherStatus(ws);
      setMessage({ type: "ok", text: "监控目录已保存" });
    } catch (e) {
      setSettings(prevSettings);
      const ws = await invoke<WatcherStatus>("get_watcher_status").catch(() => watcherStatus);
      setWatcherStatus(ws);
      setMessage({ type: "err", text: String(e) });
    }
  };

  const handleToggleWatch = async (enabled: boolean) => {
    const prevSettings = settings;
    try {
      const updated = await invoke<AppSettings>("patch_settings", {
        patch: { watchEnabled: enabled, watchDir: settings.watchDir },
      });
      setSettings(updated);
      const ws = await invoke<WatcherStatus>("get_watcher_status");
      setWatcherStatus(ws);
      setMessage({
        type: "ok",
        text: enabled ? "已开启目录自动监控" : "已关闭目录自动监控",
      });
    } catch (e) {
      setSettings(prevSettings);
      const ws = await invoke<WatcherStatus>("get_watcher_status").catch(() => watcherStatus);
      setWatcherStatus(ws);
      setMessage({ type: "err", text: String(e) });
    }
  };

  const handleRetryWatch = async () => {
    try {
      setBusy(true);
      setMessage(null);
      const ws = await invoke<WatcherStatus>("retry_watch_dir");
      setWatcherStatus(ws);
      setMessage({ type: "ok", text: "目录监控已重新启动" });
    } catch (e) {
      const ws = await invoke<WatcherStatus>("get_watcher_status").catch(() => watcherStatus);
      setWatcherStatus(ws);
      setMessage({ type: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleScanNow = async () => {
    try {
      setBusy(true);
      setMessage(null);
      const acc = await invoke<ParsedAccount>("scan_watch_dir_now", {
        overrideDir: settings.watchDir.trim() || null,
      });
      onImported(acc);
      setMessage({
        type: "ok",
        text: `已导入最新抓包（${acc.sourceLabel}）：御主 ${acc.userInfo.name}`,
      });
      loadState();
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleProxyOnly = async () => {
    try {
      setBusy(true);
      setMessage(null);
      setProxyError(null);
      if (proxyStatus?.running) {
        const st = await invoke<ProxyStatus>("stop_proxy");
        setProxyStatus(st);
        if (st.restoreWarnings && st.restoreWarnings.length > 0) {
          setMessage({
            type: "err",
            text: `代理已停止，但部分设备未恢复直连：${st.restoreWarnings.join("；")}`,
          });
        } else {
          setMessage({ type: "ok", text: "代理已停止，设备已恢复直连" });
        }
      } else {
        writePostCaptureMode("prompt");
        setPostCaptureMode("prompt");
        await invoke("patch_settings", { patch: { proxyPort: settings.proxyPort } });
        const st = await invoke<ProxyStatus>("start_proxy", {
          port: settings.proxyPort,
        });
        setProxyStatus(st);
        setMessage({
          type: "ok",
          text: `代理已就绪（${st.lanIp}:${st.port}），抓包完成后将弹窗询问是否保持代理。`,
        });
      }
      handleRefreshAdb();
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handlePickCustomAdb = async () => {
    try {
      const selected = await open({
        multiple: false,
        title: "选择模拟器目录下的 adb.exe（如 MuMu / 雷电安装目录）",
        filters: [{ name: "ADB Executable", extensions: ["exe"] }],
      });
      if (!selected || Array.isArray(selected)) return;
      setBusy(true);
      setMessage(null);
      const updated = await invoke<AppSettings>("patch_settings", {
        patch: { customAdbPath: selected },
      });
      setSettings(updated);
      setMessage({ type: "ok", text: `已指定 ADB 路径：${selected}` });
      await handleRefreshAdb();
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleResetCustomAdb = async () => {
    try {
      setBusy(true);
      setMessage(null);
      const updated = await invoke<AppSettings>("patch_settings", {
        patch: { customAdbPath: "" },
      });
      setSettings(updated);
      setMessage({ type: "ok", text: "已恢复自动检测模拟器 ADB 路径" });
      await handleRefreshAdb();
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleExportCert = async () => {
    try {
      const dest = await save({
        defaultPath: "fgo-bond-tool-ca.crt",
        filters: [{ name: "CA Certificate", extensions: ["crt", "pem"] }],
      });
      if (!dest) return;
      await invoke("export_ca_cert", { destPath: dest });
      setMessage({ type: "ok", text: `证书已导出到：${dest}` });
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    }
  };

  const handleRefreshAdb = async () => {
    if (refreshingAdb) return;
    try {
      setRefreshingAdb(true);
      const adb = await invoke<AdbDiscovery>("adb_discover", {
        customAdb: null,
      });
      setAdbInfo(adb);
      const prevSerial = selectedSerialRef.current;
      let nextSerial = prevSerial;
      if (
        adb.devices.length > 0 &&
        (!nextSerial || !adb.devices.some((d) => d.serial === nextSerial))
      ) {
        nextSerial = adb.devices[0].serial;
        selectedSerialRef.current = nextSerial;
        setSelectedSerial(nextSerial);
      } else if (adb.devices.length === 0) {
        nextSerial = "";
        selectedSerialRef.current = "";
        setSelectedSerial("");
        setDeviceHealth(null);
        return;
      }
      // If serial changed, the [isOpen, selectedSerial] effect triggers health check once;
      // only invoke directly here when serial stayed identical (explicit refresh).
      if (nextSerial && nextSerial === prevSerial) {
        await refreshDeviceHealth(nextSerial);
      }
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    } finally {
      setRefreshingAdb(false);
    }
  };

  const handleSelectCaptureMode = (mode: "auto_stop" | "keep_live") => {
    setSelectedCaptureMode(mode);
    // If proxy is already active on this device, apply the post-capture behavior immediately
    if (proxyStatus?.running && proxyStatus.managedDevices?.includes(selectedSerial)) {
      writePostCaptureMode(mode);
      setPostCaptureMode(mode);
    }
  };

  const handleAdbEnableProxy = async (mode: "auto_stop" | "keep_live") => {
    if (!selectedSerial) return;
    try {
      setBusy(true);
      setMessage(null);
      setProxyError(null);
      setPendingFgoRestartPkgs([]);
      writePostCaptureMode(mode);
      setPostCaptureMode(mode);
      setSelectedCaptureMode(mode);
      let st = proxyStatus;
      if (!st?.running) {
        await invoke("patch_settings", { patch: { proxyPort: settings.proxyPort } });
        st = await invoke<ProxyStatus>("start_proxy", {
          port: settings.proxyPort,
        });
        setProxyStatus(st);
      }
      const addr = `${st.lanIp}:${st.port}`;
      const res = await invoke<AdbSetProxyResult>("adb_set_proxy", {
        serial: selectedSerial,
        proxyAddr: addr,
        customAdb: null,
      });
      const updatedSt = await invoke<ProxyStatus>("get_proxy_status");
      setProxyStatus(updatedSt);
      const detailSuffix = res.summary ? `（${res.summary}）` : "";
      if (res.certAutoInstalled && res.runningFgoPackages.length > 0) {
        setPendingFgoRestartPkgs(res.runningFgoPackages);
        setMessage({
          type: "ok",
          text: `已连接 ${selectedSerial}${detailSuffix}。检测到 FGO 已在运行，请点下方「一键重启 FGO」使新注入证书生效！`,
        });
      } else {
        setMessage({
          type: "ok",
          text:
            mode === "auto_stop"
              ? `已连接 ${selectedSerial}${detailSuffix}，打开 FGO 登录同步完成后将自动关闭代理并恢复直连。`
              : `已连接 ${selectedSerial}${detailSuffix}，登录同步完成后将保持代理开启，后续刷本自动实时增量同步。`,
        });
      }
      await handleRefreshAdb();
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
      await handleRefreshAdb();
    } finally {
      setBusy(false);
    }
  };

  const handleAdbClearProxy = async () => {
    try {
      setBusy(true);
      setMessage(null);
      setProxyError(null);
      setPendingFgoRestartPkgs([]);
      const hadManaged = (proxyStatus?.managedDevices?.length ?? 0) > 0;
      const wasRunning = Boolean(proxyStatus?.running);
      // Backend stop_proxy ONLY restores devices that this app actually took over,
      // never touching unmanaged devices even if the user switched the dropdown.
      const st = await invoke<ProxyStatus>("stop_proxy");
      setProxyStatus(st);
      if (st.restoreWarnings && st.restoreWarnings.length > 0) {
        setMessage({
          type: "err",
          text: `部分已接管设备代理恢复失败，请重试或手动检查：${st.restoreWarnings.join("；")}`,
        });
      } else if (!hadManaged && !wasRunning) {
        setMessage({
          type: "ok",
          text: "当前无运行中的监听或由本工具接管的设备，未修改任何设备配置。",
        });
      } else {
        setMessage({ type: "ok", text: "已停止监听并还原所有已接管设备的原网络设置。" });
      }
      handleRefreshAdb();
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreSnapshot = async (snap: AccountSnapshotSummary) => {
    try {
      setBusy(true);
      setMessage(null);
      const acc = await invoke<ParsedAccount>("restore_account_snapshot", {
        snapshotId: snap.id,
      });
      onImported(acc);
      setMessage({
        type: "ok",
        text: `已回滚至快照 #${snap.id}（御主 ${snap.masterName} Lv.${snap.masterLv}，${snap.importedAt}）`,
      });
      loadState();
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleEnterLightweightMode = async () => {
    try {
      setBusy(true);
      setMessage(null);
      await invoke("enter_lightweight_mode");
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const selectedDevice =
    adbInfo?.devices.find((d) => d.serial === selectedSerial) ??
    adbInfo?.devices[0] ??
    null;

  const isSelectedConnected = Boolean(
    proxyStatus?.running &&
      selectedDevice?.currentProxy &&
      (proxyStatus.managedDevices?.includes(selectedDevice.serial) ||
        selectedDevice.currentProxy.endsWith(`:${proxyStatus.port}`))
  );

  const effectiveRestartPkgs =
    pendingFgoRestartPkgs.length > 0
      ? pendingFgoRestartPkgs
      : proxyStatus?.tlsHandshakeFailed &&
        deviceHealth?.certInstalled &&
        deviceHealth.runningFgoPackages.length > 0
      ? deviceHealth.runningFgoPackages
      : [];

  const handleAdbDisconnectCurrentDevice = async () => {
    const targetSerial = selectedDevice?.serial || selectedSerial;
    if (!targetSerial) return;
    try {
      setBusy(true);
      setMessage(null);
      setProxyError(null);
      setPendingFgoRestartPkgs([]);
      const res = await invoke<string>("adb_clear_proxy", {
        serial: targetSerial,
        customAdb: null,
      });
      const updatedSt = await invoke<ProxyStatus>("get_proxy_status");
      setProxyStatus(updatedSt);
      await handleRefreshAdb();
      setMessage({ type: "ok", text: `${res}（其他已连接设备保持代理运行）` });
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleAdbForceClearProxy = async () => {
    const targetSerial = selectedDevice?.serial || selectedSerial;
    if (!targetSerial) return;
    try {
      setBusy(true);
      setMessage(null);
      setProxyError(null);
      const res = await invoke<string>("adb_force_clear_proxy", {
        serial: targetSerial,
        customAdb: null,
      });
      const updatedSt = await invoke<ProxyStatus>("get_proxy_status");
      setProxyStatus(updatedSt);
      await handleRefreshAdb();
      setMessage({ type: "ok", text: `${res}（已恢复直连）` });
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleAdbInstallCert = async () => {
    if (!selectedSerial) return;
    try {
      setBusy(true);
      setMessage(null);
      const res = await invoke<AdbCertInstallResult>("adb_install_system_cert", {
        serial: selectedSerial,
        customAdb: null,
      });
      if (res.runningFgoPackages.length > 0) {
        setPendingFgoRestartPkgs(res.runningFgoPackages);
      } else {
        setPendingFgoRestartPkgs([]);
      }
      const updatedSt = await invoke<ProxyStatus>("get_proxy_status");
      setProxyStatus(updatedSt);
      setMessage({ type: "ok", text: res.message });
      await handleRefreshAdb();
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleRestartFgo = async (pkg: string) => {
    if (!selectedSerial || !pkg) return;
    try {
      setBusy(true);
      setMessage(null);
      const res = await invoke<string>("adb_restart_fgo", {
        serial: selectedSerial,
        packageName: pkg,
        customAdb: null,
      });
      setPendingFgoRestartPkgs((prev) => prev.filter((p) => p !== pkg));
      const updatedSt = await invoke<ProxyStatus>("get_proxy_status");
      setProxyStatus(updatedSt);
      setMessage({ type: "ok", text: res });
      await refreshDeviceHealth(selectedSerial);
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const formatPacketSize = (bytes: number): string => {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${bytes} B`;
  };

  const handleExportRawPacket = async () => {
    try {
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(
        now.getDate()
      )}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const target = await save({
        title: "导出最新 FGO 抓包数据（已自动脱敏，兼容 Chaldea 等工具）",
        defaultPath: `fgo_ac_${stamp}.json`,
        filters: [{ name: "FGO 抓包 JSON", extensions: ["json"] }],
      });
      if (!target) return;
      setBusy(true);
      setMessage(null);
      const savedPath = await invoke<string>("export_latest_raw_packet", {
        targetPath: target,
        pretty: false,
      });
      setMessage({
        type: "ok",
        text: `已导出最新抓包数据至：${savedPath}（已移除登录凭证，可直接导入 Chaldea 等第三方工具）`,
      });
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const handleCopyRawPacket = async () => {
    try {
      setBusy(true);
      setMessage(null);
      const text = await invoke<string>("get_latest_raw_packet_text");
      await navigator.clipboard.writeText(text);
      setMessage({
        type: "ok",
        text: `已复制最新抓包 JSON 到剪贴板（${formatPacketSize(
          text.length
        )}，已移除登录凭证）`,
      });
    } catch (e) {
      setMessage({ type: "err", text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-xl rounded-2xl chaldea-panel shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b chaldea-divider">
          <div>
            <h2 className="text-[15px] font-semibold" style={{ color: "var(--accent-gold)" }}>
              同步账号数据
            </h2>
            <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
              纯只读本地解析，不保存登录凭证，不改动任何游戏流量
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-subtle)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        <div className="grid grid-cols-3 border-b chaldea-divider text-[13px]" style={{ background: "var(--bg-control)" }}>
          {(
            [
              ["proxy", "一键抓包同步", Radio],
              ["watch", "MuMu 目录监控", FolderSync],
              ["manual", "手动导入文件", FileUp],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className="flex items-center justify-center gap-2 py-2.5 font-medium border-b-2 transition-colors duration-150"
              style={
                tab === id
                  ? {
                      borderColor: "var(--accent-gold)",
                      color: "var(--accent-gold)",
                      background: "var(--bg-card)",
                    }
                  : {
                      borderColor: "transparent",
                      color: "var(--text-secondary)",
                    }
              }
            >
              <Icon className="w-4 h-4" />
              {label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {message && (
            <div
              className="flex items-start justify-between gap-2 rounded-xl p-3 text-xs border"
              style={
                message.type === "ok"
                  ? {
                      background: "var(--status-safe-bg)",
                      borderColor: "var(--status-safe)",
                      color: "var(--status-safe)",
                    }
                  : {
                      background: "var(--status-danger-bg)",
                      borderColor: "var(--status-danger)",
                      color: "var(--status-danger)",
                    }
              }
            >
              <div className="flex items-start gap-2 min-w-0">
                {message.type === "ok" ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span className="break-all leading-relaxed">{message.text}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMessage(null);
                  if (message.type === "err") {
                    invoke("dismiss_proxy_restore_warnings").catch(() => {});
                  }
                }}
                title="关闭此提示"
                className="p-0.5 rounded hover:bg-black/10 shrink-0 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {tab === "proxy" && (
            <div className="space-y-3">
              <div className="rounded-xl chaldea-card p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap min-w-0">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{
                        background: proxyStatus?.running ? "var(--status-safe)" : "var(--text-muted)",
                      }}
                    />
                    <span className="text-[13px] font-semibold" style={{ color: "var(--text-primary)" }}>
                      {proxyStatus?.running ? "监听中 · 请登录 FGO" : "模拟器一键同步"}
                    </span>
                    {proxyStatus?.running && (
                      <span
                        className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold border"
                        style={
                          postCaptureMode === "keep_live"
                            ? {
                                background: "var(--status-safe-bg)",
                                borderColor: "var(--status-safe)",
                                color: "var(--status-safe)",
                              }
                            : postCaptureMode === "auto_stop"
                            ? {
                                background: "var(--accent-gold-bg)",
                                borderColor: "var(--accent-gold-border)",
                                color: "var(--accent-gold)",
                              }
                            : {
                                background: "var(--bg-control)",
                                borderColor: "var(--border-subtle)",
                                color: "var(--text-secondary)",
                              }
                        }
                      >
                        {postCaptureMode === "keep_live"
                          ? "已设为：抓包后保持代理（实时同步）"
                          : postCaptureMode === "auto_stop"
                          ? "已设为：抓包后自动关闭"
                          : "已设为：抓包后弹窗询问"}
                      </span>
                    )}
                    {proxyStatus && proxyStatus.capturedCount > 0 && (
                      <span className="text-xs font-medium" style={{ color: "var(--status-safe)" }}>
                        · 已同步 {proxyStatus.capturedCount} 次
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={refreshingAdb}
                    onClick={handleRefreshAdb}
                    className="inline-flex items-center gap-1 text-xs hover:underline disabled:opacity-50 cursor-pointer"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${refreshingAdb ? "animate-spin" : ""}`} />
                    {refreshingAdb ? "刷新中..." : "刷新设备"}
                  </button>
                </div>

                {adbInfo && adbInfo.devices.length > 0 ? (
                  <div className="space-y-2.5">
                    <select
                      value={selectedSerial}
                      onChange={(e) => {
                        setPendingFgoRestartPkgs([]);
                        setSelectedSerial(e.target.value);
                      }}
                      className="w-full rounded-lg chaldea-input px-3 py-2 text-xs"
                    >
                      {adbInfo.devices.map((d) => (
                        <option key={d.serial} value={d.serial}>
                          {d.model} ({d.serial})
                          {d.currentProxy ? ` — 代理中: ${d.currentProxy}` : " — 直连"}
                        </option>
                      ))}
                    </select>

                    {/* Compact 3-item live health strip */}
                    <div
                      className="grid grid-cols-3 gap-2 rounded-lg p-2 border text-[11px]"
                      style={{
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div className="flex flex-col gap-0.5 min-w-0">
                        <span style={{ color: "var(--text-muted)" }}>1. 本地代理</span>
                        <span
                          className="font-semibold truncate"
                          style={{
                            color: proxyStatus?.running
                              ? "var(--status-safe)"
                              : "var(--text-secondary)",
                          }}
                        >
                          {proxyStatus?.running
                            ? `监听中 :${proxyStatus.port}`
                            : "未启动"}
                        </span>
                      </div>

                      <div className="flex flex-col gap-0.5 min-w-0">
                        <span style={{ color: "var(--text-muted)" }}>2. 系统证书</span>
                        <span
                          className="font-semibold truncate"
                          style={{
                            color: healthLoading
                              ? "var(--text-secondary)"
                              : deviceHealth?.certInstalled
                              ? "var(--status-safe)"
                              : "var(--status-warn)",
                          }}
                          title={
                            deviceHealth?.certCheckError ??
                            (deviceHealth?.certInstalled
                              ? "系统证书已就绪"
                              : "未检测到系统证书，点击下方按钮时将自动注入")
                          }
                        >
                          {healthLoading
                            ? "检测中..."
                            : deviceHealth?.certInstalled
                            ? "已就绪"
                            : "未安装（自动补装）"}
                        </span>
                      </div>

                      <div className="flex flex-col gap-0.5 min-w-0">
                        <span style={{ color: "var(--text-muted)" }}>3. 模拟器通道</span>
                        <span
                          className="font-semibold truncate"
                          style={{
                            color:
                              isSelectedConnected &&
                              (!deviceHealth?.isLocalEmulator ||
                                deviceHealth?.reverseActive ||
                                !selectedDevice?.currentProxy.startsWith("127.0.0.1:"))
                                ? "var(--status-safe)"
                                : selectedDevice?.currentProxy
                                ? "var(--status-warn)"
                                : "var(--text-secondary)",
                          }}
                          title={
                            selectedDevice?.currentProxy
                              ? `当前代理：${selectedDevice.currentProxy}`
                              : "当前直连"
                          }
                        >
                          {isSelectedConnected
                            ? selectedDevice?.currentProxy.startsWith("127.0.0.1:")
                              ? deviceHealth?.reverseActive
                                ? "本机隧道畅通"
                                : "隧道待重连"
                              : "局域网已连接"
                            : selectedDevice?.currentProxy
                            ? "残留代理"
                            : "直连"}
                        </span>
                      </div>
                    </div>

                    {selectedDevice?.currentProxy && !proxyStatus?.running && (
                      <div
                        className="rounded-lg p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border text-xs"
                        style={{
                          background: "var(--status-warn-bg)",
                          borderColor: "var(--status-warn)",
                          color: "var(--status-warn)",
                        }}
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                          <span className="leading-relaxed font-medium break-all">
                            检测到设备仍残留代理 ({selectedDevice.currentProxy})，可能导致游戏断网
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={handleAdbForceClearProxy}
                          className="px-3 py-1.5 rounded-lg font-semibold text-xs shrink-0 transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
                          style={{
                            background: "var(--status-warn)",
                            color: "#ffffff",
                          }}
                        >
                          立即清除残留代理（恢复直连）
                        </button>
                      </div>
                    )}

                    {/* Post-capture mode selector + single primary 1-click button */}
                    <div className="space-y-2">
                      <div
                        className="grid grid-cols-2 gap-1.5 p-1 rounded-lg border"
                        style={{
                          background: "var(--bg-control)",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleSelectCaptureMode("auto_stop")}
                          className="py-1.5 px-2.5 rounded-md text-xs font-medium transition-colors duration-150 cursor-pointer"
                          style={
                            selectedCaptureMode === "auto_stop"
                              ? {
                                  background: "var(--bg-card)",
                                  color: "var(--accent-gold)",
                                  boxShadow: "0 1px 2px rgba(0,0,0,0.08)",
                                }
                              : {
                                  color: "var(--text-secondary)",
                                }
                          }
                        >
                          单次同步 · 抓完自动关代理
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleSelectCaptureMode("keep_live")}
                          className="py-1.5 px-2.5 rounded-md text-xs font-medium transition-colors duration-150 cursor-pointer"
                          style={
                            selectedCaptureMode === "keep_live"
                              ? {
                                  background: "var(--bg-card)",
                                  color: "var(--status-safe)",
                                  boxShadow: "0 1px 2px rgba(0,0,0,0.08)",
                                }
                              : {
                                  color: "var(--text-secondary)",
                                }
                          }
                        >
                          实时同步 · 保持代理挂机刷本
                        </button>
                      </div>

                      {!isSelectedConnected ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleAdbEnableProxy(selectedCaptureMode)}
                          className="w-full py-2.5 px-4 rounded-lg font-semibold text-xs border transition-opacity hover:opacity-95 disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
                          style={
                            selectedCaptureMode === "keep_live"
                              ? {
                                  background: "var(--status-safe)",
                                  borderColor: "var(--status-safe)",
                                  color: "#ffffff",
                                }
                              : {
                                  background: "var(--accent-gold)",
                                  borderColor: "var(--accent-gold)",
                                  color: "var(--accent-gold-ink)",
                                }
                          }
                        >
                          <Radio className="w-3.5 h-3.5 shrink-0" />
                          {busy
                            ? "正在检测证书、建立隧道并验证连通性..."
                            : selectedCaptureMode === "keep_live"
                            ? "一键准备并开始实时抓包"
                            : "一键准备并开始抓包"}
                        </button>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={handleAdbClearProxy}
                            className="flex-1 min-w-[140px] py-2 px-3.5 rounded-lg text-xs font-semibold border transition-colors duration-150 disabled:opacity-50 cursor-pointer"
                            style={{
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-primary)",
                            }}
                          >
                            {(proxyStatus?.managedDevices?.length ?? 0) >= 2
                              ? `停止全部代理（${proxyStatus!.managedDevices!.length}台）`
                              : "停止代理并恢复直连"}
                          </button>
                          {(proxyStatus?.managedDevices?.length ?? 0) >= 2 && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={handleAdbDisconnectCurrentDevice}
                              title={`仅恢复当前选中设备（${selectedDevice?.serial}）直连，保持其他模拟器继续抓包`}
                              className="px-3 py-2 rounded-lg text-xs font-medium border transition-colors duration-150 disabled:opacity-50 cursor-pointer"
                              style={{
                                background: "var(--bg-control)",
                                borderColor: "var(--border-subtle)",
                                color: "var(--text-secondary)",
                              }}
                            >
                              仅断开当前设备
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={busy}
                            onClick={handleEnterLightweightMode}
                            title="销毁界面释放 WebView2 内存，后台继续抓包"
                            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border transition-colors duration-150 disabled:opacity-50 cursor-pointer"
                            style={{
                              background: "var(--accent-cyan-bg)",
                              borderColor: "var(--accent-cyan-border)",
                              color: "var(--accent-cyan)",
                            }}
                          >
                            <Feather className="w-3.5 h-3.5 shrink-0" />
                            进入轻量模式挂机
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Secondary recovery actions (shown only when useful) */}
                    {(Boolean(selectedDevice?.currentProxy) ||
                      (proxyStatus?.running && !isSelectedConnected) ||
                      !deviceHealth?.certInstalled) && (
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        {proxyStatus?.running && !isSelectedConnected && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={handleAdbClearProxy}
                            className="px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors duration-150 disabled:opacity-50 cursor-pointer"
                            style={{
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-primary)",
                            }}
                          >
                            停止本地代理
                          </button>
                        )}
                        {selectedDevice?.currentProxy && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={handleAdbForceClearProxy}
                            title={`强制清除设备 ${selectedDevice.serial} 的全局代理设置并恢复直连`}
                            className="px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors duration-150 disabled:opacity-50 cursor-pointer"
                            style={{
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            紧急恢复直连
                          </button>
                        )}
                        {!deviceHealth?.certInstalled && !healthLoading && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={handleAdbInstallCert}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors duration-150 disabled:opacity-50 cursor-pointer"
                            style={{
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                            单独注入系统证书
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                      未检测到在线安卓模拟器（支持 MuMu / 雷电 / 夜神 / 蓝叠 / USB 真机）。请确认模拟器已开启「ADB 调试」后点右上角「刷新设备」，若模拟器装在非常规目录也可手动指定 adb.exe。
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handlePickCustomAdb}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors duration-150 disabled:opacity-50 cursor-pointer"
                        style={{
                          background: "var(--bg-control)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      >
                        <Terminal className="w-3.5 h-3.5 shrink-0" />
                        手动指定 adb.exe
                      </button>
                      {settings.customAdbPath && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={handleResetCustomAdb}
                          className="px-2.5 py-1.5 rounded-lg text-xs border transition-colors duration-150 disabled:opacity-50 cursor-pointer"
                          style={{
                            background: "var(--bg-control)",
                            borderColor: "var(--border-subtle)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          恢复自动检测
                        </button>
                      )}
                      {adbInfo?.adbPath && (
                        <span
                          className="text-[11px] truncate max-w-full"
                          style={{ color: "var(--text-muted)" }}
                          title={adbInfo.adbPath}
                        >
                          当前 ADB：{adbInfo.adbPath}
                        </span>
                      )}
                    </div>
                    {proxyStatus?.running && (
                      <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <button
                          disabled={busy}
                          onClick={handleToggleProxyOnly}
                          className="px-3 py-1.5 rounded-lg text-xs border transition-colors duration-150 disabled:opacity-50 cursor-pointer"
                          style={{
                            background: "var(--bg-control)",
                            borderColor: "var(--border-subtle)",
                            color: "var(--text-primary)",
                          }}
                        >
                          停止代理
                        </button>
                        <button
                          disabled={busy}
                          onClick={handleEnterLightweightMode}
                          title="销毁界面释放 WebView2 内存，后台继续抓包"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors duration-150 disabled:opacity-50 cursor-pointer"
                          style={{
                            background: "var(--accent-cyan-bg)",
                            borderColor: "var(--accent-cyan-border)",
                            color: "var(--accent-cyan)",
                          }}
                        >
                          <Feather className="w-3.5 h-3.5 shrink-0" />
                          进入轻量模式挂机
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {proxyError && (
                  <div
                    className="rounded-lg p-2.5 flex items-start justify-between gap-2 border text-xs"
                    style={{
                      background: "var(--status-warn-bg)",
                      borderColor: "var(--status-warn)",
                      color: "var(--status-warn)",
                    }}
                  >
                    <div className="flex items-start gap-2 min-w-0">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <div className="min-w-0 break-all leading-relaxed">
                        <span className="font-semibold">代理上游连接异常：</span>
                        {proxyError}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setProxyError(null)}
                      title="关闭提醒"
                      className="p-0.5 rounded hover:bg-black/10 shrink-0 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {effectiveRestartPkgs.length > 0 && (
                  <div
                    className="rounded-lg p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border"
                    style={{
                      background: "var(--accent-gold-bg)",
                      borderColor: "var(--accent-gold-border)",
                    }}
                  >
                    <div
                      className="text-xs flex items-start gap-2 font-medium leading-relaxed"
                      style={{ color: "var(--accent-gold)" }}
                    >
                      <RotateCcw className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>
                        系统证书已就绪，但 FGO 在证书注入前已启动（正在运行的进程不会加载新证书，会提示无法连接），重启游戏即可生效。
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {effectiveRestartPkgs.map((pkg) => (
                        <button
                          key={pkg}
                          type="button"
                          disabled={busy || !selectedSerial}
                          onClick={() => handleRestartFgo(pkg)}
                          className="px-3 py-1.5 rounded-lg font-semibold text-xs shrink-0 disabled:opacity-50 cursor-pointer"
                          style={{
                            background: "var(--accent-gold)",
                            color: "var(--accent-gold-ink)",
                          }}
                        >
                          一键重启 {formatFgoPackageLabel(pkg)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {proxyStatus?.tlsHandshakeFailed && effectiveRestartPkgs.length === 0 && (
                  <div
                    className="rounded-lg p-3 flex flex-wrap items-center justify-between gap-2 border"
                    style={{
                      background: "var(--accent-gold-bg)",
                      borderColor: "var(--accent-gold-border)",
                    }}
                  >
                    <div className="text-xs flex items-center gap-2 font-medium" style={{ color: "var(--accent-gold)" }}>
                      <ShieldCheck className="w-4 h-4 shrink-0" />
                      <span>
                        {deviceHealth?.certInstalled
                          ? "证书已存在，若仍握手失败请完全关闭 FGO 后重新打开"
                          : "检测到 HTTPS 握手失败：模拟器尚未信任本机系统证书"}
                      </span>
                    </div>
                    <button
                      disabled={busy || !selectedSerial}
                      onClick={handleAdbInstallCert}
                      className="px-3 py-1.5 rounded-lg font-semibold text-xs shrink-0 disabled:opacity-50 cursor-pointer"
                      style={{ background: "var(--accent-gold)", color: "var(--accent-gold-ink)" }}
                    >
                      {deviceHealth?.certInstalled ? "重新注入证书并修复隧道" : "一键注入证书并恢复隧道"}
                    </button>
                  </div>
                )}

                <div className="space-y-1.5 pt-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium border"
                      style={{
                        background: "var(--status-safe-bg)",
                        borderColor: "var(--status-safe)",
                        color: "var(--status-safe)",
                      }}
                    >
                      <Zap className="w-3 h-3 shrink-0" />
                      支持局后实时增量同步（挂机刷本免重登）
                    </span>
                    {lastIncrementalHint && (
                      <span
                        className="text-[11px] font-medium"
                        style={{ color: "var(--status-safe)" }}
                      >
                        {lastIncrementalHint}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
                    提示：点击一键抓包时会自动检测并注入系统证书（兼容雷电 / MuMu / 夜神 / Android 14–15，系统盘只读时自动使用内存挂载），并先实测隧道连通再写入代理防止断网；游戏内「个人空间 → 返回标题界面」即可触发完整同步，关闭本软件时自动撤销代理。
                  </p>
                </div>
              </div>

              {/* Collapsible Manual / iPhone LAN Proxy */}
              <div className="rounded-xl chaldea-card overflow-hidden">
                <button
                  onClick={() => setShowManualGuide(!showManualGuide)}
                  className="w-full px-4 py-2.5 flex items-center justify-between text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span className="inline-flex items-center gap-2">
                    <Smartphone className="w-3.5 h-3.5" style={{ color: "var(--accent-cyan)" }} />
                    同 Wi-Fi 手机（iPhone）、手动端口或指定 ADB 路径
                  </span>
                  {showManualGuide ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                </button>

                {showManualGuide && proxyStatus && (
                  <div className="px-4 pb-3.5 pt-2 border-t chaldea-divider space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b chaldea-divider">
                      <div className="min-w-0 flex-1 flex items-center gap-1.5">
                        <Terminal className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
                        <span style={{ color: "var(--text-secondary)" }} className="shrink-0">
                          ADB 程序
                        </span>
                        <code
                          className="px-1.5 py-0.5 rounded text-[11px] truncate max-w-[260px]"
                          style={{ background: "var(--bg-control)", color: "var(--text-primary)" }}
                          title={settings.customAdbPath || adbInfo?.adbPath || "未检测到 adb.exe"}
                        >
                          {settings.customAdbPath
                            ? `手动：${settings.customAdbPath}`
                            : adbInfo?.adbPath || "未检测到"}
                        </code>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={handlePickCustomAdb}
                          className="px-2.5 py-1 rounded-lg border text-xs cursor-pointer disabled:opacity-50"
                          style={{
                            background: "var(--bg-control)",
                            borderColor: "var(--border-subtle)",
                            color: "var(--text-primary)",
                          }}
                        >
                          指定 adb.exe
                        </button>
                        {settings.customAdbPath && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={handleResetCustomAdb}
                            className="px-2 py-1 rounded-lg border text-xs cursor-pointer disabled:opacity-50"
                            style={{
                              background: "var(--bg-control)",
                              borderColor: "var(--border-subtle)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            自动
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span style={{ color: "var(--text-secondary)" }}>局域网地址</span>
                        <code className="px-2 py-0.5 rounded font-semibold" style={{ background: "var(--bg-control)", color: "var(--accent-gold)" }}>
                          {proxyStatus.lanIp}:{proxyStatus.port}
                        </code>
                        <button
                          onClick={() => navigator.clipboard.writeText(`${proxyStatus.lanIp}:${proxyStatus.port}`)}
                          title="复制地址"
                          className="p-1 rounded hover:bg-[var(--bg-subtle)]"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="number"
                          value={settings.proxyPort}
                          disabled={proxyStatus.running}
                          onChange={(e) => setSettings({ ...settings, proxyPort: Number(e.target.value) || 8888 })}
                          className="w-16 rounded chaldea-input px-2 py-1 text-xs disabled:opacity-50"
                        />
                        <button
                          disabled={busy}
                          onClick={handleToggleProxyOnly}
                          className="px-2.5 py-1 rounded-lg border text-xs"
                          style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)", color: "var(--text-primary)" }}
                        >
                          {proxyStatus.running ? "停止监听" : "仅开监听"}
                        </button>
                        <button
                          onClick={handleExportCert}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs"
                          style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)", color: "var(--text-primary)" }}
                        >
                          <Download className="w-3.5 h-3.5" />
                          导出证书
                        </button>
                        {selectedSerial && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={handleAdbInstallCert}
                            title="手动重新向当前模拟器注入系统 CA 证书"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs disabled:opacity-50 cursor-pointer"
                            style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)", color: "var(--text-secondary)" }}
                          >
                            <ShieldCheck className="w-3.5 h-3.5" />
                            重装证书
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="text-[11px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
                      iPhone：导出证书传到手机安装，并在「设置 → 通用 → 关于本机 → 证书信任设置」中信任；Wi-Fi 代理填上方地址后登录 FGO，同步完关闭手机代理即可。
                    </p>
                  </div>
                )}
              </div>

              {/* Collapsible Diagnostic Logs */}
              <div className="rounded-xl chaldea-card overflow-hidden">
                <button
                  onClick={() => setShowLogs(!showLogs)}
                  className="w-full px-4 py-2.5 flex items-center justify-between text-xs"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span className="inline-flex items-center gap-2">
                    <Terminal className="w-3.5 h-3.5" />
                    连接日志（排查问题时展开）
                    {proxyStatus?.logs?.length ? (
                      <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                        · {proxyStatus.logs.length} 条
                      </span>
                    ) : null}
                  </span>
                  {showLogs ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                </button>
                {showLogs && (
                  <div className="px-4 pb-3 pt-1.5 border-t chaldea-divider max-h-32 overflow-y-auto text-[11px] space-y-0.5 font-mono" style={{ color: "var(--text-secondary)" }}>
                    {proxyStatus?.logs?.length ? (
                      proxyStatus.logs.map((line, idx) => (
                        <div key={idx} className="break-all">
                          {line}
                        </div>
                      ))
                    ) : (
                      <div style={{ color: "var(--text-muted)" }}>暂无日志</div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "watch" && (
            <div className="rounded-xl chaldea-card p-4 space-y-3">
              <div className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                自动监控 MuMu 共享文件夹中的 Reqable 导出目录，检测到新的{" "}
                <code style={{ color: "var(--accent-gold)" }}>ac.php</code> 自动同步。
              </div>

              {/* Actual runtime watcher status vs desired config (R09) */}
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-xs border"
                style={
                  watcherStatus.running
                    ? {
                        background: "var(--status-safe-bg)",
                        borderColor: "var(--status-safe)",
                        color: "var(--status-safe)",
                      }
                    : settings.watchEnabled
                    ? {
                        background: "var(--status-warn-bg)",
                        borderColor: "var(--status-warn)",
                        color: "var(--status-warn)",
                      }
                    : {
                        background: "var(--bg-control)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-muted)",
                      }
                }
              >
                <span className="truncate">
                  {watcherStatus.running
                    ? `● 运行中：${watcherStatus.activeDir || settings.watchDir}`
                    : settings.watchEnabled
                    ? `⚠ 已勾选监控但未启动${watcherStatus.lastError ? `（${watcherStatus.lastError}）` : ""}`
                    : "○ 未开启后台目录监控"}
                </span>
                {settings.watchEnabled && !watcherStatus.running && (
                  <button
                    disabled={busy}
                    onClick={handleRetryWatch}
                    className="px-2.5 py-0.5 rounded-md font-semibold text-[11px] border shrink-0 disabled:opacity-50"
                    style={{
                      background: "var(--bg-card)",
                      borderColor: "var(--status-warn)",
                      color: "var(--status-warn)",
                    }}
                  >
                    立即重试启动
                  </button>
                )}
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={settings.watchDir}
                  onChange={(e) => setSettings({ ...settings, watchDir: e.target.value })}
                  onBlur={handleApplyManualWatchDir}
                  placeholder="选择 MuMu共享文件夹\Download\Reqable"
                  className="flex-1 rounded-lg chaldea-input px-3 py-2 text-xs"
                />
                <button
                  onClick={handlePickWatchDir}
                  className="px-3 py-2 rounded-lg border text-xs shrink-0"
                  style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)", color: "var(--text-primary)" }}
                >
                  选择目录
                </button>
              </div>
              <div className="flex items-center justify-between pt-1">
                <AppCheckbox
                  checked={settings.watchEnabled}
                  onChange={handleToggleWatch}
                  tone="gold"
                  variant="switch"
                  className="text-[13px]"
                  label="后台自动监控"
                />
                <button
                  disabled={busy || !settings.watchDir}
                  onClick={handleScanNow}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg font-semibold text-xs disabled:opacity-40"
                  style={{ background: "var(--accent-gold)", color: "var(--accent-gold-ink)" }}
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  立即扫描最新文件
                </button>
              </div>
            </div>
          )}

          {tab === "manual" && (
            <div className="space-y-3.5">
              <div className="rounded-xl border border-dashed p-6 text-center space-y-3" style={{ background: "var(--bg-control)", borderColor: "var(--border-strong)" }}>
                <FileUp className="w-7 h-7 mx-auto" style={{ color: "var(--accent-gold)" }} />
                <div className="text-[13px]" style={{ color: "var(--text-primary)" }}>
                  选择导出的 <code style={{ color: "var(--accent-gold)" }}>ac.php</code> 登录响应文件（支持 Base64 或 JSON）
                </div>
                <button
                  disabled={busy}
                  onClick={handlePickFile}
                  className="px-4 py-2 rounded-lg font-semibold text-[13px] disabled:opacity-50"
                  style={{ background: "var(--accent-gold)", color: "var(--accent-gold-ink)" }}
                >
                  {busy ? "解析中..." : "选择文件导入"}
                </button>
              </div>

              <div className="space-y-1.5">
                <textarea
                  rows={3}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder="或直接粘贴 ac.php 响应文本..."
                  className="w-full rounded-xl chaldea-input p-3 text-xs"
                />
                <button
                  disabled={busy || !pasteText.trim()}
                  onClick={handleImportPaste}
                  className="px-3 py-1.5 rounded-lg border text-xs disabled:opacity-40"
                  style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)", color: "var(--text-primary)" }}
                >
                  解析粘贴内容
                </button>
              </div>
            </div>
          )}

          {/* Export Latest Sanitized Raw Packet */}
          <div className="rounded-xl chaldea-card p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div
                  className="text-xs font-semibold flex items-center gap-1.5"
                  style={{ color: "var(--text-primary)" }}
                >
                  <Download
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: "var(--accent-gold)" }}
                  />
                  导出最新抓包数据（兼容 Chaldea 等第三方软件）
                </div>
                <div
                  className="text-[11px] mt-0.5 leading-relaxed"
                  style={{ color: "var(--text-muted)" }}
                >
                  {rawPacketMeta ? (
                    <>
                      已缓存：御主{" "}
                      <span
                        className="font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {rawPacketMeta.masterName}
                      </span>{" "}
                      Lv.{rawPacketMeta.masterLv} · {rawPacketMeta.updatedAt}
                      {rawPacketMeta.incrementalUpdates > 0 && (
                        <span
                          className="ml-1 font-medium"
                          style={{ color: "var(--status-safe)" }}
                        >
                          （含 {rawPacketMeta.incrementalUpdates} 次局后增量合并）
                        </span>
                      )}
                      {" · "}
                      {formatPacketSize(rawPacketMeta.sizeBytes)}
                    </>
                  ) : (
                    "暂无原始抓包缓存：请先执行一次抓包同步或导入抓包文件，此后局后增量也会自动合并进最新导出数据。"
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={busy || !rawPacketMeta}
                  onClick={handleExportRawPacket}
                  title="导出为标准 ac.php JSON 文件（已剔除登录凭证，包含最新局后增量变化）"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors duration-150 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                  style={{
                    background: "var(--accent-gold-bg)",
                    borderColor: "var(--accent-gold-border)",
                    color: "var(--accent-gold)",
                  }}
                >
                  <Download className="w-3.5 h-3.5" />
                  导出 JSON
                </button>
                <button
                  type="button"
                  disabled={busy || !rawPacketMeta}
                  onClick={handleCopyRawPacket}
                  title="复制脱敏后的最新抓包 JSON 到剪贴板（适合直接粘贴到网页版工具）"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors duration-150 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed hover:bg-[var(--bg-subtle)]"
                  style={{
                    background: "var(--bg-control)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <Copy className="w-3.5 h-3.5" />
                  复制
                </button>
              </div>
            </div>
          </div>

          {snapshots.length > 0 && (
            <div className="pt-2 border-t chaldea-divider">
              <div className="text-[11px] font-medium mb-1.5 flex items-center justify-between" style={{ color: "var(--text-muted)" }}>
                <span>可回滚的账号快照（保留最近 3 份）</span>
              </div>
              <div className="space-y-1">
                {snapshots.map((snap, idx) => (
                  <div
                    key={snap.id}
                    className="flex items-center justify-between gap-2 text-xs px-2.5 py-1.5 rounded-lg border"
                    style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}
                  >
                    <div className="min-w-0 flex-1 truncate" style={{ color: "var(--text-primary)" }}>
                      <span className="font-medium mr-1.5" style={{ color: idx === 0 ? "var(--status-safe)" : "var(--accent-cyan)" }}>
                        {idx === 0 ? "[最新]" : `[备份#${snap.id}]`}
                      </span>
                      <span>
                        {snap.masterName} Lv.{snap.masterLv} · {snap.servantCount}从者
                      </span>
                      {snap.hasRawPacket === false && (
                        <span
                          className="ml-1 px-1 py-0 rounded text-[10px]"
                          style={{
                            background: "var(--bg-card)",
                            color: "var(--text-muted)",
                          }}
                          title="旧版本快照未附带原始抓包，恢复后将清空原始包导出缓存以避免串号"
                        >
                          无原始包
                        </span>
                      )}
                      <span className="ml-1.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
                        {snap.importedAt}
                      </span>
                    </div>
                    <button
                      disabled={busy}
                      onClick={() => handleRestoreSnapshot(snap)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] shrink-0 hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                      style={{
                        background: "var(--bg-card)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--accent-gold)",
                      }}
                    >
                      <RotateCcw className="w-3 h-3" />
                      恢复
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {history.length > 0 && (
            <div className="pt-2 border-t chaldea-divider">
              <div className="text-[11px] font-medium mb-1.5" style={{ color: "var(--text-muted)" }}>
                最近同步记录
              </div>
              <div className="space-y-1 max-h-24 overflow-y-auto">
                {history.slice(0, 4).map((h) => (
                  <div
                    key={h.id}
                    className="flex items-center justify-between text-xs px-2.5 py-1.5 rounded-lg border"
                    style={{ background: "var(--bg-control)", borderColor: "var(--border-subtle)" }}
                  >
                    <span className="truncate max-w-[60%]" style={{ color: "var(--text-primary)" }}>
                      <span className="mr-1.5 font-medium" style={{ color: "var(--accent-gold)" }}>
                        {h.sourceType === "manual"
                          ? "[手动]"
                          : h.sourceType === "watch"
                          ? "[目录]"
                          : h.sourceType === "restore"
                          ? "[回滚]"
                          : h.sourceType === "proxy_incremental"
                          ? "[增量]"
                          : "[代理]"}
                      </span>
                      {h.sourceLabel}
                    </span>
                    <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                      {h.servantCount} 从者 · {h.importedAt}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
