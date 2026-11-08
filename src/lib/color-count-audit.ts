/**
 * 多色款识别的自检。图片里有几件不同颜色的服装，识别结果就必须是几款，名字必须和色值对得上。
 * 这里全是不调用模型的纯逻辑，用来发现“漏了一件”和“名字与颜色对不上”，发现后由调用方重试或标记人工确认。
 */

export type Box = { x: number; y: number; width: number; height: number };
export type CountedItem = { name: string; hex: string; boundingBox?: Box };

export type ColorFamily =
  | "white"
  | "gray"
  | "black"
  | "beige"
  | "brown"
  | "red"
  | "pink"
  | "orange"
  | "yellow"
  | "green"
  | "blue"
  | "purple";

function hexToRgb(hex: string): [number, number, number] | undefined {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return undefined;
  const value = parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/** 由色值判断色系（偏感知的粗分类，只用来和名字做交叉核对，不用来给颜色命名）。 */
export function familyFromHex(hex: string): ColorFamily | undefined {
  const rgb = hexToRgb(hex);
  if (!rgb) return undefined;
  const [r, g, b] = rgb.map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  if (l < 0.13) return "black";
  if (s < 0.1) return l > 0.82 ? "white" : l < 0.2 ? "black" : "gray";
  // 很亮的颜色不论带一点什么色偏（冷白偏蓝绿、暖白偏黄），都是“白”：商品图的白色常带光线色偏。
  if (l > 0.93) return "white";
  if (l > 0.86 && s < 0.5) return "white";
  // 低饱和的暖色浅色：米白/象牙/奶油/杏/驼/卡其一类，归为 beige（白与棕之间的中性暖色）
  if (l > 0.55 && s < 0.5 && h >= 15 && h <= 65) return "beige";
  if (h < 15 || h >= 345) return l > 0.7 ? "pink" : l < 0.3 && s < 0.7 ? "brown" : "red";
  if (h < 45) return s < 0.55 && l > 0.5 ? "beige" : l < 0.4 ? "brown" : "orange";
  if (h < 70) return l > 0.75 ? "beige" : s < 0.5 && l < 0.45 ? "brown" : "yellow";
  if (h < 170) return "green";
  if (h < 255) return "blue";
  if (h < 300) return "purple";
  return l > 0.65 ? "pink" : "purple";
}

const NAME_FAMILIES: Array<[RegExp, ColorFamily]> = [
  [/粉|藕|玫瑰|桃|樱|蔷薇/, "pink"],
  [/酒红|枣红|砖红|红|朱|绛/, "red"],
  [/橙|橘|珊瑚/, "orange"],
  [/黄|姜|芥末|鹅黄/, "yellow"],
  [/绿|橄榄|墨绿|薄荷|军绿|翠/, "green"],
  [/蓝|藏青|靛|牛仔|雾霾|天青|宝石/, "blue"],
  [/紫|丁香|薰衣草|葡萄/, "purple"],
  [/棕|咖|驼|褐|巧克力|焦糖|可可/, "brown"],
  [/米|杏|卡其|奶油|奶茶|燕麦|象牙|肤|裸/, "beige"],
  [/黑|炭/, "black"],
  [/灰|银|烟/, "gray"],
  [/白|奶白|冷白/, "white"],
];

/** 由名字判断色系；“米白/象牙/奶白”这类介于白和米色之间的名字同时属于 white 和 beige。 */
export function familiesFromName(name: string): ColorFamily[] {
  const text = name.trim();
  if (!text) return [];
  const found: ColorFamily[] = [];
  if (/米白|奶白|象牙|奶油白|乳白|冷白|暖白|纯白|白/.test(text) && !/黑/.test(text)) found.push("white");
  if (/米白|奶白|象牙|奶油白|乳白/.test(text)) found.push("beige");
  if (/驼|卡其|杏|燕麦|奶茶/.test(text)) found.push("beige", "brown");
  for (const [pattern, family] of NAME_FAMILIES)
    if (pattern.test(text) && !found.includes(family)) found.push(family);
  return found;
}

const CLOSE_FAMILIES: Array<[ColorFamily, ColorFamily]> = [
  ["white", "beige"],
  ["beige", "brown"],
  ["white", "gray"],
  ["gray", "black"],
  ["pink", "red"],
  ["pink", "beige"],
  ["red", "orange"],
  ["red", "brown"],
  ["orange", "brown"],
  ["orange", "yellow"],
  ["yellow", "beige"],
  ["blue", "purple"],
  ["blue", "gray"],
  ["green", "gray"],
  ["green", "blue"],
  ["purple", "pink"],
];

function related(a: ColorFamily, b: ColorFamily) {
  return a === b || CLOSE_FAMILIES.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

/**
 * 名字和色值是否对得上。名字里的色系与色值色系相同或相邻算对得上；
 * 完全不沾边（例如把 #EECFC9 的粉色叫成“米白色”之外的“蓝色”）才算对不上。
 * 名字不含颜色词、色值无法解析时不判断（返回 true）。
 */
export function nameMatchesHex(name: string, hex: string) {
  const fromHex = familyFromHex(hex);
  const fromName = familiesFromName(name);
  if (!fromHex || !fromName.length) return true;
  return fromName.some((family) => related(family, fromHex));
}

/** 名字和色值明显对不上：色值属于粉色/红色/蓝色这类有彩色系，名字却是白/灰/黑/米这类无彩色系，或相反。 */
export function nameContradictsHex(name: string, hex: string) {
  const fromHex = familyFromHex(hex);
  const fromName = familiesFromName(name);
  if (!fromHex || !fromName.length) return false;
  if (fromName.some((family) => family === fromHex)) return false;
  const neutral = new Set<ColorFamily>(["white", "gray", "black", "beige"]);
  const hexNeutral = neutral.has(fromHex);
  const nameAllNeutral = fromName.every((family) => neutral.has(family));
  const nameAllChromatic = fromName.every((family) => !neutral.has(family));
  // 粉、红、蓝等有彩色的色值，被叫成纯无彩色的名字（或反过来）：这是最典型的“看错色”。
  if (!hexNeutral && nameAllNeutral) return true;
  if (hexNeutral && nameAllChromatic) return true;
  return !fromName.some((family) => related(family, fromHex));
}

/**
 * 按横向位置排序后，相邻两件的中心间距远大于常规间距的地方，很可能漏了一件。
 * 只在 3 件以上、版面像一排陈列时才推断；返回疑似漏检的空位数量。
 */
export function suspectedMissingInRow(items: Array<{ boundingBox?: Box }>) {
  const boxes = items
    .map((item) => item.boundingBox)
    .filter((box): box is Box => Boolean(box && box.width > 0 && box.height > 0));
  if (boxes.length < 3) return 0;
  const centerY = boxes.map((box) => box.y + box.height / 2);
  const avgHeight = boxes.reduce((sum, box) => sum + box.height, 0) / boxes.length;
  // 不是一排：纵向中心差超过平均高度的一半就不推断
  if (Math.max(...centerY) - Math.min(...centerY) > avgHeight * 0.5) return 0;
  const centers = boxes.map((box) => box.x + box.width / 2).sort((a, b) => a - b);
  const gaps = centers.slice(1).map((value, index) => value - centers[index]);
  const sorted = [...gaps].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  if (!(median > 0.02)) return 0;
  let missing = 0;
  for (const gap of gaps) {
    const slots = Math.round(gap / median);
    if (slots >= 2 && gap > median * 1.6) missing += slots - 1;
  }
  return missing;
}

export type CountAudit = {
  /** 模型自己数出的图中服装件数；没数就是 undefined */
  declared?: number;
  listed: number;
  /** 件数对不上、或位置间距显示漏了件 */
  countProblem?: string;
  /** 名字和色值对不上的色款序号（从 0 起） */
  nameMismatches: number[];
  /** 需要重试一次的原因；没有就不用重试 */
  retryHint?: string;
};

export function auditColorCount(declared: number | undefined, items: CountedItem[]): CountAudit {
  const listed = items.length;
  const nameMismatches = items.flatMap((item, index) => (nameContradictsHex(item.name, item.hex) ? [index] : []));
  const missingByGap = suspectedMissingInRow(items);
  let countProblem: string | undefined;
  if (declared !== undefined && declared > listed)
    countProblem = `图中数出 ${declared} 件，只识别出 ${listed} 件，漏了 ${declared - listed} 件`;
  else if (declared !== undefined && declared < listed)
    countProblem = `图中数出 ${declared} 件，却列出了 ${listed} 款，可能把同一件重复列入`;
  else if (missingByGap > 0)
    countProblem = `按位置间距推断，识别出的 ${listed} 款之间可能漏了 ${missingByGap} 件`;
  const hints: string[] = [];
  if (countProblem) hints.push(countProblem);
  if (nameMismatches.length)
    hints.push(
      `第 ${nameMismatches.map((index) => index + 1).join("、")} 款的名字与色值不符（${nameMismatches
        .map((index) => `${items[index].name} ${items[index].hex}`)
        .join("；")}）`,
    );
  return { declared, listed, countProblem, nameMismatches, retryHint: hints.length ? hints.join("；") : undefined };
}
