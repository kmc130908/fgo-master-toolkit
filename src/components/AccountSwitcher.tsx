import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Pencil,
  Plus,
  Trash2,
  UserCircle2,
  X,
} from "lucide-react";
import { AccountSummary, ParsedAccount } from "../types";

interface AccountSwitcherProps {
  account: ParsedAccount | null;
  accounts: AccountSummary[];
  ownedServantCount: number;
  onSwitchAccount: (accountKey: string) => Promise<void>;
  onRenameAccount: (accountKey: string, alias: string) => Promise<void>;
  onDeleteAccount: (accountKey: string) => Promise<void>;
  onOpenImport: () => void;
}

function formatFriendCode(fc: string): string {
  const digits = fc.replace(/\D/g, "");
  if (digits.length === 9) {
    return `${digits.slice(0, 3)},${digits.slice(3, 6)},${digits.slice(6, 9)}`;
  }
  if (digits.length === 12) {
    return `${digits.slice(0, 3)},${digits.slice(3, 6)},${digits.slice(
      6,
      9
    )},${digits.slice(9, 12)}`;
  }
  return fc || "无好友码";
}

export const AccountSwitcher: React.FC<AccountSwitcherProps> = ({
  account,
  accounts,
  ownedServantCount,
  onSwitchAccount,
  onRenameAccount,
  onDeleteAccount,
  onOpenImport,
}) => {
  const [open, setOpen] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [aliasDraft, setAliasDraft] = useState("");
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
        setEditingKey(null);
        setConfirmDeleteKey(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setEditingKey(null);
        setConfirmDeleteKey(null);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const activeSummary = accounts.find((a) => a.isActive) ?? null;

  if (!account) {
    return (
      <button
        type="button"
        onClick={onOpenImport}
        className="text-[12px] truncate text-left hover:underline cursor-pointer"
        style={{ color: "var(--text-secondary)" }}
      >
        未导入抓包（点击导入）
      </button>
    );
  }

  const displayName = activeSummary?.alias
    ? `${activeSummary.alias} · ${account.userInfo.name}`
    : account.userInfo.name;

  const handleSwitch = async (key: string) => {
    if (busyKey) return;
    setBusyKey(key);
    try {
      await onSwitchAccount(key);
      setOpen(false);
      setEditingKey(null);
      setConfirmDeleteKey(null);
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveAlias = async (key: string) => {
    if (busyKey) return;
    setBusyKey(key);
    try {
      await onRenameAccount(key, aliasDraft);
      setEditingKey(null);
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (key: string) => {
    if (busyKey) return;
    setBusyKey(key);
    try {
      await onDeleteAccount(key);
      setConfirmDeleteKey(null);
      if (accounts.length <= 1) {
        setOpen(false);
      }
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setEditingKey(null);
          setConfirmDeleteKey(null);
        }}
        title="点击切换、备注或管理多账号数据"
        className="text-[12px] max-w-[340px] flex items-center gap-1 -mx-1 px-1 py-0.5 rounded-md transition-colors hover:bg-[var(--bg-subtle)] cursor-pointer"
        style={{ color: "var(--text-secondary)" }}
      >
        <span className="truncate">
          {displayName} (Lv.{account.userInfo.lv}) · 持有{" "}
          <span style={{ color: "var(--accent-gold)" }}>
            {ownedServantCount}
          </span>{" "}
          从者
        </span>
        {accounts.length > 1 && (
          <span
            className="px-1 py-0 rounded text-[9px] font-semibold shrink-0"
            style={{
              background: "var(--accent-gold-bg)",
              color: "var(--accent-gold)",
              border: "1px solid var(--accent-gold-border)",
            }}
          >
            {accounts.length}号
          </span>
        )}
        <ChevronDown
          className={`w-3 h-3 shrink-0 transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
          style={{ color: "var(--text-muted)" }}
        />
      </button>

      {open && (
        <div
          className="absolute left-0 top-full mt-1.5 w-80 rounded-xl border shadow-2xl z-50 overflow-hidden"
          style={{
            background: "var(--bg-card)",
            borderColor: "var(--border-strong)",
          }}
        >
          <div
            className="px-3 py-2 border-b chaldea-divider flex items-center justify-between"
            style={{ background: "var(--bg-control)" }}
          >
            <div
              className="text-xs font-semibold flex items-center gap-1.5"
              style={{ color: "var(--text-primary)" }}
            >
              <UserCircle2
                className="w-3.5 h-3.5"
                style={{ color: "var(--accent-gold)" }}
              />
              <span>御主账号 ({accounts.length})</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenImport();
              }}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium border transition-colors hover:brightness-110 cursor-pointer"
              style={{
                background: "var(--accent-gold-bg)",
                borderColor: "var(--accent-gold-border)",
                color: "var(--accent-gold)",
              }}
            >
              <Plus className="w-3 h-3" />
              导入/新增
            </button>
          </div>

          <div className="max-h-72 overflow-y-auto p-1.5 space-y-1">
            {accounts.map((acc) => {
              const isEditing = editingKey === acc.accountKey;
              const isConfirmingDel = confirmDeleteKey === acc.accountKey;
              const isBusy = busyKey === acc.accountKey;

              return (
                <div
                  key={acc.accountKey}
                  className="rounded-lg border px-2.5 py-2 transition-colors"
                  style={{
                    background: acc.isActive
                      ? "var(--accent-gold-bg)"
                      : "var(--bg-control)",
                    borderColor: acc.isActive
                      ? "var(--accent-gold-border)"
                      : "var(--border-subtle)",
                  }}
                >
                  {isEditing ? (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={aliasDraft}
                        onChange={(e) => setAliasDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            handleSaveAlias(acc.accountKey);
                          } else if (e.key === "Escape") {
                            setEditingKey(null);
                          }
                        }}
                        placeholder="输入备注名（留空恢复默认）"
                        maxLength={30}
                        autoFocus
                        className="flex-1 min-w-0 px-2 py-1 rounded-md border text-xs outline-none"
                        style={{
                          background: "var(--bg-card)",
                          borderColor: "var(--accent-gold-border)",
                          color: "var(--text-primary)",
                        }}
                      />
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleSaveAlias(acc.accountKey)}
                        className="p-1 rounded-md hover:bg-[var(--bg-subtle)] cursor-pointer"
                        style={{ color: "var(--status-safe)" }}
                        title="保存备注"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingKey(null)}
                        className="p-1 rounded-md hover:bg-[var(--bg-subtle)] cursor-pointer"
                        style={{ color: "var(--text-muted)" }}
                        title="取消"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : isConfirmingDel ? (
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span
                        className="truncate"
                        style={{ color: "var(--status-danger)" }}
                      >
                        删除「{acc.alias || acc.masterName}」及专属配队？
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleDelete(acc.accountKey)}
                          className="px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer"
                          style={{
                            background: "var(--status-danger-bg)",
                            color: "var(--status-danger)",
                            border: "1px solid var(--status-danger)",
                          }}
                        >
                          确认
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteKey(null)}
                          className="px-2 py-0.5 rounded text-[11px] border cursor-pointer"
                          style={{
                            background: "var(--bg-card)",
                            borderColor: "var(--border-subtle)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        disabled={isBusy || acc.isActive}
                        onClick={() => handleSwitch(acc.accountKey)}
                        className={`flex-1 min-w-0 text-left ${
                          acc.isActive ? "cursor-default" : "cursor-pointer"
                        }`}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          {acc.isActive && (
                            <Check
                              className="w-3.5 h-3.5 shrink-0"
                              style={{ color: "var(--accent-gold)" }}
                            />
                          )}
                          <span
                            className="text-xs font-semibold truncate"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {acc.alias ? `${acc.alias}` : acc.masterName}
                          </span>
                          {acc.alias && (
                            <span
                              className="text-[10px] truncate"
                              style={{ color: "var(--text-muted)" }}
                            >
                              ({acc.masterName})
                            </span>
                          )}
                          <span
                            className="text-[10px] shrink-0"
                            style={{ color: "var(--accent-gold)" }}
                          >
                            Lv.{acc.masterLv}
                          </span>
                        </div>
                        <div
                          className="text-[10px] mt-0.5 truncate"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {formatFriendCode(acc.friendCode)} ·{" "}
                          {acc.servantCount} 从者 · {acc.importedAt}
                        </div>
                      </button>

                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDeleteKey(null);
                            setEditingKey(acc.accountKey);
                            setAliasDraft(acc.alias || "");
                          }}
                          className="p-1 rounded-md hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors"
                          style={{ color: "var(--text-muted)" }}
                          title="设置账号备注（如大号/小号）"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingKey(null);
                            setConfirmDeleteKey(acc.accountKey);
                          }}
                          className="p-1 rounded-md hover:bg-[var(--status-danger-bg)] cursor-pointer transition-colors"
                          style={{ color: "var(--text-muted)" }}
                          title="删除此账号数据"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div
            className="px-3 py-1.5 border-t chaldea-divider text-[10px] leading-relaxed"
            style={{
              background: "var(--bg-control)",
              color: "var(--text-muted)",
            }}
          >
            导入不同好友码的登录包将自动新增账号；配队方案与草稿按账号隔离，常用礼装池与图鉴全局共享。
          </div>
        </div>
      )}
    </div>
  );
};
