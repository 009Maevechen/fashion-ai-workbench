"use client";

import { useEffect, useState, type MouseEvent as ReactMouseEvent } from "react";
import type { Project, TargetColor } from "@/lib/db";
import {
  RECOLOR_ZONES,
  RECOLOR_ZONE_KEYS,
  sourceKindLabel,
  type CalibratedVariantPalette,
  type PoseZoneOverride,
  type RecolorAcceptanceReport,
  type RecolorZoneKey,
  type ZoneColorSourceKind,
} from "@/lib/recolor-calibration-types";
import InpaintEditor, { type InpaintMask } from "./InpaintEditor";

const blobToDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("蒙版读取失败"));
    reader.readAsDataURL(blob);
  });

export default function RecolorCalibrationStudio({
  project,
  color,
  selectedSlots,
  onProjectUpdated,
}: {
  project: Project;
  color: TargetColor;
  selectedSlots: number[];
  onProjectUpdated?: (project: Project) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [palette, setPalette] = useState<CalibratedVariantPalette | null>(null);
  const [poseUrls, setPoseUrls] = useState<string[]>([]);
  const [referenceUrl, setReferenceUrl] = useState<string | null>(null);
  const [structureMode, setStructureMode] = useState<string>("same_style");
  const [reusedMasksFrom, setReusedMasksFrom] = useState<string | null>(null);

  const [activeZone, setActiveZone] = useState<RecolorZoneKey>("top_body");
  const [activeSlot, setActiveSlot] = useState<number>(1);
  const [samplingMode, setSamplingMode] = useState<boolean>(false);
  const [pendingPoints, setPendingPoints] = useState<Array<{ x: number; y: number }>>([]);
  const [highlightActiveMask, setHighlightActiveMask] = useState<boolean>(true);
  const [loupeMode, setLoupeMode] = useState<"split" | "before" | "after">("split");

  const [maskEditorTarget, setMaskEditorTarget] = useState<
    RecolorZoneKey | "protect" | null
  >(null);
  const [editedMask, setEditedMask] = useState<InpaintMask>({
    blob: null,
    hasMask: false,
  });

  // 同部位放大对照状态
  const [loupeZoom, setLoupeZoom] = useState<number>(2.2);
  const [loupePos, setLoupePos] = useState<{ x: number; y: number }>({
    x: 0.5,
    y: 0.35,
  });

  // 单姿单部位微调状态（例如只校正姿势 2 的裤身）
  const [singleFixTarget, setSingleFixTarget] = useState<{
    slot: number;
    zone: RecolorZoneKey;
  } | null>(null);

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError("");
      setFeedback("");
      setMaskEditorTarget(null);
      setSingleFixTarget(null);
      try {
        const res = await fetch(
          `/api/projects/${project.id}/colors/${color.id}/calibration`,
        );
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "读取校准配置失败");
        if (!cancelled) {
          setPalette(data.palette);
          setPoseUrls(data.poseUrls || []);
          setReferenceUrl(data.referenceUrl || null);
          setStructureMode(data.structureMode || "same_style");
          setReusedMasksFrom(data.reusedMasksFrom || null);
          setActiveSlot(data.palette?.calibrationSlot || 1);
        }
      } catch (cause) {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : "读取校准配置失败");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [project.id, color.id]);

  async function callCalibration(body: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch(
        `/api/projects/${project.id}/colors/${color.id}/calibration`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "校准请求失败");
      if (data.palette) setPalette(data.palette);
      if (data.project) onProjectUpdated?.(data.project);
      return data;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "校准操作失败");
      return null;
    } finally {
      setBusy(false);
    }
  }

  function updateZoneLocal(
    zone: RecolorZoneKey,
    patch: Partial<CalibratedVariantPalette["zones"][RecolorZoneKey]>,
  ) {
    setPalette((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        zones: {
          ...prev.zones,
          [zone]: {
            ...prev.zones[zone],
            ...patch,
          },
        },
      };
    });
  }

  function updatePoseOverrideLocal(
    slot: number,
    zone: RecolorZoneKey,
    patch: PoseZoneOverride,
  ) {
    setPalette((prev) => {
      if (!prev) return prev;
      const currentPose = prev.poses[slot] || {
        slot,
        baseUrl: poseUrls[slot - 1] || "",
        zoneMasks: {},
      };
      return {
        ...prev,
        poses: {
          ...prev.poses,
          [slot]: {
            ...currentPose,
            zoneOverrides: {
              ...(currentPose.zoneOverrides || {}),
              [zone]: {
                ...(currentPose.zoneOverrides?.[zone] || {}),
                ...patch,
              },
            },
          },
        },
      };
    });
  }

  async function handleSavePalette(message = "已保存并锁定本款多部位目标色") {
    if (!palette) return;
    const data = await callCalibration({ action: "save_palette", palette });
    if (data) setFeedback(message);
  }

  async function handleReferenceClick(event: ReactMouseEvent<HTMLImageElement>) {
    if (!samplingMode || !palette) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    const nextPoints = [...pendingPoints, { x, y }].slice(-6);
    setPendingPoints(nextPoints);

    const data = await callCalibration({
      action: "sample_reference_point",
      zone: activeZone,
      points: nextPoints,
      sourceKind:
        palette.referenceStandardKind === "color_card"
          ? "color_card"
          : "manual_confirmed",
    });
    if (data?.sampled) {
      setFeedback(
        `已从实拍多点中间调取样「${RECOLOR_ZONES[activeZone]}」：${data.sampled.hex}（共 ${nextPoints.length} 个取色点）`,
      );
    }
  }

  async function handleAutoSampleZones(force = false) {
    const data = await callCalibration({ action: "auto_sample_zones", force });
    if (!data) return;
    if (data.reusedCache) {
      setFeedback("参考图与取色范围未变化，已直接复用已有分部位取色结果（避免重复识别）。");
    } else {
      setFeedback(
        `已从本款原图像素自动取样 ${(data.sampledZones || []).length} 个部位（已人工锁定的部位保持不变）。`,
      );
    }
  }

  async function handleAutoDetectMasks(slots: number[]) {
    const data = await callCalibration({ action: "auto_detect_masks", slots });
    if (data) {
      setFeedback(
        `已自动识别姿势 ${slots.join("、")} 的分区蒙版（保留原条纹结构，排除背景与金扣），可点击任意部位微调或直接预览。`,
      );
    }
  }

  async function handleSaveEditedMask() {
    if (!maskEditorTarget) return;
    const maskDataUrl =
      editedMask.hasMask && editedMask.blob
        ? await blobToDataUrl(editedMask.blob)
        : null;
    const data = await callCalibration({
      action: "save_zone_mask",
      slot: activeSlot,
      target: maskEditorTarget,
      maskDataUrl,
    });
    if (data) {
      setFeedback(
        `已保存姿势 ${activeSlot} 的${maskEditorTarget === "protect" ? "保护区" : RECOLOR_ZONES[maskEditorTarget]}蒙版`,
      );
      setMaskEditorTarget(null);
    }
  }

  async function handlePreviewPose(slot = activeSlot) {
    if (!palette) return;
    await callCalibration({ action: "save_palette", palette });
    const data = await callCalibration({
      action: "preview_pose",
      slot,
      featherRadius: 2,
    });
    if (data?.previewUrl) {
      setFeedback(
        `姿势 ${slot} 校准预览已生成（无损 PNG，保护区差异 ${data.poseAcceptance?.outsideDiffPixels ?? 0} 像素）。请用下方放大镜核对布纹与条纹边界。`,
      );
    }
  }

  async function handleApplyToSelectedPoses() {
    if (!palette) return;
    const slots = selectedSlots.length
      ? selectedSlots
      : poseUrls.map((_, i) => i + 1);
    await callCalibration({ action: "save_palette", palette });
    const data = await callCalibration({
      action: "apply_to_poses",
      slots,
      featherRadius: 2,
    });
    if (data?.acceptance) {
      const report = data.acceptance as RecolorAcceptanceReport;
      setFeedback(
        `已将本款锁定配色应用到姿势 ${slots.join("、")}！综合验收：${
          report.overallStatus === "passed"
            ? "通过"
            : report.overallStatus === "needs_review"
              ? "待复核（请查看下方具体部位提示）"
              : "待修（请查看质感或保护区提示）"
        }`,
      );
      window.dispatchEvent(new Event("workbench:refresh"));
    }
  }

  if (loading || !palette) {
    return (
      <section className="card recolor-calibration-studio">
        <p className="notice">正在加载分区质感复色与多部位校准面板…</p>
      </section>
    );
  }

  const activeSpec = palette.zones[activeZone];
  const currentPose = palette.poses[activeSlot];
  const baseUrl = currentPose?.baseUrl || poseUrls[activeSlot - 1] || "";
  const previewUrl = currentPose?.previewUrl || currentPose?.savedOutputUrl || "";
  const acceptance = palette.lastAcceptance;

  return (
    <section className="card recolor-calibration-studio" aria-label="分区保质感复色校准台">
      <div className="recolor-cal-head">
        <div>
          <span className="eyebrow">PARTITIONED TEXTURE-PRESERVING RECOLOR</span>
          <h3>分区保质感复色与三姿一致性校准（先校准一张，再发整批）</h3>
          <small>
            左列确认本款各部位目标色并人工锁定；右列按姿势核对蒙版、放大检查针织布纹与褶皱，确认后再同步到全部选中姿势。
          </small>
        </div>
        <div className="recolor-cal-standard">
          <label className="field">
            颜色验收基准
            <select
              value={palette.referenceStandardKind}
              onChange={(e) =>
                setPalette({
                  ...palette,
                  referenceStandardKind: e.target
                    .value as CalibratedVariantPalette["referenceStandardKind"],
                })
              }
            >
              <option value="color_card">标准商品色卡（优先）</option>
              <option value="neutral_photo">中性光线实拍</option>
              <option value="hanging_photo_estimate">挂拍实拍预估（需人工确认）</option>
            </select>
          </label>
        </div>
      </div>

      {structureMode === "different_style" && (
        <div className="inpaint-qc-issues">
          <b>检测到该色款实拍为不同版型</b>
          <span>
            不同版型不建议直接在原上身图上强行分区调色，建议先用该款实拍重新建立独立的换装底图，再按本款配色出图。
          </span>
        </div>
      )}

      {feedback && (
        <div className="external-repair-feedback" role="status">
          {feedback}
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}

      <div className="recolor-cal-split">
        {/* 左列：实拍参考图与六大部位目标色锁定 */}
        <div className="recolor-cal-left">
          <div className="recolor-cal-subhead">
            <b>1. 本款实拍取色与多部位目标色</b>
            <div className="external-repair-inline-actions">
              <button
                type="button"
                className="secondary"
                disabled={busy || !referenceUrl}
                onClick={() => void handleAutoSampleZones(false)}
              >
                ✨ 自动分部位取色
              </button>
              <button
                type="button"
                className={samplingMode ? "primary" : "secondary"}
                onClick={() => {
                  setSamplingMode((v) => !v);
                  setPendingPoints([]);
                }}
              >
                {samplingMode
                  ? `退出「${RECOLOR_ZONES[activeZone]}」点选`
                  : `🎯 点图取「${RECOLOR_ZONES[activeZone]}」`}
              </button>
            </div>
          </div>

          {referenceUrl ? (
            <div className="recolor-cal-ref-wrap">
              <div className="recolor-cal-ref-stage">
                <img
                  src={referenceUrl}
                  alt={`${color.name} 参考实拍`}
                  className={samplingMode ? "sampling" : ""}
                  onClick={handleReferenceClick}
                />
                {(activeSpec.samplePoints || []).map((pt, i) => (
                  <span
                    key={`${pt.x}-${pt.y}-${i}`}
                    className="recolor-sample-pin"
                    style={{
                      left: `${pt.x * 100}%`,
                      top: `${pt.y * 100}%`,
                      background: pt.hex,
                    }}
                    title={`取色点 ${i + 1}：${pt.hex}`}
                  />
                ))}
              </div>
              <small className="inpaint-hint">
                {samplingMode
                  ? "在上方实拍图当前部位的可见面料中间调连续点 2–4 下（避开衣架、背景、强反光和重阴影），自动计算稳健中位色。"
                  : "已优先使用本款独立参考/框选图，显示当前选中部位的取色点与来源。"}
              </small>
            </div>
          ) : (
            <p className="notice">当前色款暂无独立参考图，可直接在下方手动输入 HEX 或先上传实拍图。</p>
          )}

          <div className="recolor-zone-list">
            {RECOLOR_ZONE_KEYS.map((zone) => {
              const spec = palette.zones[zone];
              const isSelected = activeZone === zone;
              return (
                <div
                  key={zone}
                  className={`recolor-zone-row ${isSelected ? "active" : ""}`}
                  onClick={() => {
                    setActiveZone(zone);
                    setPendingPoints([]);
                  }}
                >
                  <span
                    className="recolor-zone-swatch"
                    style={{ background: spec.targetHex }}
                  />
                  <div className="recolor-zone-info">
                    <div>
                      <b>{spec.label}</b>
                      <code>{spec.targetHex}</code>
                      <span
                        className={`badge ${
                          spec.status === "confirmed"
                            ? "success"
                            : spec.status === "skipped"
                              ? ""
                              : "wait"
                        }`}
                      >
                        {spec.status === "confirmed"
                          ? "已锁定"
                          : spec.status === "provisional"
                            ? "暂定推测"
                            : spec.status === "skipped"
                              ? "跳过"
                              : "待确认"}
                      </span>
                    </div>
                    <small>{spec.sourceLabel}</small>
                    {spec.ambiguityWarning && !spec.manualLocked && (
                      <small className="recolor-ambiguity">
                        ⚠ {spec.ambiguityWarning}
                      </small>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* 当前选中部位精调与锁定控制 */}
          <div className="recolor-zone-editor">
            <div className="recolor-cal-subhead">
              <b>精调部位：{activeSpec.label}</b>
              <label className="external-repair-checkbox inline">
                <input
                  type="checkbox"
                  checked={activeSpec.manualLocked}
                  onChange={(e) =>
                    updateZoneLocal(activeZone, {
                      manualLocked: e.target.checked,
                      status: e.target.checked ? "confirmed" : "needs_confirm",
                      sourceKind: e.target.checked
                        ? "manual_confirmed"
                        : activeSpec.sourceKind,
                      sourceLabel: e.target.checked
                        ? sourceKindLabel("manual_confirmed")
                        : activeSpec.sourceLabel,
                    })
                  }
                />
                <span>人工锁定（重估色时保留此值）</span>
              </label>
            </div>

            <div className="recolor-zone-controls-grid">
              <label className="field">
                目标 HEX
                <div className="recolor-hex-pair">
                  <input
                    type="color"
                    value={activeSpec.targetHex}
                    onChange={(e) =>
                      updateZoneLocal(activeZone, {
                        targetHex: e.target.value.toUpperCase(),
                        manualLocked: true,
                        status: "confirmed",
                        sourceKind: "manual_confirmed",
                        sourceLabel: sourceKindLabel("manual_confirmed"),
                      })
                    }
                  />
                  <input
                    type="text"
                    value={activeSpec.targetHex}
                    onChange={(e) =>
                      updateZoneLocal(activeZone, {
                        targetHex: e.target.value.toUpperCase(),
                      })
                    }
                  />
                </div>
              </label>

              <label className="field">
                来源 / 遮挡策略
                <select
                  value={activeSpec.sourceKind}
                  onChange={(e) => {
                    const kind = e.target.value as ZoneColorSourceKind;
                    updateZoneLocal(activeZone, {
                      sourceKind: kind,
                      sourceLabel: sourceKindLabel(kind),
                      status:
                        kind === "occluded_skip" || kind === "keep_original"
                          ? "skipped"
                          : kind === "inferred_same_variant"
                            ? "provisional"
                            : kind === "manual_confirmed" || kind === "color_card"
                              ? "confirmed"
                              : "needs_confirm",
                      manualLocked:
                        kind === "manual_confirmed" || kind === "color_card",
                    });
                  }}
                >
                  <option value="manual_confirmed">人工确认锁定</option>
                  <option value="color_card">标准商品色卡</option>
                  <option value="neutral_photo">中性光实拍</option>
                  <option value="hanging_photo_estimate">挂拍实拍预估</option>
                  <option value="inferred_same_variant">
                    遮挡部位 · 同款暂定推测
                  </option>
                  <option value="keep_original">保留底图原色</option>
                  <option value="occluded_skip">完全遮挡直接跳过</option>
                </select>
              </label>
            </div>

            <div className="recolor-sliders">
              <label className="inpaint-zoom">
                明度微调
                <input
                  type="range"
                  min={-25}
                  max={25}
                  value={activeSpec.luminanceShift}
                  onChange={(e) =>
                    updateZoneLocal(activeZone, {
                      luminanceShift: Number(e.target.value),
                    })
                  }
                />
                <span>{activeSpec.luminanceShift}</span>
              </label>
              <label className="inpaint-zoom">
                饱和度微调
                <input
                  type="range"
                  min={-40}
                  max={40}
                  value={activeSpec.saturationShift}
                  onChange={(e) =>
                    updateZoneLocal(activeZone, {
                      saturationShift: Number(e.target.value),
                    })
                  }
                />
                <span>{activeSpec.saturationShift}%</span>
              </label>
              <label className="inpaint-zoom">
                色相微调
                <input
                  type="range"
                  min={-20}
                  max={20}
                  value={activeSpec.hueShift}
                  onChange={(e) =>
                    updateZoneLocal(activeZone, {
                      hueShift: Number(e.target.value),
                    })
                  }
                />
                <span>{activeSpec.hueShift}°</span>
              </label>
            </div>

            <div className="external-repair-actions-row">
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => void handleSavePalette()}
              >
                💾 保存并锁定本款目标色
              </button>
            </div>
          </div>
        </div>

        {/* 右列：底图、分区蒙版、单张校准预览与放大对照 */}
        <div className="recolor-cal-right">
          <div className="recolor-cal-subhead">
            <b>2. 单姿校准、分区蒙版与同部位放大对照</b>
            <div className="external-repair-compare-tabs">
              {poseUrls.map((_, idx) => {
                const slot = idx + 1;
                return (
                  <button
                    key={slot}
                    type="button"
                    className={activeSlot === slot ? "active" : ""}
                    onClick={() => {
                      setActiveSlot(slot);
                      setMaskEditorTarget(null);
                    }}
                  >
                    姿势 {slot}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="external-repair-actions-row">
            <button
              type="button"
              className="secondary"
              disabled={busy || !baseUrl}
              onClick={() => void handleAutoDetectMasks([activeSlot])}
            >
              ✨ 自动识别姿势 {activeSlot} 分区蒙版
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy || !poseUrls.length}
              onClick={() =>
                void handleAutoDetectMasks(poseUrls.map((_, i) => i + 1))
              }
            >
              ✨ 一键识别全部三姿势蒙版
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy || !baseUrl}
              onClick={() =>
                setMaskEditorTarget(
                  maskEditorTarget === activeZone ? null : activeZone,
                )
              }
            >
              🖌 编辑「{RECOLOR_ZONES[activeZone]}」蒙版
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy || !baseUrl}
              onClick={() =>
                setMaskEditorTarget(
                  maskEditorTarget === "protect" ? null : "protect",
                )
              }
            >
              🛡 涂抹保护区（扣除头发/手/包/纽扣）
            </button>
          </div>

          {maskEditorTarget && baseUrl && (
            <div className="recolor-mask-editor-box">
              <div className="recolor-cal-subhead">
                <b>
                  正在编辑姿势 {activeSlot} ·{" "}
                  {maskEditorTarget === "protect"
                    ? "保护区蒙版（涂抹区域绝不改色）"
                    : `${RECOLOR_ZONES[maskEditorTarget]}蒙版`}
                </b>
                <div className="external-repair-inline-actions">
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => void handleSaveEditedMask()}
                  >
                    保存此蒙版
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setMaskEditorTarget(null)}
                  >
                    取消
                  </button>
                </div>
              </div>
              <InpaintEditor
                src={baseUrl}
                initialMask={
                  maskEditorTarget === "protect"
                    ? currentPose?.protectMaskUrl || null
                    : currentPose?.zoneMasks?.[maskEditorTarget] || null
                }
                hint="支持画笔、橡皮擦、撤销与缩放；边缘过渡仅限制在蒙版内，蒙版外严格保持原图。"
                onChange={setEditedMask}
              />
            </div>
          )}

          {/* 同部位放大对照（底图 vs 复色预览 + 双侧同步蒙版高亮 + 前后切换） */}
          {baseUrl && (
            <div className="recolor-loupe-panel">
              <div className="recolor-cal-subhead">
                <b>
                  同部位放大对照 · 当前高亮：{RECOLOR_ZONES[activeZone]}
                  {reusedMasksFrom ? `（已复用「${reusedMasksFrom}」核对蒙版）` : ""}
                </b>
                <div className="external-repair-inline-actions">
                  <div className="external-repair-compare-tabs">
                    <button
                      type="button"
                      className={loupeMode === "split" ? "active" : ""}
                      onClick={() => setLoupeMode("split")}
                    >
                      左右对照
                    </button>
                    <button
                      type="button"
                      className={loupeMode === "before" ? "active" : ""}
                      onClick={() => setLoupeMode("before")}
                    >
                      只看原图
                    </button>
                    <button
                      type="button"
                      className={loupeMode === "after" ? "active" : ""}
                      disabled={!previewUrl}
                      onClick={() => setLoupeMode("after")}
                    >
                      只看复色
                    </button>
                  </div>
                  <label className="external-repair-checkbox inline">
                    <input
                      type="checkbox"
                      checked={highlightActiveMask}
                      onChange={(e) => setHighlightActiveMask(e.target.checked)}
                    />
                    <span>高亮当前部位蒙版</span>
                  </label>
                  <label className="inpaint-zoom">
                    放大
                    <input
                      type="range"
                      min={1}
                      max={3.5}
                      step={0.25}
                      value={loupeZoom}
                      onChange={(e) => setLoupeZoom(Number(e.target.value))}
                    />
                    <span>{Math.round(loupeZoom * 100)}%</span>
                  </label>
                </div>
              </div>
              <div
                className={`recolor-loupe-grid ${loupeMode !== "split" ? "single" : ""}`}
              >
                {loupeMode !== "after" && (
                  <figure>
                    <div
                      className="recolor-loupe-viewport"
                      onClick={(e) => {
                        const r = e.currentTarget.getBoundingClientRect();
                        setLoupePos({
                          x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
                          y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
                        });
                      }}
                    >
                      <img
                        src={baseUrl}
                        alt={`姿势 ${activeSlot} 原图底图`}
                        style={{
                          transformOrigin: `${loupePos.x * 100}% ${loupePos.y * 100}%`,
                          transform: `scale(${loupeZoom})`,
                        }}
                      />
                      {highlightActiveMask && currentPose?.zoneMasks?.[activeZone] && (
                        <img
                          src={currentPose.zoneMasks[activeZone]}
                          alt={`${RECOLOR_ZONES[activeZone]} 蒙版高亮`}
                          className="recolor-loupe-mask-highlight"
                          style={{
                            transformOrigin: `${loupePos.x * 100}% ${loupePos.y * 100}%`,
                            transform: `scale(${loupeZoom})`,
                          }}
                        />
                      )}
                    </div>
                    <figcaption>姿势 {activeSlot} · 原图底图</figcaption>
                  </figure>
                )}
                {loupeMode !== "before" && (
                  <figure>
                    <div className="recolor-loupe-viewport">
                      {previewUrl ? (
                        <img
                          src={previewUrl}
                          alt={`姿势 ${activeSlot} 复色校准预览`}
                          style={{
                            transformOrigin: `${loupePos.x * 100}% ${loupePos.y * 100}%`,
                            transform: `scale(${loupeZoom})`,
                          }}
                        />
                      ) : (
                        <div className="recolor-loupe-empty">
                          点击下方「校准预览当前姿势」查看保质感无损合成结果
                        </div>
                      )}
                    </div>
                    <figcaption>姿势 {activeSlot} · 分区保质感预览</figcaption>
                  </figure>
                )}
              </div>
            </div>
          )}

          <div className="external-repair-actions-row">
            <button
              type="button"
              className="secondary"
              disabled={busy || !baseUrl}
              onClick={() => void handlePreviewPose(activeSlot)}
            >
              {busy ? "正在计算保质感合成…" : `🔬 校准预览姿势 ${activeSlot}`}
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy || !poseUrls.length}
              onClick={() => void handleApplyToSelectedPoses()}
            >
              {busy
                ? "正在应用配色并验收…"
                : `🚀 确认配色并应用到所选姿势（共 ${selectedSlots.length || poseUrls.length} 张）`}
            </button>
          </div>

          {/* 单姿单部位偏色定向校正（如：只校正姿势 2 的裤身） */}
          {singleFixTarget && (
            <div className="recolor-single-fix-box">
              <div className="recolor-cal-subhead">
                <b>
                  定向校正：只调整「姿势 {singleFixTarget.slot}」的「
                  {RECOLOR_ZONES[singleFixTarget.zone]}」
                </b>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setSingleFixTarget(null)}
                >
                  收起
                </button>
              </div>
              <div className="recolor-sliders">
                <label className="inpaint-zoom">
                  单姿明度微调
                  <input
                    type="range"
                    min={-20}
                    max={20}
                    value={
                      palette.poses[singleFixTarget.slot]?.zoneOverrides?.[
                        singleFixTarget.zone
                      ]?.luminanceShift || 0
                    }
                    onChange={(e) =>
                      updatePoseOverrideLocal(
                        singleFixTarget.slot,
                        singleFixTarget.zone,
                        { luminanceShift: Number(e.target.value) },
                      )
                    }
                  />
                  <span>
                    {palette.poses[singleFixTarget.slot]?.zoneOverrides?.[
                      singleFixTarget.zone
                    ]?.luminanceShift || 0}
                  </span>
                </label>
                <label className="inpaint-zoom">
                  单姿饱和度微调
                  <input
                    type="range"
                    min={-30}
                    max={30}
                    value={
                      palette.poses[singleFixTarget.slot]?.zoneOverrides?.[
                        singleFixTarget.zone
                      ]?.saturationShift || 0
                    }
                    onChange={(e) =>
                      updatePoseOverrideLocal(
                        singleFixTarget.slot,
                        singleFixTarget.zone,
                        { saturationShift: Number(e.target.value) },
                      )
                    }
                  />
                  <span>
                    {palette.poses[singleFixTarget.slot]?.zoneOverrides?.[
                      singleFixTarget.zone
                    ]?.saturationShift || 0}
                    %
                  </span>
                </label>
                <label className="inpaint-zoom">
                  单姿色相微调（去黄/去冷）
                  <input
                    type="range"
                    min={-15}
                    max={15}
                    value={
                      palette.poses[singleFixTarget.slot]?.zoneOverrides?.[
                        singleFixTarget.zone
                      ]?.hueShift || 0
                    }
                    onChange={(e) =>
                      updatePoseOverrideLocal(
                        singleFixTarget.slot,
                        singleFixTarget.zone,
                        { hueShift: Number(e.target.value) },
                      )
                    }
                  />
                  <span>
                    {palette.poses[singleFixTarget.slot]?.zoneOverrides?.[
                      singleFixTarget.zone
                    ]?.hueShift || 0}
                    °
                  </span>
                </label>
              </div>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={async () => {
                  await handleSavePalette("已保存单姿部位微调");
                  await callCalibration({
                    action: "apply_to_poses",
                    slots: [singleFixTarget.slot],
                    featherRadius: 2,
                  });
                  window.dispatchEvent(new Event("workbench:refresh"));
                }}
              >
                仅重新合成姿势 {singleFixTarget.slot}
              </button>
            </div>
          )}

          {/* 色差与质感可验收报告 */}
          {acceptance && (
            <div className="recolor-acceptance-box">
              <div className="recolor-cal-subhead">
                <b>色差与质感验收报告（{acceptance.referenceStandardLabel}）</b>
                <span
                  className={`badge ${
                    acceptance.overallStatus === "passed"
                      ? "success"
                      : acceptance.overallStatus === "needs_review"
                        ? "wait"
                        : "error"
                  }`}
                >
                  {acceptance.overallStatus === "passed"
                    ? "验收通过"
                    : acceptance.overallStatus === "needs_review"
                      ? "待复核"
                      : "待修"}
                </span>
              </div>

              {acceptance.poses.map((pose) => (
                <div key={pose.slot} className="recolor-acceptance-pose">
                  <div className="recolor-acceptance-pose-head">
                    <b>姿势 {pose.slot}</b>
                    <span>
                      保护区差异：{pose.outsideDiffPixels} 像素（
                      {pose.outsideDiffPixels === 0 ? "逐像素一致" : "异常"}）
                    </span>
                  </div>
                  <div className="recolor-acceptance-chips">
                    {pose.targetChecks.map((check) => {
                      const tex = pose.textureChecks.find(
                        (t) => t.zone === check.zone,
                      );
                      return (
                        <button
                          key={check.zone}
                          type="button"
                          className={`recolor-check-chip ${
                            check.passed && tex?.passed !== false ? "ok" : "warn"
                          }`}
                          onClick={() => {
                            setActiveSlot(pose.slot);
                            setSingleFixTarget({
                              slot: pose.slot,
                              zone: check.zone,
                            });
                          }}
                          title="点击定向微调该姿势的此部位"
                        >
                          <i
                            style={{
                              background: check.outputHex || check.targetHex,
                            }}
                          />
                          <span>
                            {check.label} ΔE {check.deltaE}
                            {tex
                              ? ` · 纹理 ${Math.round(tex.textureRetentionRatio * 100)}%`
                              : ""}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}

              {acceptance.crossPoseChecks.length > 0 && (
                <div className="recolor-cross-pose">
                  <b>三姿势跨图一致性：</b>
                  {acceptance.crossPoseChecks.map((cp) => (
                    <span
                      key={cp.zone}
                      className={`badge ${cp.passed ? "success" : "wait"}`}
                    >
                      {cp.label} 最大ΔE {cp.maxDeltaE}
                      {cp.outlierSlots.length
                        ? `（偏色：姿势 ${cp.outlierSlots.join("、")}）`
                        : "（一致）"}
                    </span>
                  ))}
                </div>
              )}

              {acceptance.issues.length > 0 && (
                <ul className="recolor-acceptance-issues">
                  {acceptance.issues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
