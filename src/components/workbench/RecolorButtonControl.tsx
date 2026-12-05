"use client";
import type { TargetColor } from "@/lib/db";
import { buttonColorChangeSchema } from "@/lib/recolor-task";

export default function RecolorButtonControl({ color, disabled, save }: {
  color: TargetColor; disabled: boolean;
  save: (patch: Partial<TargetColor>) => void;
}) {
  const change = color.buttonColorChange;
  return <div className="notice" data-testid="recolor-button-policy">
    <b>纽扣颜色 · {color.userConfirmedName || color.name}</b>
    <p>{change?.enabled ? "只修改本次指定的纽扣颜色，材质、光泽、形状和数量保持原样。" : "默认只改服装面料，纽扣保持底图原来的颜色和材质。"}</p>
    <label className="check-item"><input type="checkbox" disabled={disabled} checked={change?.enabled === true}
      onChange={(event) => save({ buttonColorChange: { enabled: event.target.checked } })} />本次也修改纽扣颜色</label>
    {change?.enabled && <label className="field">本次纽扣目标色号
      <input key={`${color.id}:${change.hex || "unset"}`} type="text" disabled={disabled} defaultValue={change.hex || ""} placeholder="例如 #C8A06A；不会自动采用旧颜色"
        onBlur={(event) => {
          const value = event.target.value.trim().toUpperCase();
          if (value === (change.hex || "")) return;
          if (!/^#[0-9A-F]{6}$/.test(value)) { event.target.setCustomValidity("请输入 # 加六位色号"); event.target.reportValidity(); return; }
          event.target.setCustomValidity("");
          save({ buttonColorChange: buttonColorChangeSchema.parse({ enabled: true, hex: value, colorName: value }) });
        }} />
      <span>也可以直接选色：<input type="color" disabled={disabled} aria-label="选择本次纽扣颜色" value={change.hex || "#C8A06A"}
        onChange={(event) => save({ buttonColorChange: { enabled: true, hex: event.target.value.toUpperCase(), colorName: event.target.value.toUpperCase() } })} /></span>
    </label>}
  </div>;
}
