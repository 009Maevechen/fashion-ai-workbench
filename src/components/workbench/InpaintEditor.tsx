"use client";
import {useEffect,useMemo,useRef,useState} from "react";

export type InpaintMask = {
  blob: Blob | null;
  hasMask: boolean;
  width?: number;
  height?: number;
};

type Point = { x: number; y: number };
const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/**
 * 局部重绘编辑器：在图片上用手绘涂抹出需要修改的区域，输出蒙版 PNG。
 * 蒙版中白色（不透明）为选中区域，其余为透明。
 *
 * 实现要点：
 * - 蒙版画布始终以不透明红绘制，半透明观感由画布 opacity 提供。
 *   这样重叠笔迹不会叠加出更深/更粗的色块，导出的 alpha 也始终是干净的 255。
 * - 笔迹用二次贝塞尔中点插值，避免指针采样稀疏导致的折线锯齿。
 * - 画笔大小按「屏幕像素」换算，缩放后涂抹精度随之提高。
 */
export default function InpaintEditor({
  src,
  initialMask,
  hint,
  onChange,
}: {
  src: string;
  initialMask?: string | null;
  hint?: string;
  onChange: (mask: InpaintMask) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const [brushSize, setBrushSize] = useState(28);
  const [mode, setMode] = useState<"brush" | "eraser">("brush");
  const [scale, setScale] = useState(1);
  const drawing = useRef(false);
  const points = useRef<Point[]>([]);
  const hasMask = useRef(false);
  // 撤销/重做：每笔开始前压一份 ImageData 快照，擦错了可以退回去。
  const undoStack = useRef<ImageData[]>([]);
  const redoStack = useRef<ImageData[]>([]);
  const [historyVersion, setHistoryVersion] = useState(0);
  // 撤销/重做按钮的可用状态由 historyVersion 触发重渲染后重新读取栈长度。
  void historyVersion;

  /** 记录当前画布状态，供撤销使用。 */
  function pushHistory() {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d", { willReadFrequently: true });
    if (!canvas || !ctx) return;
    undoStack.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
    if (undoStack.current.length > 40) undoStack.current.shift();
    redoStack.current = [];
    setHistoryVersion((version) => version + 1);
  }

  function restore(snapshot: ImageData) {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.putImageData(snapshot, 0, 0);
    emit();
  }

  function undo() {
    if (drawing.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d", { willReadFrequently: true });
    const snapshot = undoStack.current.pop();
    if (!canvas || !ctx || !snapshot) return;
    redoStack.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
    restore(snapshot);
    setHistoryVersion((version) => version + 1);
  }

  function redo() {
    if (drawing.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d", { willReadFrequently: true });
    const snapshot = redoStack.current.pop();
    if (!canvas || !ctx || !snapshot) return;
    undoStack.current.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
    restore(snapshot);
    setHistoryVersion((version) => version + 1);
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key !== "z") return;
      const target = event.target as HTMLElement | null;
      // 在咒语输入框里撤销，要交给浏览器原生行为
      if (target && /^(INPUT|TEXTAREA)$/.test(target.tagName)) return;
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 画笔在画布坐标下的宽度：滑块按屏幕像素显示，缩放越大画得越细。 */
  function brushWidth() {
    const canvas = canvasRef.current;
    if (!canvas) return brushSize;
    const rect = canvas.getBoundingClientRect();
    const ratio = rect.width > 0 ? canvas.width / rect.width : 1;
    return Math.max(1, brushSize * ratio);
  }

  /** 精确扫描画布 alpha，判断选区是否存在（细小笔迹也能准确识别，擦干净后正确回退）。 */
  function computeHasMask() {
    const canvas = canvasRef.current;
    if (!canvas || !canvas.width || !canvas.height) return false;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return hasMask.current;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) return true;
    return false;
  }

  function emit() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const present = computeHasMask();
    hasMask.current = present;
    if (!present) {
      onChange({
        blob: null,
        hasMask: false,
        width: canvas.width,
        height: canvas.height,
      });
      return;
    }
    canvas.toBlob(
      (blob) =>
        onChange({
          blob,
          hasMask: true,
          width: canvas.width,
          height: canvas.height,
        }),
      "image/png",
    );
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const image = new Image();
    image.onload = () => {
      imageRef.current = image;
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (initialMask) {
        const maskImage = new Image();
        maskImage.onload = () => {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(maskImage, 0, 0, canvas.width, canvas.height);
          hasMask.current = computeHasMask();
          emit();
        };
        maskImage.src = initialMask;
      } else {
        hasMask.current = false;
        onChange({
          blob: null,
          hasMask: false,
          width: canvas.width,
          height: canvas.height,
        });
      }
    };
    image.src = src;
    return () => {
      image.src = "";
      imageRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, initialMask]);

  function canvasPoint(e: React.PointerEvent) {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  function applyBrush(ctx: CanvasRenderingContext2D) {
    ctx.lineWidth = brushWidth();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (mode === "brush") {
      ctx.globalCompositeOperation = "source-over";
      ctx.strokeStyle = "#e23c3c";
      ctx.fillStyle = "#e23c3c";
    } else {
      ctx.globalCompositeOperation = "destination-out";
      ctx.strokeStyle = "#000";
      ctx.fillStyle = "#000";
    }
  }

  /** 落笔的圆点，避免快速点击漏点。 */
  function dot(at: Point) {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    ctx.save();
    applyBrush(ctx);
    ctx.beginPath();
    ctx.arc(at.x, at.y, brushWidth() / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** 中点插值的二次曲线段，消除采样抖动造成的折线感。 */
  function smoothSegment(a: Point, b: Point, c: Point) {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    ctx.save();
    applyBrush(ctx);
    const start = mid(a, b);
    const end = mid(b, c);
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.quadraticCurveTo(b.x, b.y, end.x, end.y);
    ctx.stroke();
    ctx.restore();
  }

  function onPointerDown(e: React.PointerEvent) {
    e.currentTarget.setPointerCapture(e.pointerId);
    pushHistory();
    drawing.current = true;
    const p = canvasPoint(e);
    points.current = [p];
    dot(p);
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!drawing.current) return;
    const p = canvasPoint(e);
    const list = points.current;
    const last = list[list.length - 1];
    // 忽略亚像素抖动，避免无意义的重绘
    if (last && Math.hypot(p.x - last.x, p.y - last.y) < 0.6) return;
    list.push(p);
    if (list.length >= 3) smoothSegment(list[list.length - 3], list[list.length - 2], list[list.length - 1]);
  }

  function onPointerUp() {
    if (!drawing.current) return;
    drawing.current = false;
    const list = points.current;
    if (list.length > 1) {
      // 补齐最后半段，让笔迹跟随到抬笔位置
      const ctx = canvasRef.current?.getContext("2d");
      const last = list[list.length - 1];
      const prev = list[list.length - 2];
      if (ctx) {
        ctx.save();
        applyBrush(ctx);
        ctx.beginPath();
        ctx.moveTo(mid(prev, last).x, mid(prev, last).y);
        ctx.lineTo(last.x, last.y);
        ctx.stroke();
        ctx.restore();
      }
    }
    points.current = [];
    emit();
    setHistoryVersion((version) => version + 1);
  }

  function clearMask() {
    const canvas = canvasRef.current;
    if (!canvas || !imageRef.current) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    if (hasMask.current) pushHistory();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    hasMask.current = false;
    onChange({ blob: null, hasMask: false });
  }

  const cursor = useMemo(() => {
    const size = Math.max(8, brushSize);
    const r = size / 2;
    const stroke = mode === "brush" ? "%23e23c3c" : "%23ffffff";
    const inner = mode === "brush" ? "none" : "%23e23c3c";
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${size}' height='${size}'><circle cx='${r}' cy='${r}' r='${Math.max(1, r - 1)}' fill='${inner}' fill-opacity='${mode === "brush" ? 0 : 0.25}' stroke='${stroke}' stroke-width='1.4'/></svg>`;
    return `url("data:image/svg+xml;utf8,${svg}") ${Math.round(r)} ${Math.round(r)}, crosshair`;
  }, [brushSize, mode]);

  return (
    <div className="inpaint-editor">
      <div className="inpaint-toolbar">
        <button type="button" className={mode === "brush" ? "active" : ""} onClick={() => setMode("brush")}>🖌 画笔</button>
        <button type="button" className={mode === "eraser" ? "active" : ""} onClick={() => setMode("eraser")}>⌫ 橡皮擦</button>
        <label className="inpaint-brush-size">画笔大小<input type="range" min={6} max={120} value={brushSize} onChange={(e) => setBrushSize(Number(e.target.value))} /><span>{brushSize}px</span></label>
        <button type="button" disabled={!undoStack.current.length} onClick={undo} title="撤销上一笔（⌘/Ctrl+Z）">↶ 撤销</button>
        <button type="button" disabled={!redoStack.current.length} onClick={redo} title="重做（⇧⌘/Ctrl+Z）">↷ 重做</button>
        <button type="button" onClick={clearMask}>清空选区</button>
        <label className="inpaint-zoom">缩放<input type="range" min={0.5} max={2.5} step={0.1} value={scale} onChange={(e) => setScale(Number(e.target.value))} /><span>{Math.round(scale * 100)}%</span></label>
      </div>
      <div className="inpaint-canvas-wrap" style={{ maxHeight: "62vh", overflow: "auto" }}>
        <div
          className="inpaint-canvas-frame"
          style={{
            width: `${scale * 100}%`,
            maxWidth: scale > 1 ? "none" : "100%",
          }}
        >
          <img
            src={src}
            alt="返修底图"
            draggable={false}
            className="inpaint-base-image"
          />
          <canvas
            ref={canvasRef}
            className="inpaint-canvas inpaint-canvas-overlay"
            style={{ cursor, touchAction: "none" }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onPointerLeave={onPointerUp}
          />
        </div>
      </div>
      <p className="inpaint-hint">
        {hint ||
          "用画笔涂抹出需要修改的区域（红色为已选区），用橡皮擦抹掉涂错的部分，⌘/Ctrl+Z 撤销。"}
      </p>
    </div>
  );
}
