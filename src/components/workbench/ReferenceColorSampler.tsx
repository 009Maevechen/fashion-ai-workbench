"use client";

import { useEffect, useRef, useState } from "react";
import { readableColorName } from "@/lib/color-palette";
import {
  hexToRgb,
  normalizeHex,
  rgbToHex,
  type RgbColor,
} from "@/lib/color-adjustment";

type Sample = { hex: string; name: string; x: number; y: number };

type Props = {
  src: string;
  existingNames: string[];
  activeColorName?: string;
  onApplyCurrent?: (sample: { name: string; hex: string }) => Promise<void>;
  onAdd: (sample: { name: string; hex: string }) => Promise<void>;
  onExtractAll: () => void;
  extracting?: boolean;
  disabled?: boolean;
  /** 点击取色后立即整体替换当前色款，不只更改局部色块。 */
  autoApplyCurrent?: boolean;
};

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] || 0;
}

export default function ReferenceColorSampler({
  src,
  existingNames,
  activeColorName,
  onApplyCurrent,
  onAdd,
  onExtractAll,
  extracting,
  disabled,
  autoApplyCurrent = false,
}: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const image = useRef<HTMLImageElement | null>(null);
  const [sample, setSample] = useState<Sample | null>(null);
  const [radius, setRadius] = useState(8);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    const current = new Image();
    current.onload = () => {
      image.current = current;
      const target = canvas.current;
      if (!target) return;
      target.width = current.naturalWidth;
      target.height = current.naturalHeight;
      target
        .getContext("2d", { willReadFrequently: true })
        ?.drawImage(current, 0, 0);
    };
    current.onerror = () => setMessage("颜色参考图无法读取，请重新上传");
    current.src = src;
    return () => {
      image.current = null;
    };
  }, [src]);

  async function persistSample(
    next: Sample,
    action: "apply" | "add",
    automatic = false,
  ) {
    setSaving(true);
    setMessage(automatic ? "正在把取色结果整体替换当前色款…" : "");
    try {
      if (action === "apply" && onApplyCurrent) {
        await onApplyCurrent({ name: next.name, hex: next.hex });
        setMessage(
          `已用“${next.name}” ${next.hex} 整体替换当前色款：旧名称、旧色值和旧局部配色均已失效。`,
        );
      } else {
        await onAdd({ name: next.name, hex: next.hex });
        setMessage(
          `已添加“${next.name}”色卡，可以继续点击其他衣服取色。`,
        );
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "保存取色结果失败");
    } finally {
      setSaving(false);
    }
  }

  function pick(event: React.MouseEvent<HTMLCanvasElement>) {
    if (disabled || saving) return;
    const target = canvas.current;
    const loaded = image.current;
    if (!target || !loaded) return;
    const rect = target.getBoundingClientRect();
    const x = Math.max(
      0,
      Math.min(
        target.width - 1,
        Math.round(((event.clientX - rect.left) / rect.width) * target.width),
      ),
    );
    const y = Math.max(
      0,
      Math.min(
        target.height - 1,
        Math.round(((event.clientY - rect.top) / rect.height) * target.height),
      ),
    );
    const left = Math.max(0, x - radius);
    const top = Math.max(0, y - radius);
    const width = Math.min(target.width - left, radius * 2 + 1);
    const height = Math.min(target.height - top, radius * 2 + 1);
    const pixels = target
      .getContext("2d", { willReadFrequently: true })
      ?.getImageData(left, top, width, height).data;
    if (!pixels) return;
    const centerOffset =
      (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
    const center = [
      pixels[centerOffset],
      pixels[centerOffset + 1],
      pixels[centerOffset + 2],
    ];
    const red: number[] = [];
    const green: number[] = [];
    const blue: number[] = [];
    // 只统计与点击中心颜色接近的像素，避免取色范围内的包边、印花、阴影或背景污染结果。
    for (let offset = 0; offset < pixels.length; offset += 4) {
      if (
        pixels[offset + 3] > 128 &&
        Math.hypot(
          pixels[offset] - center[0],
          pixels[offset + 1] - center[1],
          pixels[offset + 2] - center[2],
        ) < 58
      ) {
        red.push(pixels[offset]);
        green.push(pixels[offset + 1]);
        blue.push(pixels[offset + 2]);
      }
    }
    const hex = `#${[median(red), median(green), median(blue)]
      .map((value) => value.toString(16).padStart(2, "0"))
      .join("")}`;
    const next = {
      hex,
      name: readableColorName(hex, existingNames),
      x: (x / target.width) * 100,
      y: (y / target.height) * 100,
    };
    setSample(next);
    setPaletteOpen(false);
    setMessage("");
    if (autoApplyCurrent && onApplyCurrent)
      void persistSample(next, "apply", true);
  }

  function updateHex(value: string) {
    const normalized = normalizeHex(value);
    if (!normalized || !sample) return;
    setSample({
      ...sample,
      hex: normalized,
      name: readableColorName(normalized, existingNames),
    });
  }

  function updateRgb(channel: keyof RgbColor, value: string) {
    if (!sample) return;
    const rgb = hexToRgb(sample.hex);
    const next = {
      ...rgb,
      [channel]: Math.max(0, Math.min(255, Number(value) || 0)),
    };
    updateHex(rgbToHex(next));
  }

  async function save(action: "apply" | "add") {
    if (!sample) return;
    await persistSample(sample, action);
  }

  const immediateHint =
    autoApplyCurrent && activeColorName
      ? `点击服装主体后，取色结果会立即整体替换当前色款“${activeColorName}”。`
      : "点击每件衣服主体面料的中间位置，避开阴影、包边、印花和高光。";

  return (
    <section className="reference-color-sampler">
      <div className="color-sampler-head">
        <div>
          <h3>局部色块取色器</h3>
          <small>{immediateHint}</small>
        </div>
        <div className="color-sampler-tools">
          <label>
            取色范围
            <select
              value={radius}
              onChange={(event) => setRadius(Number(event.target.value))}
            >
              <option value={3}>精确 7×7</option>
              <option value={8}>标准 17×17</option>
              <option value={15}>均匀 31×31</option>
            </select>
          </label>
          <button
            type="button"
            className="primary extract-colors-button"
            disabled={disabled || extracting}
            onClick={onExtractAll}
          >
            {extracting ? "正在提取" : "提取服装颜色"}
          </button>
        </div>
      </div>
      <div className="color-sampler-stage">
        {/* Canvas读取的是当前服务端持久图片，不保存Base64。 */}
        <canvas
          ref={canvas}
          onClick={pick}
          aria-label="点击颜色参考图读取色块"
        />
        {sample && (
          <i
            className="color-sampler-marker"
            style={{ left: `${sample.x}%`, top: `${sample.y}%` }}
          />
        )}
      </div>
      <div className="color-sampler-result">
        {sample ? (
          <>
            <div className="sampled-color-wrap">
              <button
                type="button"
                className="sampled-color"
                style={{ background: sample.hex }}
                aria-label="打开色板修改读取颜色"
                onClick={() => setPaletteOpen((open) => !open)}
              />
              {paletteOpen && (
                <div className="color-sampler-palette">
                  <div className="palette-title">
                    <b>色板微调</b>
                    <button type="button" onClick={() => setPaletteOpen(false)}>
                      ×
                    </button>
                  </div>
                  <input
                    className="palette-native-picker"
                    type="color"
                    value={sample.hex}
                    onChange={(event) => updateHex(event.target.value)}
                  />
                  <label>
                    HEX
                    <input
                      value={sample.hex}
                      maxLength={7}
                      onChange={(event) => {
                        const value = event.target.value;
                        if (/^#[0-9A-Fa-f]{6}$/.test(value)) updateHex(value);
                      }}
                    />
                  </label>
                  <div className="palette-rgb">
                    {(["r", "g", "b"] as const).map((channel) => (
                      <label key={channel}>
                        {channel.toUpperCase()}
                        <input
                          type="number"
                          min={0}
                          max={255}
                          value={Math.round(hexToRgb(sample.hex)[channel])}
                          onChange={(event) =>
                            updateRgb(channel, event.target.value)
                          }
                        />
                      </label>
                    ))}
                  </div>
                  <small>拖动色板或输入 RGB，读取结果会立即更新。</small>
                </div>
              )}
            </div>
            <label>
              颜色名称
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
              读取 HEX
              <input value={sample.hex} readOnly />
            </label>
            <div className="color-sampler-actions">
              {onApplyCurrent && activeColorName && (
                <button
                  className="primary"
                  type="button"
                  disabled={disabled || saving || !sample.name.trim()}
                  onClick={() => void save("apply")}
                >
                  {saving
                    ? "正在保存"
                    : `用此颜色整体替换当前色款“${activeColorName}”`}
                </button>
              )}
              <button
                className="secondary"
                type="button"
                disabled={disabled || saving || !sample.name.trim()}
                onClick={() => void save("add")}
              >
                添加为新色卡
              </button>
            </div>
          </>
        ) : (
          <span className="color-sampler-empty">
            点击上方图片中的服装主体颜色开始取色
          </span>
        )}
      </div>
      {message && (
        <div className={message.includes("失败") ? "error" : "notice"}>
          {message}
        </div>
      )}
    </section>
  );
}
