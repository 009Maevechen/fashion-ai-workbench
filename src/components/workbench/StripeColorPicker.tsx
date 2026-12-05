"use client";

import { useEffect, useRef, useState } from "react";
import { readableColorName } from "@/lib/color-palette";
import { sampleStripeColor } from "@/lib/stripe-color-sample";

type Region = { x: number; y: number; width: number; height: number };
type Target = "stripe" | "body";
const VALID_HEX = /^#[0-9A-F]{6}$/i;

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] || 0;
};
const distance = (a: number[], b: number[]) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

const toHex = (rgb: number[]) =>
  `#${rgb
    .slice(0, 3)
    .map((value) => median([Math.round(value)]).toString(16).padStart(2, "0"))
    .join("")}`.toUpperCase();

/**
 * 条纹吸色框：在颜色参考图上拖出一个框。
 *
 * 两种取色目标：
 * - 条纹：以框中心定位要取的条纹，再统计框内与中心接近的像素。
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
  const validSample = sample && VALID_HEX.test(sample.hex);

  function editHex(hex: string) {
    if (!sample) return;
    const next = hex.trim().toUpperCase();
    const automaticName = VALID_HEX.test(sample.hex)
      ? readableColorName(sample.hex, target === "body" ? existingNames : []) : undefined;
    const name = automaticName === sample.name && VALID_HEX.test(next)
      ? readableColorName(next, target === "body" ? existingNames : []) : sample.name;
    setSample({ name, hex: next });
  }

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
    setSample(null);
    setStats("");
    if (width < 4 || height < 4) {
      setMessage("框选范围太小，请把要取色的部位完整框进去");
      return;
    }
    let pixels: Uint8ClampedArray | undefined;
    try {
      pixels = element.getContext("2d", { willReadFrequently: true })?.getImageData(left, top, width, height).data;
    } catch {
      setMessage("无法读取框内原图像素，请重新打开取色器");
      return;
    }
    if (!pixels) return;
    if (mode === "stripe") {
      const result = sampleStripeColor(pixels, width, height);
      if (!result) {
        setMessage("框中心附近没有足够的同色像素，请把中心移到平整的条纹内重新框选");
        return;
      }
      setSample({ hex: result.hex, name: readableColorName(result.hex) });
      setStats(`从原图取到 ${result.count} 个与框中心颜色接近的像素。`);
      setMessage("");
      return;
    }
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
  }

  function onPointerDown(event: React.PointerEvent<HTMLCanvasElement>) {
    if (saving) return;
    setSample(null);
    setStats("");
    setMessage("");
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
    if (!sample || !validSample) return;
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
                ? "把框的中心放在目标条纹内。应用条纹色后，其余部位保留底图原色。"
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
              setMessage("把框的中心放在一小段平整的条纹内。");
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
              >
                {target === "stripe" && <span aria-hidden="true" style={{
                  position: "absolute", left: "50%", top: "50%", width: 6, height: 6,
                  transform: "translate(-50%, -50%)", border: "1px solid white", borderRadius: "50%",
                  background: "#6848ef",
                }} />}
              </span>
            )}
            {!ready && <span className="stripe-picker-loading">正在读取参考图…</span>}
          </div>
        </div>
        <div className="stripe-picker-result">
          {sample ? (
            <>
              <input
                type="color"
                className="stripe-picker-swatch"
                aria-label={target === "stripe" ? "调整条纹色" : "调整衣身色"}
                title="点击微调颜色"
                disabled={saving}
                value={validSample ? sample.hex : "#000000"}
                onChange={(event) => editHex(event.target.value)}
              />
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
                <input
                  value={sample.hex}
                  maxLength={7}
                  aria-invalid={!validSample}
                  disabled={saving}
                  placeholder="#294B46"
                  onChange={(event) => editHex(event.target.value)}
                />
              </label>
            </>
          ) : (
            <span className="stripe-picker-empty">
              {target === "stripe"
                ? "框选一小段条纹，让中心点落在条纹内，避开阴影和反光"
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
            disabled={saving || !validSample || !sample.name.trim()}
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
