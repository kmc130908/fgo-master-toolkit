import React from "react";

interface LoadMoreBarProps {
  shown: number;
  total: number;
  step?: number;
  onShowMore: (nextLimit: number) => void;
  unit?: string;
}

export const LoadMoreBar: React.FC<LoadMoreBarProps> = ({
  shown,
  total,
  step = 120,
  onShowMore,
  unit = "项",
}) => {
  if (shown >= total) return null;
  const remaining = total - shown;
  const nextStep = Math.min(total, shown + step);

  return (
    <div className="py-3 flex items-center justify-center gap-2 text-xs col-span-full">
      <span style={{ color: "var(--text-muted)" }}>
        当前已显示 {shown} / {total} {unit}（剩余 {remaining} {unit}）
      </span>
      <button
        type="button"
        onClick={() => onShowMore(nextStep)}
        className="px-3 py-1 rounded-lg border font-medium transition-colors duration-150 hover:border-[var(--accent-gold-border)]"
        style={{
          background: "var(--bg-control)",
          borderColor: "var(--border-strong)",
          color: "var(--text-primary)",
        }}
      >
        加载更多 (+{nextStep - shown})
      </button>
      <button
        type="button"
        onClick={() => onShowMore(total)}
        className="px-3 py-1 rounded-lg border font-medium transition-colors duration-150"
        style={{
          background: "var(--accent-gold-bg)",
          borderColor: "var(--accent-gold-border)",
          color: "var(--accent-gold)",
        }}
      >
        显示全部 ({total})
      </button>
    </div>
  );
};
