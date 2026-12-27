/**
 * 标准 sRGB ↔ CIE Lab (D65) 与 CIEDE2000 (ΔE00) 颜色差异及色相混淆判断工具。
 * 所有色彩转换与距离计算均在标准 sRGB / D65 空间下进行，不依赖全局灰度世界白平衡。
 */

export type RgbColor = { r: number; g: number; b: number };
export type LabColor = { L: number; a: number; b: number };

const HEX_PATTERN = /^#?[0-9A-F]{6}$/i;

export function normalizeHexColor(value: string | undefined, fallback = ""): string {
  const cleaned = (value || "").trim().replace(/^0x/i, "").replace(/^#/, "");
  if (!HEX_PATTERN.test(cleaned)) return fallback;
  return `#${cleaned.toUpperCase()}`;
}

export function isValidHex6(value: string | undefined): boolean {
  return Boolean(value && /^#[0-9A-F]{6}$/i.test(value.trim()));
}

export function hexToRgb(hex: string): RgbColor {
  const normalized = normalizeHexColor(hex, "#808080").slice(1);
  return {
    r: Number.parseInt(normalized.slice(0, 2), 16),
    g: Number.parseInt(normalized.slice(2, 4), 16),
    b: Number.parseInt(normalized.slice(4, 6), 16),
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    "#" +
    [clamp(r), clamp(g), clamp(b)]
      .map((channel) => channel.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase()
  );
}

function srgbChannelToLinear(value: number): number {
  const n = value / 255;
  return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
}

function linearToSrgbChannel(linear: number): number {
  const c = Math.max(0, Math.min(1, linear));
  const out = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(out * 255)));
}

export function rgbToLab(r: number, g: number, b: number): LabColor {
  const rl = srgbChannelToLinear(r);
  const gl = srgbChannelToLinear(g);
  const bl = srgbChannelToLinear(b);
  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
  const y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.072175;
  const z = (rl * 0.0193339 + gl * 0.119192 + bl * 0.9503041) / 1.08883;
  const f = (t: number) =>
    t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return {
    L: Number((116 * fy - 16).toFixed(2)),
    a: Number((500 * (fx - fy)).toFixed(2)),
    b: Number((200 * (fy - fz)).toFixed(2)),
  };
}

export function labToRgb(L: number, a: number, b: number): RgbColor {
  const fy = (L + 16) / 116;
  const fx = a / 500 + fy;
  const fz = fy - b / 200;
  const inv = (t: number) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  const x = inv(fx) * 0.95047;
  const y = inv(fy) * 1.0;
  const z = inv(fz) * 1.08883;
  const rl = x * 3.2404542 + y * -1.5371385 + z * -0.4985314;
  const gl = x * -0.969266 + y * 1.8760108 + z * 0.041556;
  const bl = x * 0.0556434 + y * -0.2040259 + z * 1.0572252;
  return {
    r: linearToSrgbChannel(rl),
    g: linearToSrgbChannel(gl),
    b: linearToSrgbChannel(bl),
  };
}

export function hexToLab(hex: string): LabColor {
  const { r, g, b } = hexToRgb(hex);
  return rgbToLab(r, g, b);
}

/**
 * 标准 CIEDE2000 (ΔE00) 色差计算（kL=kC=kH=1）。
 * ΔE00 ≤ 3: 接近目标；3~5: 轻微差异（结合光影判断）；> 5: 明显偏色。
 */
export function deltaE00(lab1: LabColor, lab2: LabColor): number {
  const deg2rad = Math.PI / 180;
  const rad2deg = 180 / Math.PI;
  const { L: L1, a: a1, b: b1 } = lab1;
  const { L: L2, a: a2, b: b2 } = lab2;

  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cbar = (C1 + C2) / 2;
  const Cbar7 = Cbar ** 7;
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + 25 ** 7)));

  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);

  const hueAngle = (ap: number, bVal: number) => {
    if (ap === 0 && bVal === 0) return 0;
    const h = Math.atan2(bVal, ap) * rad2deg;
    return h >= 0 ? h : h + 360;
  };
  const h1p = hueAngle(a1p, b1);
  const h2p = hueAngle(a2p, b2);

  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p !== 0) {
    if (Math.abs(h2p - h1p) <= 180) dhp = h2p - h1p;
    else if (h2p - h1p > 180) dhp = h2p - h1p - 360;
    else dhp = h2p - h1p + 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp / 2) * deg2rad);

  const Lbarp = (L1 + L2) / 2;
  const Cbarp = (C1p + C2p) / 2;
  let hbarp = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) hbarp = (h1p + h2p) / 2;
    else if (h1p + h2p < 360) hbarp = (h1p + h2p + 360) / 2;
    else hbarp = (h1p + h2p - 360) / 2;
  }

  const T =
    1 -
    0.17 * Math.cos((hbarp - 30) * deg2rad) +
    0.24 * Math.cos((2 * hbarp) * deg2rad) +
    0.32 * Math.cos((3 * hbarp + 6) * deg2rad) -
    0.2 * Math.cos((4 * hbarp - 63) * deg2rad);

  const dTheta = 30 * Math.exp(-(((hbarp - 275) / 25) ** 2));
  const Cbarp7 = Cbarp ** 7;
  const RC = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + 25 ** 7));
  const Lbarp50Sq = (Lbarp - 50) ** 2;
  const SL = 1 + (0.015 * Lbarp50Sq) / Math.sqrt(20 + Lbarp50Sq);
  const SC = 1 + 0.045 * Cbarp;
  const SH = 1 + 0.015 * Cbarp * T;
  const RT = -Math.sin(2 * dTheta * deg2rad) * RC;

  return Math.sqrt(
    (dLp / SL) ** 2 +
      (dCp / SC) ** 2 +
      (dHp / SH) ** 2 +
      RT * (dCp / SC) * (dHp / SH),
  );
}

export function hexDeltaE00(hexA: string, hexB: string): number {
  return deltaE00(hexToLab(hexA), hexToLab(hexB));
}

export type DisambiguationCandidate = {
  hex: string;
  name: string;
};

/**
 * 识别最容易受实拍白平衡或阴影影响的相近色（如纯黑 vs 深藏青、米白 vs 浅杏色）。
 * 当出现这类歧义时，主动返回两个可选色块并触发人工复核，而非静默猜错。
 */
export function detectAmbiguousColorPair(
  hex: string,
  hintName = "",
): { ambiguous: boolean; reason?: string; candidates?: [DisambiguationCandidate, DisambiguationCandidate] } {
  if (!isValidHex6(hex)) return { ambiguous: false };
  const lab = hexToLab(hex);
  const chroma = Math.hypot(lab.a, lab.b);

  // 深黑 vs 深藏青（典型如 ZM11829 黑色款被偏蓝估成 #1A1F2E）
  const looksDarkBlueOrBlack =
    lab.L <= 24 &&
    chroma <= 24 &&
    (lab.b < -2 || /黑|藏青|藏蓝|navy|black/i.test(hintName));
  if (looksDarkBlueOrBlack && (lab.b < -2 || lab.L > 8 || /黑|藏青|藏蓝/i.test(hintName))) {
    // 只有纯黑(#000000~#0E0E0E 无蓝偏)与明显偏青的深色之间，若名字和像素倾向存在交叉或接近边界则给出二选一
    const isStrongConflict =
      (/黑/i.test(hintName) && lab.b < -4) ||
      (/藏青|藏蓝|navy/i.test(hintName) && chroma < 8) ||
      (lab.L >= 7 && lab.L <= 22 && lab.b <= -3 && lab.b >= -22);
    if (isStrongConflict) {
      return {
        ambiguous: true,
        reason: "深黑色与深藏青在暗部光线下容易混淆，请点选实际目标色",
        candidates: [
          { hex: "#0A0A0C", name: "纯黑色" },
          { hex: "#162038", name: "深藏青色" },
        ],
      };
    }
  }

  // 米白 vs 浅杏 / 浅卡其（暖中性高明度区）
  const looksOffWhiteOrApricot =
    lab.L >= 74 &&
    lab.L <= 95 &&
    chroma >= 4 &&
    chroma <= 20 &&
    lab.b >= 3;
  if (looksOffWhiteOrApricot && (chroma >= 7 || /米|奶|杏|卡其|cream|oat|beige/i.test(hintName))) {
    return {
      ambiguous: true,
      reason: "米白色与浅杏/浅卡其受暖光影响接近，请点选实际目标色",
      candidates: [
        { hex: "#F4EFE6", name: "米白色" },
        { hex: "#E5D3BC", name: "浅杏色" },
      ],
    };
  }

  return { ambiguous: false };
}
