"use client";

import { useMemo, useRef, useState } from "react";
import { analyzePoseGeometry } from "@/lib/pose-geometry-analysis";
import {
  applyManualSkeletonEdits,
  type ManualKeypointUpdate,
  type PoseDetectionRecord,
} from "@/lib/pose-skeleton";

const BONE_PAIRS: ReadonlyArray<[string, string, string]> = [
  ["left_shoulder", "right_shoulder", "#FF5500"],
  ["left_shoulder", "left_elbow", "#AAFF00"],
  ["left_elbow", "left_wrist", "#55FF00"],
  ["right_shoulder", "right_elbow", "#FFAA00"],
  ["right_elbow", "right_wrist", "#FFFF00"],
  ["left_shoulder", "left_hip", "#00FFFF"],
  ["right_shoulder", "right_hip", "#00FF00"],
  ["left_hip", "right_hip", "#00DDCC"],
  ["left_hip", "left_knee", "#00AAFF"],
  ["left_knee", "left_ankle", "#0055FF"],
  ["right_hip", "right_knee", "#00FF55"],
  ["right_knee", "right_ankle", "#00FFAA"],
  ["left_ankle", "left_heel", "#0066FF"],
  ["left_ankle", "left_big_toe", "#00CCFF"],
  ["right_ankle", "right_heel", "#00CC66"],
  ["right_ankle", "right_big_toe", "#00FF99"],
  ["nose", "left_eye", "#FF00FF"],
  ["nose", "right_eye", "#5500FF"],
];

type Props = {
  slot: number;
  record: PoseDetectionRecord;
  busy: boolean;
  onSave: (updates: ManualKeypointUpdate[]) => Promise<void>;
  onRestore: () => Promise<void>;
  onClose: () => void;
};

export default function PoseSkeletonEditorDialog({
  slot,
  record,
  busy,
  onSave,
  onRestore,
  onClose,
}: Props) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, { x: number; y: number }>>({});

  const liveRecord = useMemo(() => {
    const entries: ManualKeypointUpdate[] = Object.entries(edits).map(([name, pos]) => ({
      name,
      x: pos.x,
      y: pos.y,
    }));
    if (!entries.length) return record;
    return applyManualSkeletonEdits(record, entries);
  }, [record, edits]);

  const livePerson = liveRecord.primaryPerson;
  const liveGeometry = useMemo(() => analyzePoseGeometry(liveRecord), [liveRecord]);
  const kpByName = useMemo(
    () => new Map((livePerson?.bodyKeypoints || []).map((kp) => [kp.name, kp])),
    [livePerson],
  );

  function pointerToImageCoords(clientX: number, clientY: number) {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(record.width, ((clientX - rect.left) / rect.width) * record.width));
    const y = Math.max(0, Math.min(record.height, ((clientY - rect.top) / rect.height) * record.height));
    return { x, y };
  }

  function handlePointerMove(event: React.PointerEvent<SVGSVGElement>) {
    if (!dragging) return;
    const pos = pointerToImageCoords(event.clientX, event.clientY);
    if (!pos) return;
    setEdits((prev) => ({ ...prev, [dragging]: pos }));
  }

  const radius = Math.max(6, Math.round(Math.min(record.width, record.height) / 95));
  const strokeWidth = Math.max(3, Math.round(Math.min(record.width, record.height) / 180));
  const editedCount = Object.keys(edits).length;

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.currentTarget === event.target && !busy) onClose();
      }}
    >
      <div className="simple-dialog pose-skeleton-editor-dialog" role="dialog" aria-modal="true">
        <div className="panel-head">
          <h2>手动调整骨骼 · 姿势 {String(slot).padStart(2, "0")}</h2>
          <button type="button" className="icon-button" disabled={busy} onClick={onClose}>
            ×
          </button>
        </div>
        <p className="pose-skeleton-editor-tip">
          直接拖动关键点微调关节位置（蓝色=人体左侧，橙色=人体右侧）。保存后会自动重新生成 Pose Map，并更新生成约束与验收基准。
        </p>

        {liveGeometry && (
          <div className="pose-skeleton-editor-stats">
            <span>
              朝向：<b>{liveGeometry.facingDirection === "front" ? "正面" : liveGeometry.facingDirection === "back" ? "背面" : liveGeometry.facingDirection === "side_left" ? "左侧身" : liveGeometry.facingDirection === "side_right" ? "右侧身" : "未知"}</b>
            </span>
            <span>
              双腿：<b>{liveGeometry.legCrossing === "crossed" ? "交叉" : liveGeometry.legCrossing === "staggered" ? "错步" : liveGeometry.legCrossing === "parallel" ? "并排" : liveGeometry.legCrossing === "raised" ? "抬腿" : "未知"}</b>
            </span>
            <span>
              肩线：<b>{liveGeometry.shoulders.slopeDeg === "unknown" ? "未知" : `${liveGeometry.shoulders.slopeDeg}°`}</b>
            </span>
            <span>
              肘角：<b>左{liveGeometry.leftArm.elbowFlexionDeg === "unknown" ? "-" : `${liveGeometry.leftArm.elbowFlexionDeg}°`} / 右{liveGeometry.rightArm.elbowFlexionDeg === "unknown" ? "-" : `${liveGeometry.rightArm.elbowFlexionDeg}°`}</b>
            </span>
            <span>
              膝角：<b>左{liveGeometry.knees.leftFlexionDeg === "unknown" ? "-" : `${liveGeometry.knees.leftFlexionDeg}°`} / 右{liveGeometry.knees.rightFlexionDeg === "unknown" ? "-" : `${liveGeometry.knees.rightFlexionDeg}°`}</b>
            </span>
          </div>
        )}

        <div className="pose-skeleton-editor-canvas">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${record.width} ${record.height}`}
            onPointerMove={handlePointerMove}
            onPointerUp={() => setDragging(null)}
            onPointerLeave={() => setDragging(null)}
          >
            <image
              href={record.sourceImage}
              x={0}
              y={0}
              width={record.width}
              height={record.height}
              preserveAspectRatio="none"
            />
            {BONE_PAIRS.map(([fromName, toName, color]) => {
              const a = kpByName.get(fromName);
              const b = kpByName.get(toName);
              if (!a || !b || a.outOfFrame || b.outOfFrame || a.confidence < 0.2 || b.confidence < 0.2) return null;
              return (
                <line
                  key={`${fromName}-${toName}`}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  stroke={color}
                  strokeWidth={strokeWidth}
                  strokeLinecap="round"
                  strokeOpacity={0.85}
                />
              );
            })}
            {(livePerson?.bodyKeypoints || []).map((kp) => {
              if (kp.outOfFrame || kp.confidence < 0.2) return null;
              const fill =
                kp.anatomicalSide === "left"
                  ? "#0099FF"
                  : kp.anatomicalSide === "right"
                    ? "#FF7700"
                    : "#FF2266";
              const isSelected = dragging === kp.name;
              return (
                <g
                  key={kp.name}
                  style={{ cursor: "grab" }}
                  onPointerDown={(event) => {
                    event.preventDefault();
                    event.currentTarget.setPointerCapture?.(event.pointerId);
                    setDragging(kp.name);
                  }}
                >
                  <circle
                    cx={kp.x}
                    cy={kp.y}
                    r={isSelected ? radius * 1.45 : radius}
                    fill={fill}
                    stroke="#FFFFFF"
                    strokeWidth={Math.max(2, Math.round(strokeWidth * 0.6))}
                  >
                    <title>{kp.label}（{kp.anatomicalSide === "left" ? "人体左侧" : kp.anatomicalSide === "right" ? "人体右侧" : "中轴"}）</title>
                  </circle>
                </g>
              );
            })}
          </svg>
        </div>

        <div className="dialog-actions">
          {(record.manuallyAdjusted || editedCount > 0) && (
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => {
                setEdits({});
                if (record.manuallyAdjusted) {
                  void onRestore();
                }
              }}
            >
              恢复初始骨骼
            </button>
          )}
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy || editedCount === 0}
            onClick={() =>
              void onSave(
                Object.entries(edits).map(([name, pos]) => ({ name, x: pos.x, y: pos.y })),
              )
            }
          >
            {busy ? "正在保存并重绘…" : `保存调整${editedCount > 0 ? `（已改 ${editedCount} 点）` : ""}`}
          </button>
        </div>
      </div>
    </div>
  );
}
