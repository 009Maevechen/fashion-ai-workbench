"use client";

import { useEffect, useMemo, useState } from "react";
import {
  providerPoseControlCapabilities,
  type ManualKeypointUpdate,
  type PoseDetectionRecord,
} from "@/lib/pose-skeleton";
import { analyzePoseGeometry } from "@/lib/pose-geometry-analysis";
import { thumbnailUrl } from "@/lib/image-url";
import PoseSkeletonEditorDialog from "./PoseSkeletonEditorDialog";

type ViewMode = "original" | "posemap" | "overlay";

type Props = {
  projectId: string;
  referenceUrls: Array<string | undefined>;
  initialSkeletons?: Array<PoseDetectionRecord | null>;
  providerType?: string;
  providerName?: string;
  onPreview?: (src: string, title: string, caption?: string) => void;
};

export default function PoseSkeletonControlPanel({
  projectId,
  referenceUrls,
  initialSkeletons,
  providerType,
  providerName,
  onPreview,
}: Props) {
  const [skeletons, setSkeletons] = useState<Array<PoseDetectionRecord | null>>(() =>
    [0, 1, 2].map((index) => {
      const record = initialSkeletons?.[index];
      const ref = referenceUrls[index];
      return record && ref && record.sourceImage === ref ? record : null;
    }),
  );
  const [viewMode, setViewMode] = useState<ViewMode>("overlay");
  const [busySlot, setBusySlot] = useState<number | "all" | null>(null);
  const [editingSlot, setEditingSlot] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [modelReady, setModelReady] = useState<boolean | null>(null);

  const refKey = referenceUrls.map((item) => item || "").join("|");
  const capabilities = useMemo(
    () => providerPoseControlCapabilities(providerType),
    [providerType],
  );

  // 替换参考图后，自动使对应槽位的旧骨骼数据失效
  useEffect(() => {
    setSkeletons((prev) =>
      [0, 1, 2].map((index) => {
        const record = prev[index];
        const ref = referenceUrls[index];
        return record && ref && record.sourceImage === ref ? record : null;
      }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refKey]);

  useEffect(() => {
    let active = true;
    void fetch(`/api/projects/${projectId}/pose-skeleton`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        setModelReady(Boolean(data.modelStatus?.ready));
        if (Array.isArray(data.skeletons)) {
          setSkeletons(
            [0, 1, 2].map((index) => {
              const record = data.skeletons[index] as PoseDetectionRecord | null | undefined;
              const ref = referenceUrls[index];
              return record && ref && record.sourceImage === ref ? record : null;
            }),
          );
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, refKey]);

  async function runDetect(slot?: number, force = false) {
    setError("");
    setBusySlot(slot ?? "all");
    try {
      const response = await fetch(`/api/projects/${projectId}/pose-skeleton`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          poseReferenceImages: [0, 1, 2].map((index) => referenceUrls[index] || null),
          slot,
          force,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "骨骼检测失败");
      setModelReady(Boolean(data.modelStatus?.ready));
      if (Array.isArray(data.skeletons)) {
        setSkeletons(data.skeletons);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "骨骼检测失败");
    } finally {
      setBusySlot(null);
    }
  }

  async function saveManualEdits(slot: number, keypoints: ManualKeypointUpdate[]) {
    setError("");
    setBusySlot(slot);
    try {
      const response = await fetch(`/api/projects/${projectId}/pose-skeleton`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update", slot, keypoints }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "保存手动骨骼调整失败");
      if (Array.isArray(data.skeletons)) setSkeletons(data.skeletons);
      setEditingSlot(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存手动骨骼调整失败");
    } finally {
      setBusySlot(null);
    }
  }

  async function restoreSlotSkeleton(slot: number) {
    setError("");
    setBusySlot(slot);
    try {
      const response = await fetch(`/api/projects/${projectId}/pose-skeleton`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "restore", slot }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "恢复初始骨骼失败");
      if (Array.isArray(data.skeletons)) setSkeletons(data.skeletons);
      setEditingSlot(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "恢复初始骨骼失败");
    } finally {
      setBusySlot(null);
    }
  }

  const anyReference = referenceUrls.some(Boolean);
  const detectedCount = skeletons.filter((item) => item?.primaryPerson).length;

  return (
    <details className="advanced-drawer pose-skeleton-drawer">
      <summary>
        高级姿势骨骼控制（DWPose 133点 · 已检测 {detectedCount}/3）
      </summary>
      <div className="pose-skeleton-body">
        <div className="pose-skeleton-toolbar">
          <div className="pose-skeleton-view-tabs" role="tablist" aria-label="骨骼视图切换">
            {([
              ["original", "原图"],
              ["posemap", "纯骨骼图"],
              ["overlay", "骨骼叠加"],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={viewMode === key}
                className={viewMode === key ? "secondary active" : "secondary"}
                onClick={() => setViewMode(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="pose-skeleton-actions">
            <button
              type="button"
              className="secondary"
              disabled={!anyReference || busySlot !== null || modelReady === false}
              onClick={() => void runDetect(undefined, false)}
            >
              {busySlot === "all" ? "正在检测三张骨骼…" : "检测全部骨骼"}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={!anyReference || busySlot !== null || modelReady === false}
              onClick={() => void runDetect(undefined, true)}
            >
              强制重新检测
            </button>
          </div>
        </div>

        <div className="pose-skeleton-capability-bar">
          <span>
            <b>本地检测引擎：</b>
            {modelReady === false
              ? "DWPose ONNX 模型未就绪"
              : "DWPose WholeBody 133 点（躯干+脚跟脚尖+双手21点）"}
          </span>
          <span>
            <b>当前生图模型能力{providerName ? `（${providerName}）` : ""}：</b>
            {capabilities.summary}
          </span>
        </div>

        {error && <div className="error">{error}</div>}

        <div className="pose-skeleton-grid">
          {[0, 1, 2].map((index) => {
            const refUrl = referenceUrls[index];
            const record = skeletons[index];
            const person = record?.primaryPerson || null;
            const geometry = record ? analyzePoseGeometry(record) : null;
            const displaySrc =
              viewMode === "posemap"
                ? record?.poseMapImage || refUrl
                : viewMode === "overlay"
                  ? record?.overlayImage || refUrl
                  : refUrl;

            return (
              <div className="pose-skeleton-slot" key={index}>
                <div className="pose-skeleton-slot-head">
                  <b>姿势 {String(index + 1).padStart(2, "0")}</b>
                  <span
                    className={
                      person
                        ? "pose-skeleton-badge ok"
                        : record
                          ? "pose-skeleton-badge warn"
                          : "pose-skeleton-badge"
                    }
                  >
                    {person
                      ? `已识别 · ${Math.round(person.coverage.bodyRatio * 100)}%`
                      : record
                        ? "未检出人体"
                        : refUrl
                          ? "未检测"
                          : "无参考图"}
                  </span>
                </div>

                {displaySrc ? (
                  <button
                    type="button"
                    className="pose-skeleton-thumb"
                    onClick={() =>
                      onPreview?.(
                        displaySrc,
                        `姿势 ${String(index + 1).padStart(2, "0")} · ${
                          viewMode === "posemap"
                            ? "纯骨骼控制图"
                            : viewMode === "overlay"
                              ? "原图骨骼叠加"
                              : "原始参考图"
                        }`,
                        person
                          ? `躯干可见 ${person.coverage.visibleBody}/${person.coverage.totalBody} · 左手 ${person.coverage.leftHandVisible}/21 · 右手 ${person.coverage.rightHandVisible}/21 · 耗时 ${record?.inferenceMs ?? 0}ms`
                          : undefined,
                      )
                    }
                  >
                    <img
                      src={thumbnailUrl(displaySrc, 640)}
                      alt={`姿势 ${index + 1} 骨骼视图`}
                    />
                  </button>
                ) : (
                  <div className="pose-skeleton-empty">请先上传或选择姿势参考图</div>
                )}

                {person ? (
                  <div className="pose-skeleton-metrics">
                    <span>
                      躯干+足部：可见 {person.coverage.visibleBody}/{person.coverage.totalBody}
                      {person.coverage.occludedBody > 0 ? ` · 遮挡 ${person.coverage.occludedBody}` : ""}
                      {person.coverage.outOfFrameBody > 0 ? ` · 画外 ${person.coverage.outOfFrameBody}` : ""}
                    </span>
                    <span>
                      手部 21 点：左手 {person.coverage.leftHandVisible}/21 · 右手{" "}
                      {person.coverage.rightHandVisible}/21
                    </span>
                    {geometry && (
                      <>
                        <span>
                          朝向：{geometry.facingDirection === "front" ? "正面" : geometry.facingDirection === "back" ? "背面" : geometry.facingDirection === "side_left" ? "左侧身" : geometry.facingDirection === "side_right" ? "右侧身" : "未知"}
                          {" · "}双腿：{geometry.legCrossing === "crossed" ? "交叉" : geometry.legCrossing === "staggered" ? "错步" : geometry.legCrossing === "parallel" ? "并排" : geometry.legCrossing === "raised" ? "抬腿" : "未知"}
                        </span>
                        <span>
                          肩线 {geometry.shoulders.slopeDeg === "unknown" ? "未知" : `${geometry.shoulders.slopeDeg}°`}
                          {" · "}躯干倾角 {geometry.torso.sideTiltDeg === "unknown" ? "未知" : `${geometry.torso.sideTiltDeg}°`}
                          {" · "}画高占比 {Math.round(geometry.subjectFraming.heightRatio * 100)}%
                        </span>
                        <span>
                          肘角(左{geometry.leftArm.elbowFlexionDeg === "unknown" ? "-" : `${geometry.leftArm.elbowFlexionDeg}°`}/右{geometry.rightArm.elbowFlexionDeg === "unknown" ? "-" : `${geometry.rightArm.elbowFlexionDeg}°`})
                          {" · "}膝角(左{geometry.knees.leftFlexionDeg === "unknown" ? "-" : `${geometry.knees.leftFlexionDeg}°`}/右{geometry.knees.rightFlexionDeg === "unknown" ? "-" : `${geometry.knees.rightFlexionDeg}°`})
                        </span>
                      </>
                    )}
                    <span>
                      深度估算：2D 模型（未知） · 耗时 {record?.inferenceMs ?? 0}ms
                    </span>
                  </div>
                ) : record?.warnings?.length ? (
                  <small className="pose-skeleton-warn">{record.warnings[0]}</small>
                ) : null}

                {refUrl && (
                  <div className="pose-skeleton-slot-actions">
                    <button
                      type="button"
                      className="secondary pose-skeleton-slot-btn"
                      disabled={busySlot !== null || modelReady === false}
                      onClick={() => void runDetect(index + 1, Boolean(record))}
                    >
                      {busySlot === index + 1
                        ? "检测中…"
                        : record
                          ? "重新检测"
                          : "检测骨骼"}
                    </button>
                    {person && (
                      <button
                        type="button"
                        className="secondary pose-skeleton-slot-btn"
                        disabled={busySlot !== null}
                        onClick={() => setEditingSlot(index + 1)}
                      >
                        {record?.manuallyAdjusted ? "微调骨骼(已调)" : "手动调整"}
                      </button>
                    )}
                    {record?.manuallyAdjusted && (
                      <button
                        type="button"
                        className="secondary pose-skeleton-slot-btn"
                        disabled={busySlot !== null}
                        onClick={() => void restoreSlotSkeleton(index + 1)}
                      >
                        恢复初始
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {editingSlot !== null && skeletons[editingSlot - 1] && (
        <PoseSkeletonEditorDialog
          slot={editingSlot}
          record={skeletons[editingSlot - 1]!}
          busy={busySlot === editingSlot}
          onSave={(updates) => saveManualEdits(editingSlot, updates)}
          onRestore={() => restoreSlotSkeleton(editingSlot)}
          onClose={() => setEditingSlot(null)}
        />
      )}
    </details>
  );
}
