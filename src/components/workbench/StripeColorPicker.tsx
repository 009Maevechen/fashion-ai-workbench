"use client";

import { useEffect, useRef, useState } from "react";
import { readableColorName } from "@/lib/color-palette";

type Region = { x: number; y: number; width: number; height: number };
type Target = "stripe" | "body";

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] || 0;
};
const distance = (a: number[], b: number[]) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** 条纹与底色的最小 RGB 距离；同色布面的明暗噪声实测在 30 以内。 */
const STRIPE_MIN_DISTANCE = 45;
/** 框内至少要有这么多比例的像素明显不同于底色，才算真的框到了条纹。 */
const STRIPE_MIN_RATIO = 0.02;

const toHex = (rgb: number[]) =>
  `#${rgb
    .slice(0, 3)
    .map((value) => median([Math.round(value)]).toString(16).padStart(2, "0"))
    .join("")}`.toUpperCase();

/**
 * 条纹吸色框：在颜色参考图上拖出一个框。
 *
 * 两种取色目标：
 * - 条纹：先取框内像素中位数当底色，再把明显偏离底色的像素单独取中位数，
 *   细条纹因此不会被底色稀释。
 * - 衣身主色：直接取框内像素中位数，忽略与主色差异过大的杂色（阴影、五金、背景）。
 *
 * 只写所选目标，另一个颜色不受影响。
 */
export default function StripeColorPicker({
  src,
  colorName,
  existingNames,
  hasStripe,
  onApplyStripe,
  onApplyBody,
  onClose,
}: {
  src: string;
  colorName: string;
  existingNames: string[];
  /** 该色款是否有可单独调整的条纹。没有时只提供衣身主色取色。 */
  hasStripe: boolean;
  onApplyStripe: (sample: { name: string; hex: string }) => Promise<void>;
  onApplyBody: (sample: { name: string; hex: string }) => Promise<void>;
  onClose: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement | null>(null);
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  const [frame, setFrame] = useState<{ width: number; height: number } | null>(null);
  const [target, setTarget] = useState<Target>(hasStripe ? "stripe" : "body");
  const [region, setRegion] = useState<Region | null>(null);
  const [sample, setSample] = useState<{ hex: string; name: string } | null>(null);
  const [stats, setStats] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [ready, setReady] = useState(false);

  /** 画布按图片真实比例缩放，避免留白导致框选坐标偏移。 */
  function fitFrame() {
    const host = stage.current;
    const loaded = image.current;
    if (!host || !loaded) return;
    const available = host.clientWidth;
    if (!available) return;
    const maxHeight = 420;
    let width = available;
    let height = (width * loaded.naturalHeight) / loaded.naturalWidth;
    if (height > maxHeight) {
      height = maxHeight;
      width = (height * loaded.naturalWidth) / loaded.naturalHeight;
    }
    setFrame({ width: Math.round(width), height: Math.round(height) });
  }

  useEffect(() => {
    const current = new Image();
    current.onload = () => {
      image.current = current;
      const canvasElement = canvas.current;
      if (canvasElement) {
        canvasElement.width = current.naturalWidth;
        canvasElement.height = current.naturalHeight;
        canvasElement
          .getContext("2d", { willReadFrequently: true })
          ?.drawImage(current, 0, 0);
      }
      fitFrame();
      setReady(true);
    };
    current.onerror = () => setMessage("颜色参考图无法读取，请重新上传后再吸色");
    current.src = src;
    return () => {
      image.current = null;
    };
  }, [src]);

  useEffect(() => {
    fitFrame();
  }, [ready]);

  function normalized(event: React.PointerEvent<HTMLCanvasElement>) {
    const element = canvas.current;
    if (!element) return { x: 0, y: 0 };
    const rect = element.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
  }

  function extract(box: Region, mode: Target) {
    const element = canvas.current;
    if (!element) return;
    const left = Math.max(0, Math.floor(box.x * element.width));
    const top = Math.max(0, Math.floor(box.y * element.height));
    const width = Math.min(element.width - left, Math.ceil(box.width * element.width));
    const height = Math.min(element.height - top, Math.ceil(box.height * element.height));
    if (width < 4 || height < 4) {
      setMessage("框选范围太小，请把要取色的部位完整框进去");
      return;
    }
    const pixels = element
      .getContext("2d", { willReadFrequently: true })
      ?.getImageData(left, top, width, height).data;
    if (!pixels) return;
    const channels: [number[], number[], number[]] = [[], [], []];
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (pixels[offset + 3] < 128) continue;
      channels[0].push(pixels[offset]);
      channels[1].push(pixels[offset + 1]);
      channels[2].push(pixels[offset + 2]);
    }
    const total = channels[0].length;
    if (total < 40) {
      setMessage("框内可用像素太少，请换一个更清楚的部位重新框选");
      return;
    }
    const base = [median(channels[0]), median(channels[1]), median(channels[2])];

    if (mode === "body") {
      // 衣身主色：保留与中位数接近的像素，排除阴影、五金和背景。
      const kept: [number[], number[], number[]] = [[], [], []];
      for (let offset = 0; offset < pixels.length; offset += 4) {
        if (pixels[offset + 3] < 128) continue;
        const pixel = [pixels[offset], pixels[offset + 1], pixels[offset + 2]];
        if (distance(pixel, base) > 40) continue;
        kept[0].push(pixel[0]);
        kept[1].push(pixel[1]);
        kept[2].push(pixel[2]);
      }
      if (kept[0].length < total * 0.15) {
        setMessage("框内颜色太杂，请把框缩小到只框住平整的衣身面料");
        setSample(null);
        setStats("");
        return;
      }
      const hex = toHex([
        median(kept[0]),
        median(kept[1]),
        median(kept[2]),
      ]);
      setSample({ hex, name: readableColorName(hex, existingNames) });
      setStats(
        `衣身主色取 ${kept[0].length} 个像素，已排除 ${total - kept[0].length} 个阴影/杂色像素。`,
      );
      setMessage("");
      return;
    }

    // 条纹：只统计明显偏离底色的像素。
    const stripe: [number[], number[], number[]] = [[], [], []];
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (pixels[offset + 3] < 128) continue;
      const pixel = [pixels[offset], pixels[offset + 1], pixels[offset + 2]];
      if (distance(pixel, base) < STRIPE_MIN_DISTANCE) continue;
      stripe[0].push(pixel[0]);
      stripe[1].push(pixel[1]);
      stripe[2].push(pixel[2]);
    }
    if (stripe[0].length < total * STRIPE_MIN_RATIO) {
      setMessage(
        "框内没有找到明显区别于底色的条纹。请把框拖到条纹和底色的交界处，框窄一点、只框一小段。",
      );
      setSample(null);
      setStats("");
      return;
    }
    const hex = toHex([
      median(stripe[0]),
      median(stripe[1]),
      median(stripe[2]),
    ]);
    setSample({ hex, name: `${readableColorName(hex, existingNames)}条纹` });
    setStats(
      `框内 ${stripe[0].length} 个条纹像素参与计算，底色约 ${toHex(base)}（${total - stripe[0].length} 个像素已排除）。`,
    );
    setMessage("");
  }

  function onPointerDown(event: React.PointerEvent<HTMLCanvasElement>) {
    if (saving) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = normalized(event);
    dragStart.current = point;
    setRegion({ x: point.x, y: point.y, width: 0, height: 0 });
  }

  function onPointerMove(event: React.PointerEvent<HTMLCanvasElement>) {
    const start = dragStart.current;
    if (!start) return;
    const point = normalized(event);
    setRegion({
      x: Math.min(start.x, point.x),
      y: Math.min(start.y, point.y),
      width: Math.abs(point.x - start.x),
      height: Math.abs(point.y - start.y),
    });
  }

  function onPointerUp(event: React.PointerEvent<HTMLCanvasElement>) {
    const start = dragStart.current;
    if (!start) return;
    dragStart.current = null;
    const point = normalized(event);
    const box = {
      x: Math.min(start.x, point.x),
      y: Math.min(start.y, point.y),
      width: Math.abs(point.x - start.x),
      height: Math.abs(point.y - start.y),
    };
    if (
      box.width * (frame?.width ?? 1) < 6 ||
      box.height * (frame?.height ?? 1) < 6
    ) {
      setRegion(null);
      setMessage("请拖动画出一个框，把要取色的部位圈进去");
      return;
    }
    setRegion(box);
    extract(box, target);
  }

  async function apply() {
    if (!sample) return;
    const name = sample.name.trim();
    if (!name) {
      setMessage("请填写颜色名称");
      return;
    }
    setSaving(true);
    setMessage("");
    try {
      if (target === "stripe") await onApplyStripe({ name, hex: sample.hex });
      else await onApplyBody({ name, hex: sample.hex });
      onClose();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "写入颜色失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="stripe-picker-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <section className="stripe-picker" role="dialog" aria-modal="true" aria-label="框选取色">
        <header className="panel-head">
          <div>
            <h2>框选取色</h2>
            <small>
              {colorName ? `${colorName}：` : ""}
              {hasStripe
                ? "条纹不同就只取条纹，主色不同再切到衣身取色，互不影响。"
                : "把这件衣服的平整面料框进去，读出衣身主色。"}
            </small>
          </div>
          <button
            type="button"
            className="settings-dialog-close compact-close"
            aria-label="关闭"
            disabled={saving}
            onClick={onClose}
          >
            ×
          </button>
        </header>
        <div className="stripe-picker-targets" role="group" aria-label="取色目标">
          <button
            type="button"
            className={target === "stripe" ? "active" : ""}
            disabled={!hasStripe}
            title={hasStripe ? undefined : "这款没有可单独调整的条纹"}
            onClick={() => {
              setTarget("stripe");
              setSample(null);
              setStats("");
              setMessage("把框拖到条纹上，只框一小段。");
              if (region) extract(region, "stripe");
            }}
          >
            只取条纹色
          </button>
          <button
            type="button"
            className={target === "body" ? "active" : ""}
            onClick={() => {
              setTarget("body");
              setSample(null);
              setStats("");
              setMessage("把框拖到平整的衣身面料上。");
              if (region) extract(region, "body");
            }}
          >
            取衣身主色
          </button>
        </div>
        <div className="stripe-picker-stage" ref={stage}>
          <div
            className="stripe-picker-frame"
            style={{
              width: frame ? `${frame.width}px` : "100%",
              height: frame ? `${frame.height}px` : undefined,
            }}
          >
            <canvas
              ref={canvas}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={() => {
                dragStart.current = null;
                setRegion(null);
              }}
              aria-label="在颜色参考图上框选取色"
            />
            {region && region.width > 0 && region.height > 0 && (
              <span
                className="stripe-picker-box"
                style={{
                  left: `${region.x * 100}%`,
                  top: `${region.y * 100}%`,
                  width: `${region.width * 100}%`,
                  height: `${region.height * 100}%`,
                }}
              />
            )}
            {!ready && <span className="stripe-picker-loading">正在读取参考图…</span>}
          </div>
        </div>
        <div className="stripe-picker-result">
          {sample ? (
            <>
              <span className="stripe-picker-swatch" style={{ background: sample.hex }} />
              <label>
                {target === "stripe" ? "条纹颜色名称" : "衣身颜色名称"}
                <input
                  value={sample.name}
                  onChange={(event) =>
                    setSample((current) =>
                      current ? { ...current, name: event.target.value } : current,
                    )
                  }
                />
              </label>
              <label>
                {target === "stripe" ? "条纹 HEX" : "衣身 HEX"}
                <input value={sample.hex} readOnly />
              </label>
            </>
          ) : (
            <span className="stripe-picker-empty">
              {target === "stripe"
                ? "在图片上拖动画框，圈住一小段条纹与底色的交界处"
                : "在图片上拖动画框，圈住一块平整的衣身面料"}
            </span>
          )}
        </div>
        {stats && <p className="stripe-picker-stats">{stats}</p>}
        {message && (
          <div className={/失败|无法|没有|太少|太杂/.test(message) ? "error" : "notice"}>
            {message}
          </div>
        )}
        <div className="stripe-picker-actions">
          <button type="button" className="secondary" disabled={saving} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={saving || !sample || !sample.name.trim()}
            onClick={() => void apply()}
          >
            {saving
              ? "正在写入…"
              : target === "stripe"
                ? "应用为当前款条纹色"
                : "应用为当前款衣身主色"}
          </button>
        </div>
      </section>
    </div>
  );
}
