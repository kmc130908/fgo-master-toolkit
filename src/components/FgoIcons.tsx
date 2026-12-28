import React from "react";
import { Crown } from "lucide-react";

const BUFF_ICON_FILES: Record<string, string> = {
  atk_up: "/fgo-icons/buff_atk_up.png",
  buster_up: "/fgo-icons/buff_buster_up.png",
  arts_up: "/fgo-icons/buff_arts_up.png",
  quick_up: "/fgo-icons/buff_quick_up.png",
  np_dmg_up: "/fgo-icons/buff_np_dmg_up.png",
  crit_up: "/fgo-icons/buff_crit_up.png",
  special_atk: "/fgo-icons/buff_special_atk.png",
  np_charge: "/fgo-icons/buff_np_charge.png",
  initial_np: "/fgo-icons/buff_initial_np.png",
  initial_np_50: "/fgo-icons/buff_initial_np_50.png",
  np_gain_up: "/fgo-icons/buff_np_gain_up.png",
  def_down: "/fgo-icons/buff_def_down.png",
  card_res_down: "/fgo-icons/buff_card_res_down.png",
  star_gen: "/fgo-icons/buff_star_gen.png",
  bond_aura: "/fgo-icons/buff_bond_aura.png",
  bond_up: "/fgo-icons/buff_bond_up.png",
  invul_pierce: "/fgo-icons/buff_invul_pierce.png",
  sure_hit: "/fgo-icons/buff_sure_hit.png",
  taunt: "/fgo-icons/buff_taunt.png",
  guts: "/fgo-icons/buff_guts.png",
  defensive: "/fgo-icons/buff_defensive.png",
  qp_up: "/fgo-icons/buff_qp_up.png",
  exp_up: "/fgo-icons/buff_exp_up.png",
};

const CLASS_ICON_FILES: Record<string, string> = {
  saber: "/fgo-icons/class_saber.png",
  archer: "/fgo-icons/class_archer.png",
  lancer: "/fgo-icons/class_lancer.png",
  rider: "/fgo-icons/class_rider.png",
  caster: "/fgo-icons/class_caster.png",
  assassin: "/fgo-icons/class_assassin.png",
  berserker: "/fgo-icons/class_berserker.png",
  shielder: "/fgo-icons/class_shielder.png",
  ruler: "/fgo-icons/class_ruler.png",
  alterEgo: "/fgo-icons/class_alterEgo.png",
  avenger: "/fgo-icons/class_avenger.png",
  moonCancer: "/fgo-icons/class_moonCancer.png",
  foreigner: "/fgo-icons/class_foreigner.png",
  pretender: "/fgo-icons/class_pretender.png",
  beast: "/fgo-icons/class_beast.png",
  unBeast: "/fgo-icons/class_unBeast.png",
};

const CLASS_ICON_LOWER: Record<string, string> = Object.fromEntries(
  Object.entries(CLASS_ICON_FILES).map(([k, v]) => [k.toLowerCase(), v])
);

export function resolveClassIconSrc(className: string): string | null {
  const raw = (className || "").trim();
  if (!raw) return null;
  if (CLASS_ICON_FILES[raw]) return CLASS_ICON_FILES[raw];

  const low = raw.toLowerCase();
  if (low === "unknown" || low === "all") return null;
  if (
    low.includes("unbeast") ||
    low.includes("olga") ||
    low.includes("aquafragment")
  ) {
    return CLASS_ICON_FILES.unBeast;
  }
  if (low.includes("beast")) {
    return CLASS_ICON_FILES.beast;
  }
  if (CLASS_ICON_LOWER[low]) {
    return CLASS_ICON_LOWER[low];
  }
  // Handle Atlas Academy quest enemy classes like grandCaster / grandRider / grandBerserker
  const stripped = low.replace(/^grand/, "");
  if (stripped && CLASS_ICON_LOWER[stripped]) {
    return CLASS_ICON_LOWER[stripped];
  }
  return null;
}

export function getClassIconSrc(className: string): string {
  return resolveClassIconSrc(className) ?? CLASS_ICON_FILES.saber;
}

export const FgoClassIcon: React.FC<{
  classNameName: string;
  size?: string;
  alt?: string;
  title?: string;
}> = ({ classNameName, size = "w-5 h-5", alt = "", title }) => {
  const src = resolveClassIconSrc(classNameName);
  if (!src) {
    return (
      <span
        title={title || alt || "未知职阶"}
        aria-label={alt || "未知职阶"}
        className={`${size} inline-flex items-center justify-center rounded-sm border text-[9px] font-bold leading-none shrink-0 select-none`}
        style={{
          background: "var(--bg-control)",
          borderColor: "var(--border-strong)",
          color: "var(--text-muted)",
        }}
      >
        ?
      </span>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      title={title}
      draggable={false}
      className={`${size} object-contain shrink-0 drop-shadow-[0_1px_2px_rgba(0,0,0,0.7)]`}
    />
  );
};

export const BuffCategoryIcon: React.FC<{
  category: string;
  className?: string;
}> = ({ category, className = "w-4 h-4" }) => {
  const src = BUFF_ICON_FILES[category];
  if (!src) return null;
  return (
    <img
      src={src}
      alt=""
      draggable={false}
      className={`${className} object-contain shrink-0 drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)]`}
    />
  );
};

export const GrandCrownIcon: React.FC<{ className?: string }> = ({
  className = "w-3.5 h-3.5",
}) => <Crown className={`${className} text-amber-300`} />;
