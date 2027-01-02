import React from "react";

export type CheckboxTone = "gold" | "cyan" | "danger" | "warn" | "np" | "neutral";

interface AppCheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: React.ReactNode;
  tone?: CheckboxTone;
  size?: "xs" | "sm" | "md";
  variant?: "chip" | "switch";
  title?: string;
  disabled?: boolean;
  className?: string;
}

const TONE_STYLES: Record<
  CheckboxTone,
  { bg: string; border: string; text: string; track: string }
> = {
  gold: {
    bg: "var(--accent-gold-bg)",
    border: "var(--accent-gold-border)",
    text: "var(--accent-gold)",
    track: "var(--accent-gold)",
  },
  cyan: {
    bg: "var(--accent-cyan-bg)",
    border: "var(--accent-cyan-border)",
    text: "var(--accent-cyan)",
    track: "var(--accent-cyan)",
  },
  danger: {
    bg: "var(--status-danger-bg)",
    border: "var(--status-danger)",
    text: "var(--status-danger)",
    track: "var(--status-danger)",
  },
  warn: {
    bg: "var(--status-warn-bg)",
    border: "var(--status-warn)",
    text: "var(--status-warn)",
    track: "var(--status-warn)",
  },
  np: {
    bg: "var(--status-np-bg)",
    border: "var(--status-np)",
    text: "var(--status-np)",
    track: "var(--status-np)",
  },
  neutral: {
    bg: "var(--accent-gold-bg)",
    border: "var(--accent-gold-border)",
    text: "var(--accent-gold)",
    track: "var(--accent-gold)",
  },
};

export const AppCheckbox: React.FC<AppCheckboxProps> = ({
  checked,
  onChange,
  label,
  tone = "gold",
  size = "sm",
  variant = "chip",
  title,
  disabled = false,
  className = "",
}) => {
  const palette = TONE_STYLES[tone];

  if (variant === "switch") {
    return (
      <label
        title={title}
        className={`inline-flex items-center gap-2 select-none ${
          disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"
        } ${className}`}
        style={{ color: "var(--text-primary)" }}
      >
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="sr-only peer"
        />
        <span
          aria-hidden="true"
          className="relative inline-flex items-center w-8 h-[18px] rounded-full border transition-colors duration-150 shrink-0 peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--accent-gold-border)]"
          style={
            checked
              ? {
                  background: palette.bg,
                  borderColor: palette.border,
                }
              : {
                  background: "var(--bg-control)",
                  borderColor: "var(--border-strong)",
                }
          }
        >
          <span
            className={`inline-block w-3 h-3 rounded-full transition-transform duration-150 ${
              checked ? "translate-x-[15px]" : "translate-x-[2px]"
            }`}
            style={{
              background: checked ? palette.track : "var(--text-muted)",
            }}
          />
        </span>
        <span>{label}</span>
      </label>
    );
  }

  const padCls =
    size === "xs"
      ? "px-1.5 py-0.5 text-[0.6875rem] rounded"
      : size === "md"
      ? "px-2.5 py-1 text-xs rounded-lg"
      : "px-2 py-0.5 text-xs rounded-md";

  return (
    <label
      title={title}
      className={`inline-flex items-center justify-center gap-1 border select-none ${padCls} ${
        disabled
          ? "opacity-50 cursor-not-allowed transition-colors duration-150"
          : "chaldea-lift-sm active:scale-[0.98] cursor-pointer hover:brightness-105"
      } ${className}`}
      style={
        checked
          ? {
              background: palette.bg,
              borderColor: palette.border,
              boxShadow: `inset 0 0 0 0.75px ${palette.border}`,
              color: palette.text,
              fontWeight: 600,
            }
          : {
              background: "var(--bg-control)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }
      }
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="sr-only peer"
      />
      <span className="leading-snug truncate">{label}</span>
    </label>
  );
};
