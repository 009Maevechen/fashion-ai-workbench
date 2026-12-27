"use client";

import { useEffect, useMemo, useState, type MouseEvent } from "react";
import type { TargetColor } from "@/lib/db";
import { previewUrl, thumbnailUrl } from "@/lib/image-url";
import {
  PART_RECOLOR_KEYS,
  PART_RECOLOR_PARTS,
  partRecolorLabel,
  type PartRecolorKey,
} from "@/lib/part-recolor";
import {
  deriveRecolorExecutionMode,
  ensureColorVariantPlan,
  groupRegionsForDisplay,
  makeSwatch,
  planRegionsToPartOverrides,
  stableRegionId,
  type RecolorRegionPlanItem,
  type RecolorVariantPlan,
} from "@/lib/recolor-region-plan";
import type { Runner } from "./types";

async function requestJson<T>(url: string, method: "POST" | "PUT", body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error || "操作失败");
  return data as T;
}

const MODE_LABELS = {
  part_only: "仅改局部 · 主体锁定",
  body_and_parts: "主体 + 局部独立改色",
  uniform_body: "整件主体换色",
} as const;

/**
 * 「智能精准复色」编辑器（前台简洁，后台精细）：
 * - 默认仅展示 3 联对照（实拍 / 底图 / 本地预览）+ 识别统计 + 3 项核心动作 + 简洁部位行；
 * - HEX、坐标框、蒙版提示与手动新增折叠进「高级参数」；
 * - 支持点选部位高亮、点击实拍图原生像素吸色、相近色双色块快速消歧、局部锁定/取消/撤销。
 */
export default function PartColorEditor({
  projectId,
  color,
  busy,
  run,
  refreshProject,
  canDetect,
  referenceImageUrl,
  basePoseImageUrl,
  onPreviewImage,
}: {
  projectId: string;
  color: TargetColor;
  busy: boolean;
  run: Runner;
  refreshProject: () => Promise<void>;
  canDetect: boolean;
  referenceImageUrl?: string;
  basePoseImageUrl?: string;
  onPreviewImage?: (url: string) => void;
}) {
  const initialPlan = useMemo(() => ensureColorVariantPlan(color), [color]);
  const [regions, setRegions] = useState<RecolorRegionPlanItem[]>(initialPlan.regions);
  const [enabled, setEnabled] = useState(
    color.partRecolor?.enabled ?? initialPlan.regions.some((r) => r.enabled),
  );
  const [historyStack, setHistoryStack] = useState<RecolorRegionPlanItem[][]>([]);
  const [selectedRegionId, setSelectedRegionId] = useState<string>(
    initialPlan.regions[0]?.regionId || "",
  );
  const [eyedropperRegionId, setEyedropperRegionId] = useState<string>("");
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string>("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const nextPlan = ensureColorVariantPlan(color);
    setRegions(nextPlan.regions);
    setEnabled(color.partRecolor?.enabled ?? nextPlan.regions.some((r) => r.enabled));
    setHistoryStack([]);
    if (!nextPlan.regions.some((r) => r.regionId === selectedRegionId)) {
      setSelectedRegionId(nextPlan.regions[0]?.regionId || "");
    }
  }, [color, selectedRegionId]);

  const partBaseUrl = `/api/projects/${projectId}/colors/${color.id}/part-recolor`;
  const mode = deriveRecolorExecutionMode(regions);
  const activeRegions = regions.filter((r) => r.enabled);
  const pendingCount = activeRegions.filter((r) => r.needsReview && !r.confirmed).length;
  const reliableUnconfirmedCount = activeRegions.filter(
    (r) => !r.confirmed && !r.needsReview && r.confidence >= 0.72,
  ).length;

  const displayGroups = useMemo(() => groupRegionsForDisplay(regions), [regions]);
  const selectedRegion = useMemo(
    () => regions.find((r) => r.regionId === selectedRegionId) || regions[0],
    [regions, selectedRegionId],
  );

  async function persistPlan(
    nextRegions: RecolorRegionPlanItem[],
    nextEnabled = enabled,
    toast?: string,
  ) {
    const nextPlan: RecolorVariantPlan = {
      ...initialPlan,
      version: 2,
      colorId: color.id,
      mode: deriveRecolorExecutionMode(nextRegions),
      regions: nextRegions,
    };
    await requestJson(partBaseUrl, "PUT", {
      enabled: nextEnabled && nextRegions.some((r) => r.enabled),
      parts: planRegionsToPartOverrides(nextRegions),
      regionPlan: nextPlan,
    });
    await refreshProject();
    if (toast) setMessage(toast);
  }

  function applyRegionChanges(
    updater: (current: RecolorRegionPlanItem[]) => RecolorRegionPlanItem[],
    nextEnabled = enabled,
    toast?: string,
  ) {
    setHistoryStack((prev) => [...prev.slice(-9), regions]);
    const next = updater(regions);
    setRegions(next);
    setMessage("");
    setError("");
    void run(() => persistPlan(next, nextEnabled, toast));
  }

  function undo() {
    if (!historyStack.length) return;
    const previous = historyStack[historyStack.length - 1];
    setHistoryStack((stack) => stack.slice(0, -1));
    setRegions(previous);
    void run(() => persistPlan(previous, enabled, "已撤销上一步修改"));
  }

  async function detect() {
    setError("");
    setMessage("");
    const res = await requestJson<{ notes?: string[]; unchanged?: string[] }>(
      partBaseUrl,
      "POST",
      { autoEnable: true },
    );
    await refreshProject();
    setMessage(res.notes?.[0] || "已完成逐区域识别，已保留人工锁定颜色。");
  }

  async function confirmAllReliable() {
    setError("");
    setMessage("");
    await requestJson(partBaseUrl, "PUT", { enabled: true, confirmReliableOnly: true });
    await refreshProject();
    setMessage("已一键确认全部可靠识别部位。");
  }

  async function previewRecolor() {
    setError("");
    setMessage("");
    const res = await requestJson<{ previewUrl: string }>(
      `/api/projects/${projectId}/colors/${color.id}/local-preview`,
      "POST",
      { poseIndex: 0 },
    );
    setLocalPreviewUrl(res.previewUrl);
    setMessage("已生成保持原面料织纹的本地复色预览。");
  }

  async function handleReferenceClick(event: MouseEvent<HTMLDivElement>) {
    if (!eyedropperRegionId) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    const targetId = eyedropperRegionId;
    setEyedropperRegionId("");
    await run(async () => {
      const sampled = await requestJson<{ hex: string; colorName?: string }>(
        `/api/projects/${projectId}/colors/${color.id}/sample-point`,
        "POST",
        { x, y },
      );
      applyRegionChanges(
        (curr) =>
          curr.map((item) =>
            item.regionId === targetId
              ? {
                  ...item,
                  targetColor: makeSwatch(sampled.colorName || item.targetColor.name, sampled.hex),
                  colorSource: "manual_region",
                  confirmed: true,
                  enabled: true,
                  needsReview: false,
                  reviewReason: undefined,
                }
              : item,
          ),
        true,
        `已从原图像素吸色：${sampled.colorName || ""} (${sampled.hex})`,
      );
    });
  }

  const effectiveRefSrc = referenceImageUrl
    ? previewUrl(referenceImageUrl)
    : color.cropImage
      ? previewUrl(color.cropImage)
      : "";

  return (
    <div className="smart-recolor-card" data-testid="part-color-editor">
      <div className="smart-recolor-top">
        <div className="smart-recolor-title-group">
          <b>🎯 智能精准复色</b>
          <span className="badge">{MODE_LABELS[mode]}</span>
          <span className="smart-recolor-stats">
            识别区域 <b>{regions.length}</b> 处 ·{" "}
            {pendingCount > 0 ? (
              <span className="warn-text">待确认 {pendingCount} 处</span>
            ) : (
              <span className="ok-text">均已可靠</span>
            )}
          </span>
        </div>
        <div className="smart-recolor-core-actions">
          <button
            type="button"
            className="secondary"
            disabled={busy || !canDetect}
            onClick={() => run(detect)}
          >
            ✨ 自动识别
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy || !basePoseImageUrl || !regions.length}
            onClick={() => run(previewRecolor)}
          >
            👁 预览复色
          </button>
          {reliableUnconfirmedCount > 0 && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => run(confirmAllReliable)}
            >
              ✓ 一键确认可靠部位 ({reliableUnconfirmedCount})
            </button>
          )}
          {historyStack.length > 0 && (
            <button type="button" className="text-button" disabled={busy} onClick={undo}>
              ↶ 撤销
            </button>
          )}
        </div>
      </div>

      {/* 三联直观对照：实拍取色（带点击吸色与区域框高亮） · 原始底图 · 本地纹理预览 */}
      {(effectiveRefSrc || basePoseImageUrl || localPreviewUrl) && (
        <div className="smart-recolor-visual-strip">
          <div className="smart-visual-card">
            <div className="smart-visual-head">
              <span>商品实拍</span>
              {eyedropperRegionId && <small className="pick-tip">请直接点击实拍图上的目标颜色</small>}
            </div>
            {effectiveRefSrc ? (
              <div
                className={`smart-visual-frame${eyedropperRegionId ? " picking" : ""}`}
                onClick={handleReferenceClick}
              >
                <img src={effectiveRefSrc} alt="商品实拍" />
                {selectedRegion?.sampleBox && (
                  <div
                    className="smart-region-highlight"
                    style={{
                      left: `${selectedRegion.sampleBox.x * 100}%`,
                      top: `${selectedRegion.sampleBox.y * 100}%`,
                      width: `${selectedRegion.sampleBox.width * 100}%`,
                      height: `${selectedRegion.sampleBox.height * 100}%`,
                    }}
                  />
                )}
                {selectedRegion?.samplePoints?.map((pt, idx) => (
                  <i
                    key={idx}
                    className="smart-sample-dot"
                    style={{
                      left: `${pt.x * 100}%`,
                      top: `${pt.y * 100}%`,
                      background: pt.hex,
                    }}
                    title={`取样点 ${idx + 1}: ${pt.hex}`}
                  />
                ))}
              </div>
            ) : (
              <div className="smart-visual-empty">未传实拍图</div>
            )}
          </div>

          <div className="smart-visual-card">
            <div className="smart-visual-head">
              <span>原始底图</span>
              {selectedRegion && (
                <small>{selectedRegion.location || partRecolorLabel(selectedRegion.part)}</small>
              )}
            </div>
            {basePoseImageUrl ? (
              <div
                className="smart-visual-frame"
                onClick={() => onPreviewImage?.(basePoseImageUrl)}
              >
                <img src={thumbnailUrl(basePoseImageUrl, 480)} alt="原始底图" />
              </div>
            ) : (
              <div className="smart-visual-empty">等待确认底图</div>
            )}
          </div>

          <div className="smart-visual-card">
            <div className="smart-visual-head">
              <span>复色预览</span>
              {localPreviewUrl && <small>已保原织纹</small>}
            </div>
            {localPreviewUrl ? (
              <div
                className="smart-visual-frame"
                onClick={() => onPreviewImage?.(localPreviewUrl)}
              >
                <img src={localPreviewUrl} alt="复色预览" />
              </div>
            ) : (
              <div className="smart-visual-empty">点「👁 预览复色」快速查看效果</div>
            )}
          </div>
        </div>
      )}

      {/* 极简区域列表：同色装饰（如 领口·袖口·下摆）自动合并成一组，仅展示部位名、原色→目标色、状态与锁定/取消 */}
      {displayGroups.length === 0 ? (
        <div className="part-color-empty">暂无识别区域，点击「✨ 自动识别」从实拍自动提取。</div>
      ) : (
        <div className="smart-region-list">
          {displayGroups.map((group) => {
            const expanded = !group.isGrouped || expandedGroups.has(group.groupId);
            const primary = group.primaryItem;
            const rowsToRender = expanded ? group.items : [];
            return (
              <div key={group.groupId} className="smart-region-group">
                {group.isGrouped && (
                  <div
                    className={`smart-region-row${primary.needsReview && !primary.confirmed ? " warn" : ""}`}
                    onClick={() => setSelectedRegionId(primary.regionId)}
                  >
                    <div className="smart-region-name">
                      <b>{group.label}</b>
                      <small>同色合并（共 {group.items.length} 处）</small>
                    </div>
                    <div className="smart-swatch-pair">
                      <span
                        className="smart-dot"
                        style={{ background: primary.originalColor.hex || "#E5E0D5" }}
                        title={`原色：${primary.originalColor.name}`}
                      />
                      <span aria-hidden="true">→</span>
                      <input
                        type="color"
                        value={primary.targetColor.hex || "#888888"}
                        disabled={busy || primary.locked}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(event) => {
                          const hex = event.target.value.toUpperCase();
                          const ids = new Set(group.items.map((i) => i.regionId));
                          applyRegionChanges(
                            (curr) =>
                              curr.map((item) =>
                                ids.has(item.regionId)
                                  ? {
                                      ...item,
                                      targetColor: makeSwatch(item.targetColor.name, hex),
                                      colorSource: "manual_region",
                                      confirmed: true,
                                      needsReview: false,
                                    }
                                  : item,
                              ),
                            true,
                          );
                        }}
                      />
                      <span className="smart-color-label">{primary.targetColor.name}</span>
                    </div>
                    <div className="smart-row-actions" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="text-button"
                        onClick={() =>
                          setExpandedGroups((prev) => {
                            const next = new Set(prev);
                            if (next.has(group.groupId)) next.delete(group.groupId);
                            else next.add(group.groupId);
                            return next;
                          })
                        }
                      >
                        {expanded ? "收起分开调" : "展开单独调"}
                      </button>
                    </div>
                  </div>
                )}

                {rowsToRender.map((item) => {
                  const isSelected = selectedRegion?.regionId === item.regionId;
                  const label = item.bandOrStripeIndex
                    ? `${partRecolorLabel(item.part)}（${item.bandOrStripeIndex}）`
                    : item.location || partRecolorLabel(item.part);
                  return (
                    <div
                      key={item.regionId}
                      className={`smart-region-row${isSelected ? " selected" : ""}${item.needsReview && !item.confirmed ? " warn" : ""}${!item.enabled ? " cancelled" : ""}`}
                      onClick={() => setSelectedRegionId(item.regionId)}
                    >
                      <div className="smart-region-name">
                        <b>{label}</b>
                        <span
                          className={`smart-status-pill ${
                            !item.enabled
                              ? "muted"
                              : item.locked
                                ? "locked"
                                : item.needsReview && !item.confirmed
                                  ? "warn"
                                  : "ok"
                          }`}
                        >
                          {!item.enabled
                            ? "已取消"
                            : item.locked
                              ? "已锁定"
                              : item.needsReview && !item.confirmed
                                ? "待核对"
                                : "已确认"}
                        </span>
                        {item.reviewReason && !item.confirmed && item.enabled && (
                          <small className="warn-text">{item.reviewReason}</small>
                        )}
                      </div>

                      <div className="smart-swatch-pair" onClick={(e) => e.stopPropagation()}>
                        <span
                          className="smart-dot"
                          style={{ background: item.originalColor.hex || "#E5E0D5" }}
                          title={`原色：${item.originalColor.name}`}
                        />
                        <span aria-hidden="true">→</span>
                        <input
                          type="color"
                          value={item.targetColor.hex || "#888888"}
                          disabled={busy || item.locked || !item.enabled}
                          onChange={(event) => {
                            const hex = event.target.value.toUpperCase();
                            applyRegionChanges(
                              (curr) =>
                                curr.map((r) =>
                                  r.regionId === item.regionId
                                    ? {
                                        ...r,
                                        targetColor: makeSwatch(r.targetColor.name, hex),
                                        colorSource: "manual_region",
                                        confirmed: true,
                                        needsReview: false,
                                        reviewReason: undefined,
                                      }
                                    : r,
                                ),
                              true,
                            );
                          }}
                        />
                        <span className="smart-color-label">{item.targetColor.name}</span>
                        {item.candidateSwatches && item.needsReview && !item.confirmed && (
                          <span className="smart-disambig-picks">
                            {item.candidateSwatches.map((cand) => (
                              <button
                                key={cand.hex}
                                type="button"
                                className="smart-cand-chip"
                                disabled={busy}
                                onClick={() =>
                                  applyRegionChanges(
                                    (curr) =>
                                      curr.map((r) =>
                                        r.regionId === item.regionId
                                          ? {
                                              ...r,
                                              targetColor: makeSwatch(cand.name, cand.hex),
                                              colorSource: "manual_region",
                                              confirmed: true,
                                              needsReview: false,
                                              reviewReason: undefined,
                                            }
                                          : r,
                                      ),
                                    true,
                                    `已选择 ${cand.name}`,
                                  )
                                }
                              >
                                <i style={{ background: cand.hex }} />
                                {cand.name}
                              </button>
                            ))}
                          </span>
                        )}
                      </div>

                      <div className="smart-row-actions" onClick={(e) => e.stopPropagation()}>
                        {effectiveRefSrc && item.enabled && !item.locked && (
                          <button
                            type="button"
                            className="text-button"
                            disabled={busy}
                            onClick={() =>
                              setEyedropperRegionId((curr) =>
                                curr === item.regionId ? "" : item.regionId,
                              )
                            }
                          >
                            {eyedropperRegionId === item.regionId ? "取消吸色" : "吸取实拍色"}
                          </button>
                        )}
                        {item.enabled && item.needsReview && !item.confirmed && (
                          <button
                            type="button"
                            className="text-button"
                            disabled={busy}
                            onClick={() =>
                              applyRegionChanges(
                                (curr) =>
                                  curr.map((r) =>
                                    r.regionId === item.regionId
                                      ? { ...r, confirmed: true, needsReview: false, reviewReason: undefined }
                                      : r,
                                  ),
                                true,
                              )
                            }
                          >
                            确认
                          </button>
                        )}
                        <button
                          type="button"
                          className="text-button"
                          disabled={busy}
                          onClick={() =>
                            applyRegionChanges((curr) =>
                              curr.map((r) =>
                                r.regionId === item.regionId
                                  ? { ...r, locked: !r.locked, confirmed: true }
                                  : r,
                              ),
                            )
                          }
                        >
                          {item.locked ? "解锁" : "锁定"}
                        </button>
                        <button
                          type="button"
                          className="text-button"
                          disabled={busy}
                          onClick={() =>
                            applyRegionChanges((curr) =>
                              curr.map((r) =>
                                r.regionId === item.regionId
                                  ? { ...r, enabled: !r.enabled, locked: !r.enabled ? r.locked : true }
                                  : r,
                              ),
                            )
                          }
                        >
                          {item.enabled ? "取消该区" : "恢复"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}

      {/* 默认折叠高级参数、HEX、取样坐标与手动添加 */}
      <details className="studio-disclosure smart-recolor-advanced">
        <summary>
          <span>高级参数 · HEX色号、取样坐标与手动添加部位</span>
          <span>展开</span>
        </summary>
        <div className="smart-advanced-body">
          <div className="smart-advanced-add">
            <button
              type="button"
              className="secondary"
              disabled={busy || regions.length >= 16}
              onClick={() => {
                const newItem: RecolorRegionPlanItem = {
                  regionId: stableRegionId("stripe", undefined, undefined, regions.length),
                  part: "stripe",
                  location: "新增局部",
                  originalColor: makeSwatch("底图原色"),
                  targetColor: makeSwatch("自定义色", "#333333"),
                  colorSource: "manual_region",
                  confirmed: true,
                  locked: true,
                  enabled: true,
                  visibility: "visible",
                  evidenceQuality: "high",
                  needsReview: false,
                  confidence: 1,
                };
                applyRegionChanges((curr) => [...curr, newItem], true, "已添加自定义区域");
              }}
            >
              ＋ 手动添加部位
            </button>
          </div>
          {regions.map((item) => (
            <div key={`adv-${item.regionId}`} className="smart-adv-row">
              <select
                value={item.part}
                disabled={busy || item.locked}
                onChange={(e) => {
                  const nextPart = e.target.value as PartRecolorKey;
                  applyRegionChanges((curr) =>
                    curr.map((r) => (r.regionId === item.regionId ? { ...r, part: nextPart } : r)),
                  );
                }}
              >
                {PART_RECOLOR_KEYS.map((key) => (
                  <option key={key} value={key}>
                    {PART_RECOLOR_PARTS[key]}
                  </option>
                ))}
              </select>
              <input
                type="text"
                defaultValue={item.location || ""}
                placeholder="部位细分描述"
                disabled={busy || item.locked}
                onBlur={(e) => {
                  const val = e.target.value.trim();
                  if (val !== (item.location || "")) {
                    applyRegionChanges((curr) =>
                      curr.map((r) => (r.regionId === item.regionId ? { ...r, location: val } : r)),
                    );
                  }
                }}
              />
              <input
                type="text"
                defaultValue={item.targetColor.hex || ""}
                placeholder="#HEX"
                maxLength={7}
                disabled={busy || item.locked}
                onBlur={(e) => {
                  const val = e.target.value.trim().toUpperCase();
                  if (/^#[0-9A-F]{6}$/.test(val) && val !== item.targetColor.hex) {
                    applyRegionChanges((curr) =>
                      curr.map((r) =>
                        r.regionId === item.regionId
                          ? {
                              ...r,
                              targetColor: makeSwatch(r.targetColor.name, val),
                              colorSource: "manual_region",
                              confirmed: true,
                            }
                          : r,
                      ),
                    );
                  }
                }}
              />
              <small className="muted-meta">
                ID:{item.regionId} · 来源:{item.colorSource} · 证据:{item.evidenceQuality}
                {item.referenceVersion ? ` (${item.referenceVersion.width}×${item.referenceVersion.height})` : ""}
              </small>
            </div>
          ))}
        </div>
      </details>

      {message && <div className="notice">{message}</div>}
      {error && <div className="error">{error}</div>}
    </div>
  );
}
