import React from "react";
import { Minus, Plus } from "lucide-react";

interface FilterStepperProps {
  value: number;
  total: number;
  onChange: (next: number) => void;
  label?: string;
}

export const FilterStepper: React.FC<FilterStepperProps> = ({
  value,
  total,
  onChange,
  label = "备选至少命中",
}) => {
  const clamped = Math.min(Math.max(1, value), Math.max(1, total));
  const canDec = clamped > 1;
  const canInc = clamped < total;

  return (
    <div
      className="inline-flex items-center gap-1 h-7 px-1.5 rounded-lg border text-xs font-normal select-none whitespace-nowrap shrink-0"
      style={{
        background: "var(--accent-cyan-bg)",
        borderColor: "var(--accent-cyan-border)",
        color: "var(--text-primary)",
      }}
      title="点击左右 − / + 按钮调整备选池至少命中数量"
    >
      <span className="text-[11px] font-medium whitespace-nowrap" style={{ color: "var(--accent-cyan)" }}>
        {label}
      </span>

      <button
        type="button"
        disabled={!canDec}
        onClick={() => canDec && onChange(clamped - 1)}
        aria-label="减少至少命中数"
        className="w-5 h-5 rounded border flex items-center justify-center transition-[color,background-color,border-color,transform] duration-150 active:scale-90 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed hover:border-[var(--accent-gold-border)] hover:text-[var(--accent-gold)]"
        style={{
          background: "var(--bg-panel-solid)",
          borderColor: canDec ? "var(--border-strong)" : "var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        <Minus className="w-3 h-3 stroke-[2.5]" />
      </button>

      <span className="min-w-[28px] text-center text-[11px] font-bold tabular-nums whitespace-nowrap" style={{ color: "var(--accent-cyan)" }}>
        {clamped}
        <span className="font-normal opacity-75">/{total}</span>
      </span>

      <button
        type="button"
        disabled={!canInc}
        onClick={() => canInc && onChange(clamped + 1)}
        aria-label="增加至少命中数"
        className="w-5 h-5 rounded border flex items-center justify-center transition-[color,background-color,border-color,transform] duration-150 active:scale-90 cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed hover:border-[var(--accent-gold-border)] hover:text-[var(--accent-gold)]"
        style={{
          background: "var(--bg-panel-solid)",
          borderColor: canInc ? "var(--border-strong)" : "var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        <Plus className="w-3 h-3 stroke-[2.5]" />
      </button>
    </div>
  );
};
