"use client";

import { useState } from "react";
import type { PartColorOverride, TargetColor } from "@/lib/db";
import {
  PART_CONFIDENCE_CONFIRM_THRESHOLD,
  PART_RECOLOR_KEYS,
  PART_RECOLOR_PARTS,
  type PartRecolorKey,
} from "@/lib/part-recolor";
import type { Runner } from "./types";

const emptyPart = (): PartColorOverride => ({
  part: "stripe",
  colorName: "",
  confidence: 1,
  source: "manual",
  confirmed: true,
});

async function request(url: string, method: "POST" | "PUT", body?: unknown) {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "操作失败");
  return data as { notes?: string[]; unchanged?: string[] };
}

/** 只改部分颜色：识别颜色款与底图不同的部位，其余部位生成时保持底图原样。 */
export default function PartColorEditor({
  projectId,
  color,
  busy,
  run,
  refreshProject,
  canDetect,
}: {
  projectId: string;
  color: TargetColor;
  busy: boolean;
  run: Runner;
  refreshProject: () => Promise<void>;
  canDetect: boolean;
}) {
  const saved = color.partRecolor;
  const [enabled, setEnabled] = useState(saved?.enabled ?? false);
  const [parts, setParts] = useState<PartColorOverride[]>(saved?.parts ?? []);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const base = `/api/projects/${projectId}/colors/${color.id}/part-recolor`;

  function update(index: number, patch: Partial<PartColorOverride>) {
    setParts((current) =>
      current.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...patch, confirmed: true, source: "manual" } : item,
      ),
    );
    setMessage("");
  }

  async function detect() {
    setError("");
    setMessage("");
    try {
      const result = await request(base, "POST");
      await refreshProject();
      setMessage(
        ["已对比底图和参考图，识别结果已填入下方，请核对。", ...(result.notes || [])].join(" "),
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "识别失败");
    }
  }

  async function save() {
    setError("");
    setMessage("");
    try {
      await request(base, "PUT", { enabled, parts });
      await refreshProject();
      setMessage(enabled ? "已保存：生成时只改下面这些部位。" : "已保存：本款仍按整件复色。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败");
    }
  }

  return (
    <div className="part-color-editor" data-testid="part-color-editor">
      <div className="part-color-head">
        <div>
          <b>只改部分颜色</b>
          <small>
            适合条纹、领口、袖口等个别部位颜色不同的款。开启后只改下面列出的部位，衣身主体色和其他部位保持底图原样。
          </small>
        </div>
        <label className="part-color-toggle">
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy}
            onChange={(event) => {
              setEnabled(event.target.checked);
              setMessage("");
            }}
          />
          开启
        </label>
      </div>
      <div className="part-color-actions">
        <button
          type="button"
          className="secondary"
          disabled={busy || !canDetect}
          title={canDetect ? "对比底图和这个颜色款的参考图，会调用一次识别模型" : "请先上传该颜色款参考图并确认三姿势底图"}
          onClick={() => run(detect)}
        >
          识别不同的部位
        </button>
        <button
          type="button"
          className="text-button"
          disabled={busy || parts.length >= 12}
          onClick={() => setParts((current) => [...current, emptyPart()])}
        >
          ＋ 手动添加部位
        </button>
      </div>
      {parts.length === 0 ? (
        <small className="part-color-empty">还没有部位。点“识别不同的部位”自动对比，或手动添加。</small>
      ) : (
        <div className="part-color-list">
          {parts.map((item, index) => {
            const needsConfirm = !item.confirmed && item.confidence < PART_CONFIDENCE_CONFIRM_THRESHOLD;
            return (
              <div className={`part-color-row${needsConfirm ? " needs-confirm" : ""}`} key={index}>
                <select
                  value={item.part}
                  disabled={busy}
                  onChange={(event) => update(index, { part: event.target.value as PartRecolorKey })}
                  aria-label="部位"
                >
                  {PART_RECOLOR_KEYS.map((key) => (
                    <option key={key} value={key}>
                      {PART_RECOLOR_PARTS[key]}
                    </option>
                  ))}
                </select>
                <input
                  value={item.location || ""}
                  placeholder="位置，如 第2、4道条纹（可不填）"
                  disabled={busy}
                  maxLength={80}
                  onChange={(event) => update(index, { location: event.target.value })}
                  aria-label="位置"
                />
                <span className="part-color-base" title="底图原色">
                  {item.baseHex && <i style={{ background: item.baseHex }} />}
                  {item.baseColorName || item.baseHex || "底图原色"}
                </span>
                <b aria-hidden="true">→</b>
                <input
                  type="color"
                  value={item.hex || "#888888"}
                  disabled={busy}
                  onChange={(event) => update(index, { hex: event.target.value.toUpperCase() })}
                  aria-label="目标色"
                />
                <input
                  value={item.colorName}
                  placeholder="目标颜色名，如 墨绿色"
                  disabled={busy}
                  maxLength={40}
                  onChange={(event) => update(index, { colorName: event.target.value })}
                  aria-label="目标颜色名"
                />
                <span className={`part-color-confidence${needsConfirm ? " low" : ""}`}>
                  {item.source === "manual" ? "手动" : `识别 ${Math.round(item.confidence * 100)}%`}
                </span>
                {needsConfirm && (
                  <button
                    type="button"
                    className="text-button"
                    disabled={busy}
                    onClick={() => setParts((current) => current.map((part, i) => (i === index ? { ...part, confirmed: true } : part)))}
                  >
                    确认
                  </button>
                )}
                <button
                  type="button"
                  className="danger text-button"
                  disabled={busy}
                  onClick={() => setParts((current) => current.filter((_, i) => i !== index))}
                >
                  删除
                </button>
              </div>
            );
          })}
        </div>
      )}
      <div className="part-color-actions">
        <button type="button" className="primary" disabled={busy} onClick={() => run(save)}>
          保存局部换色设置
        </button>
      </div>
      {message && <div className="notice">{message}</div>}
      {error && <div className="error">{error}</div>}
    </div>
  );
}
