const SHEIN_ORIGIN = "https://us.shein.com";
const NON_TOP_WORDS = /\b(dress|gown|skirt|pants|trousers|jeans|leggings|shorts|jumpsuit|romper|swimsuit|swimwear|bikini|jacket|coat|blazer|trench|two[ -]?piece|three[ -]?piece)\b/i;
const CATEGORY_RULES = {
  上衣: { include: /\b(shirt|blouse|top|tee|t-shirt|sweater|pullover|hoodie|sweatshirt|vest|tank|camisole|polo|bandeau)\b/i, exclude: NON_TOP_WORDS },
  裤子: { include: /\b(pants|trousers|jeans|leggings|shorts|joggers|cargo)\b/i, exclude: /\b(dress|gown|skirt|jumpsuit|romper|swimsuit|bikini|set)\b/i },
  裤装: { include: /\b(pants|trousers|jeans|leggings|shorts|joggers|cargo)\b/i, exclude: /\b(dress|gown|skirt|jumpsuit|romper|swimsuit|bikini|set)\b/i },
  裙子: { include: /\bskirt\b/i, exclude: /\b(dress|gown|skort|set)\b/i },
  半身裙: { include: /\bskirt\b/i, exclude: /\b(dress|gown|skort|set)\b/i },
  连衣裙: { include: /\b(dress|gown)\b/i, exclude: /\b(set|skirt set|dress pants)\b/i },
  外套: { include: /\b(jacket|coat|blazer|trench|cardigan|shacket|outerwear)\b/i, exclude: /\b(dress|gown|skirt|pants set|shorts set)\b/i },
  套装: { include: /\b(set|suit|two[ -]?piece|three[ -]?piece|2pcs|3pcs)\b/i, exclude: /\b(single|only)\b/i },
  运动服: { include: /\b(activewear|sportswear|yoga|workout|gym|athletic)\b/i, exclude: /\b(swim|bikini)\b/i },
  内搭: { include: /\b(base layer|thermal|underwear|bra|shapewear|slip|tank|camisole|cami|bodysuit)\b/i, exclude: /\b(dress|gown|jacket|coat|cardigan)\b/i },
  泳装: { include: /\b(swimsuit|swimwear|bikini|tankini|swim)\b/i, exclude: /\b(dress|gown|casual top)\b/i },
  礼服: { include: /\b(evening dress|formal dress|gown|wedding dress|bridesmaid dress|cocktail dress)\b/i, exclude: /\b(casual|shirt dress|sweater dress)\b/i },
};

const SUBCATEGORY_RULES = [
  // Compound dress types must win before their shared top keywords (吊带/衬衫/针织).
  { source: /吊带裙|slip dress|cami(?:sole)? dress/i, include: /\b(slip|cami|camisole)\b.{0,30}\bdress\b/i, label: "吊带裙" },
  { source: /针织裙|knit(?:ted)? dress|sweater dress/i, include: /\b(knit|knitted|sweater) dress\b/i, label: "针织裙" },
  { source: /衬衫裙|shirt dress/i, include: /\bshirt dress\b/i, label: "衬衫裙" },
  { source: /裹身裙|wrap dress/i, include: /\bwrap dress\b/i, label: "裹身裙" },
  { source: /A字连衣裙|a.?line dress/i, include: /\ba[ -]?line dress\b/i, label: "A字连衣裙" },
  { source: /直筒连衣裙|shift dress/i, include: /\b(shift|straight) dress\b/i, label: "直筒连衣裙" },
  { source: /牛仔.*(?:短裙|半身裙)|(?:短裙|半身裙).*牛仔|denim.*skirt/i, include: /\bdenim\b.*\bskirt\b|\bskirt\b.*\bdenim\b/i, label: "牛仔半身裙" },
  { source: /T恤|t-?shirt|tee/i, include: /\b(t-?shirt|tee)\b/i },
  { source: /衬衫|blouse|button.?up shirt|shirt/i, include: /\b(blouse|button[ -]?(?:up|down) shirt|shirt)\b/i, exclude: /\b(t-?shirt|shirt dress|shirt jacket)\b/i },
  { source: /开衫|cardigan/i, include: /\bcardigan\b/i },
  { source: /毛衣|sweater|pullover/i, include: /\b(sweater|pullover)\b/i, exclude: /\b(cardigan|dress)\b/i },
  { source: /针织衫|knit/i, include: /\b(knit|knitted)\b/i, exclude: /\b(dress|skirt|pants|cardigan set)\b/i },
  { source: /卫衣|hoodie|sweatshirt/i, include: /\b(hoodie|sweatshirt)\b/i },
  { source: /吊带|camisole|cami/i, include: /\b(camisole|cami|strappy top)\b/i, exclude: /\b(dress|gown)\b/i },
  { source: /抹胸|tube top|bandeau/i, include: /\b(tube top|bandeau|strapless top)\b/i },
  { source: /背心|马甲|vest|tank/i, include: /\b(vest|tank top)\b/i, exclude: /\b(dress|jacket|coat)\b/i },
  { source: /Polo|polo shirt/i, include: /\bpolo\b/i },
  { source: /牛仔裤|jeans/i, include: /\b(jeans|denim pants)\b/i },
  { source: /阔腿裤|wide.?leg/i, include: /\bwide[ -]?leg\b/i },
  { source: /工装裤|cargo/i, include: /\bcargo\b/i },
  { source: /瑜伽裤|紧身裤|leggings/i, include: /\b(leggings|yoga pants)\b/i },
  { source: /短裤|shorts/i, include: /\bshorts\b/i, exclude: /\bset\b/i },
  { source: /西裤|休闲裤|trousers/i, include: /\b(trousers|dress pants|casual pants)\b/i },
  { source: /百褶裙|pleated skirt/i, include: /\bpleated skirt\b/i },
  { source: /包臀裙|bodycon skirt/i, include: /\b(bodycon|pencil) skirt\b/i },
  { source: /牛仔裙|denim skirt/i, include: /\bdenim skirt\b/i },
  { source: /A字裙|a.?line skirt/i, include: /\ba[ -]?line skirt\b/i, label: "A字裙" },
  { source: /鱼尾裙|mermaid skirt/i, include: /\b(mermaid|fishtail) skirt\b/i, label: "鱼尾裙" },
  { source: /半身裙|长裙|短裙|伞裙|skirt/i, include: /\bskirt\b/i, exclude: /\bdress\b/i, label: "半身裙", generic: true },
  { source: /连衣裙|dress/i, include: /\b(dress|gown)\b/i, label: "连衣裙", generic: true },
  { source: /西装外套|blazer/i, include: /\bblazer\b/i },
  { source: /风衣|trench/i, include: /\btrench\b/i },
  { source: /羽绒服|down jacket|puffer/i, include: /\b(down|puffer) (?:jacket|coat)\b/i },
  { source: /牛仔外套|denim jacket/i, include: /\bdenim jacket\b/i },
  { source: /夹克|jacket/i, include: /\bjacket\b/i, exclude: /\bshirt jacket\b/i },
  { source: /套装|two.?piece|set/i, include: /\b(set|suit|two[ -]?piece|three[ -]?piece|2pcs|3pcs)\b/i },
  { source: /泳装|泳衣|比基尼|swim|bikini/i, include: /\b(swimsuit|swimwear|bikini|tankini|swim)\b/i },
  { source: /运动|瑜伽|activewear|sportswear/i, include: /\b(activewear|sportswear|yoga|workout|gym|athletic)\b/i },
  { source: /礼服|婚纱|伴娘|gown|formal/i, include: /\b(evening dress|formal dress|gown|wedding dress|bridesmaid dress|cocktail dress)\b/i },
];

function exactTypeTarget(input = {}) {
  const category = String(input.category || "").trim();
  const subcategory = String(input.subcategory || "").trim();
  const garmentType = String(input.garmentType || "").trim();
  const length = String(input.length || "").trim();
  const silhouette = String(input.silhouette || "").trim();
  const material = String(input.material || "").trim();
  const fit = String(input.fit || "").trim();
  const source = [garmentType, subcategory, silhouette, length, material, fit].filter(Boolean).join(" ");
  const rule = SUBCATEGORY_RULES.find(item => item.source.test(source));
  const features = [];
  if (/牛仔|denim/i.test(source)) features.push({ label: "牛仔", include: /\bdenim\b/i });
  if (/高腰|high.?waist/i.test(source) && /裙|裤|skirt|pants|trousers|shorts/i.test(source))
    features.push({ label: "高腰", include: /\bhigh[ -]?waist(?:ed)?\b/i });
  if (/包臀|铅笔|bodycon|pencil/i.test(source) && /裙|dress|skirt/i.test(source))
    features.push({ label: "包臀", include: /\b(bodycon|pencil)\b/i });
  if (/百褶|pleated/i.test(source)) features.push({ label: "百褶", include: /\bpleated\b/i });
  if (/A字|a.?line/i.test(source)) features.push({ label: "A字", include: /\ba[ -]?line\b/i });
  if (/短款|短裙|mini/i.test(source) && ["裙子", "连衣裙", "礼服"].includes(category))
    features.push({ label: "短款", include: /\bmini\b/i });
  if (/长款|长裙|maxi/i.test(source) && ["裙子", "连衣裙", "礼服"].includes(category))
    features.push({ label: "长款", include: /\b(maxi|long)\b/i, exclude: /\bmini\b/i });
  if (/短款|露脐|crop/i.test(source) && ["上衣", "外套"].includes(category))
    features.push({ label: "短款", include: /\bcrop(?:ped)?\b/i });
  return {
    category,
    source,
    rule,
    features,
    known: Boolean(rule),
    specific: Boolean(rule && (!rule.generic || features.length)),
    label: [rule?.label || subcategory || garmentType, ...features.map(item => item.label)].filter(Boolean).filter((value, index, all) => all.indexOf(value) === index).join(" · "),
  };
}

function exactTypeMatch(title, input = {}) {
  const target = exactTypeTarget(input);
  const value = String(title || "");
  const coreMatched = Boolean(target.rule && target.rule.include.test(value) && (!target.rule.exclude || !target.rule.exclude.test(value)));
  const featuresMatched = target.features.every(feature => feature.include.test(value) && (!feature.exclude || !feature.exclude.test(value)));
  return { known: target.known, specific: target.specific, matched: coreMatched && featuresMatched, label: target.label };
}

function featureConflict(value, label) {
  if (label === "高腰") return /\b(low[ -]?(?:rise|waist(?:ed)?))\b/i.test(value);
  if (label === "包臀") return /\b(pleated|a[ -]?line|flared|tiered|skater|circle)\b/i.test(value);
  if (label === "百褶") return /\b(bodycon|pencil|mermaid|fishtail)\b/i.test(value);
  if (label === "A字") return /\b(bodycon|pencil|mermaid|fishtail|pleated)\b/i.test(value);
  if (label === "短款") return /\b(maxi|midi|longline|floor[ -]?length)\b/i.test(value);
  if (label === "长款") return /\b(mini|micro|cropped?)\b/i.test(value);
  return false;
}

function similarTypeMatch(title, input = {}) {
  const target = exactTypeTarget(input);
  const value = String(title || "");
  if (!categoryCompatible(value, target.category))
    return { known: target.known, matched: false, exact: false, tier: "none", label: target.label, matchedFeatures: 0 };
  const coreMatched = target.rule
    ? target.rule.include.test(value) && (!target.rule.exclude || !target.rule.exclude.test(value))
    : true;
  if (!coreMatched)
    return { known: target.known, matched: false, exact: false, tier: "none", label: target.label, matchedFeatures: 0 };
  const conflicts = target.features.filter(feature => featureConflict(value, feature.label));
  if (conflicts.length)
    return { known: target.known, matched: false, exact: false, tier: "none", label: target.label, matchedFeatures: 0 };
  const matchedFeatures = target.features.filter(feature => feature.include.test(value) && (!feature.exclude || !feature.exclude.test(value))).length;
  const exact = Boolean(target.rule) && matchedFeatures === target.features.length;
  return {
    known: target.known,
    matched: true,
    exact,
    tier: exact ? "exact_type" : "similar_type",
    label: target.label || target.rule?.label || target.category,
    matchedFeatures,
  };
}

function categoryCompatible(title, category) {
  const rule = CATEGORY_RULES[category];
  return Boolean(rule && rule.include.test(title) && (!rule.exclude || !rule.exclude.test(title)));
}

function subcategoryMatch(title, subcategory) {
  const rule = SUBCATEGORY_RULES.find(item => item.source.test(String(subcategory || "")));
  if (!rule) return { known: false, matched: false };
  return { known: true, matched: rule.include.test(title) && (!rule.exclude || !rule.exclude.test(title)) };
}

function soldCount(text) {
  const match = String(text || "").match(/([\d,.]+)\s*([kKmM])?\s*\+?\s+sold\b/i);
  if (!match) return 0;
  return Number(match[1].replace(/,/g, "")) * (match[2]?.toLowerCase() === "k" ? 1000 : match[2]?.toLowerCase() === "m" ? 1000000 : 1);
}

function rankCandidate(item, query, category, subcategory = "", garmentType = "", length = "", silhouette = "", material = "", fit = "") {
  const title = item.title.toLowerCase();
  const similarity = similarTypeMatch(title, { category, subcategory, garmentType, length, silhouette, material, fit });
  if (!similarity.matched) return -Infinity;
  const tokens = [...new Set(query.toLowerCase().split(/\W+/).filter(word => word.length >= 4 && !["women", "woman", "sleeve", "color"].includes(word)))];
  const matched = tokens.filter(word => title.includes(word)).length;
  const color = query.toLowerCase().match(/\b(white|black|blue|pink|red|green|brown|beige|gray)\b/)?.[1];
  const colorScore = color ? (title.includes(color) ? 8 : -4) : 0;
  const subtype = subcategoryMatch(title, subcategory);
  return (similarity.exact ? 2000 : 1000) + similarity.matchedFeatures * 120 + (subtype.matched ? 100 : 0) + matched * 12 + colorScore;
}

function prioritizeCandidates(items, query, category, subcategory = "", garmentType = "", length = "", silhouette = "", material = "", fit = "") {
  return items
    .map(item => {
      const subtype = subcategoryMatch(item.title, subcategory);
      const similarity = similarTypeMatch(item.title, { category, subcategory, garmentType, length, silhouette, material, fit });
      return { ...item, score: rankCandidate(item, query, category, subcategory, garmentType, length, silhouette, material, fit), salesCount: soldCount(item.salesText), subcategoryKnown: subtype.known, subcategoryMatched: subtype.matched, exactTypeKnown: similarity.known, exactTypeMatched: similarity.exact, exactTypeLabel: similarity.label, matchTier: similarity.tier, matchedFeatures: similarity.matchedFeatures };
    })
    .filter(item => Number.isFinite(item.score))
    .sort((a, b) => Number(b.exactTypeMatched) - Number(a.exactTypeMatched) || b.matchedFeatures - a.matchedFeatures || b.salesCount - a.salesCount || b.score - a.score);
}

function relaxedSearchQuery(query) {
  return [...new Set(String(query || "")
    .replace(/\b(high[ -]?waist(?:ed)?|bodycon|pencil|mini|maxi|cropped?|long[ -]?sleeve|short[ -]?sleeve)\b/gi, " ")
    .toLowerCase().split(/\s+/).filter(Boolean))].join(" ");
}

function isSheinProductUrl(raw) {
  try {
    const url = new URL(raw, SHEIN_ORIGIN);
    return url.origin === SHEIN_ORIGIN && /-p-\d+\.html$/.test(url.pathname);
  } catch { return false; }
}

function scanSearchPage() {
  const cards = [...document.querySelectorAll('[role="listitem"].bs-product-card, .product-list__item')];
  const seen = new Set();
  const items = cards.map(card => {
    const anchor = [...card.querySelectorAll('a[href*="-p-"]')].find(a => a.getAttribute('aria-label') && /-p-\d+\.html/.test(a.getAttribute('href') || ''));
    if (!anchor) return null;
    const url = new URL(anchor.getAttribute('href'), location.origin).toString();
    if (seen.has(url)) return null;
    seen.add(url);
    const salesText = (card.innerText || '').match(/[\d,.]+\s*[kKmM]?\s*\+?\s+sold\b/i)?.[0] || '';
    return { url, title: anchor.getAttribute('aria-label') || '', salesText };
  }).filter(Boolean);
  return { items, pageText: (document.body?.innerText || '').slice(0, 4000) };
}

function scanProductPage() {
  const imagesByKey = new Map();
  for (const img of document.querySelectorAll('img[alt*=" - View "]')) {
    const alt = img.getAttribute('alt') || '';
    const view = Number(alt.match(/ - View (\d+)/)?.[1] || 0);
    const source = img.getAttribute('src') || '';
    const dataSource = img.getAttribute('data-src') || '';
    const raw = source.includes('img.ltwebstatic.com') ? source : dataSource;
    if (!view || !raw || !raw.includes('img.ltwebstatic.com')) continue;
    const imageUrl = new URL(raw, location.origin).toString();
    const original = imageUrl.replace(/_thumbnail_[^/.]+\.(?:webp|avif|png|jpe?g)(?:\?.*)?$/i, '.jpg');
    const key = original.split('/').pop();
    if (!key) continue;
    const fallback = dataSource.includes('img.ltwebstatic.com') ? new URL(dataSource, location.origin).toString() : imageUrl;
    const previous = imagesByKey.get(key);
    if (!previous || fallback.length > previous.fallback.length) imagesByKey.set(key, { view, original, fallback, alt });
  }
  const images = [...imagesByKey.values()].sort((a, b) => a.view - b.view);
  return { images, pageText: (document.body?.innerText || '').slice(0, 3000) };
}

function createSheinReferenceFinder(BrowserWindow) {
  let window;
  function ensureWindow() {
    if (window && !window.isDestroyed()) return window;
    window = new BrowserWindow({
      title: "SHEIN 姿势参考图查找", width: 1300, height: 900, show: false,
      webPreferences: { partition: "persist:shein-reference", nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, backgroundThrottling: false },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event, url) => {
      if (!url.startsWith(`${SHEIN_ORIGIN}/`)) event.preventDefault();
    });
    window.on("closed", () => { window = undefined; });
    return window;
  }
  async function load(url) {
    const browser = ensureWindow();
    try { await browser.loadURL(url); }
    catch (error) {
      if (!/ERR_ABORTED|\(-3\)/.test(error instanceof Error ? error.message : "")) throw error;
    }
    return browser;
  }
  async function poll(browser, scanner, ready, limit = 25) {
    for (let attempt = 0; attempt < limit; attempt++) {
      if (new URL(browser.webContents.getURL()).pathname.startsWith("/risk/challenge")) {
        await waitForVerification(browser);
        continue;
      }
      const result = await browser.webContents.executeJavaScript(`(${scanner.toString()})()`);
      if (/verify you are human|security verification|captcha|access denied/i.test(result.pageText || "")) {
        await waitForVerification(browser);
        continue;
      }
      if (ready(result)) return result;
      await new Promise(resolve => setTimeout(resolve, 600));
    }
    throw new Error("SHEIN 页面未加载出可用商品或主图，请稍后重试");
  }
  async function waitForVerification(browser) {
    browser.show();
    browser.focus();
    browser.moveTop();
    for (let attempt = 0; attempt < 600; attempt++) {
      if (browser.isDestroyed()) throw new Error("SHEIN 验证窗口已关闭，请重新运行 Skill");
      const currentUrl = browser.webContents.getURL();
      let challenged = false;
      try {
        challenged = new URL(currentUrl).pathname.startsWith("/risk/challenge") || await browser.webContents.executeJavaScript(`(() => /verify you are human|security verification|captcha|access denied/i.test((document.body?.innerText || '').slice(0,5000)))()`);
      } catch { challenged = true; }
      if (!challenged) {
        browser.hide();
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error("SHEIN 页面验证等待超时，请重新运行 Skill");
  }
  async function find({ query, category, subcategory = "", garmentType = "", length = "", silhouette = "", material = "", fit = "", minimumReferenceImages = 3 }) {
    const search = String(query || "").trim().slice(0, 160);
    const targetSubcategory = String(subcategory || "").trim().slice(0, 120);
    const targetGarmentType = String(garmentType || "").trim().slice(0, 120);
    const targetLength = String(length || "").trim().slice(0, 80);
    const targetSilhouette = String(silhouette || "").trim().slice(0, 80);
    const targetMaterial = String(material || "").trim().slice(0, 80);
    const targetFit = String(fit || "").trim().slice(0, 80);
    if (!search || !CATEGORY_RULES[category] || ![3, 4].includes(minimumReferenceImages)) throw new Error("服装分类或 SHEIN 搜索词无效");
    const target = exactTypeTarget({ category, subcategory: targetSubcategory, garmentType: targetGarmentType, length: targetLength, silhouette: targetSilhouette, material: targetMaterial, fit: targetFit });
    const searchUrl = `${SHEIN_ORIGIN}/pdsearch/${encodeURIComponent(search)}/`;
    const browser = await load(searchUrl);
    const result = await poll(browser, scanSearchPage, value => value.items.length >= 1);
    let searchItems = result.items.filter(item => isSheinProductUrl(item.url));
    let candidates = prioritizeCandidates(
      searchItems,
      search, category, targetSubcategory, targetGarmentType, targetLength, targetSilhouette, targetMaterial, targetFit,
    );
    const relaxedQuery = relaxedSearchQuery(search);
    if (candidates.length < 12 && relaxedQuery && relaxedQuery !== search.toLowerCase()) {
      const relaxedUrl = `${SHEIN_ORIGIN}/pdsearch/${encodeURIComponent(relaxedQuery)}/`;
      await load(relaxedUrl);
      const relaxedResult = await poll(browser, scanSearchPage, value => value.items.length >= 1);
      const byUrl = new Map(searchItems.map(item => [item.url, item]));
      for (const item of relaxedResult.items) if (isSheinProductUrl(item.url) && !byUrl.has(item.url)) byUrl.set(item.url, item);
      searchItems = [...byUrl.values()];
      candidates = prioritizeCandidates(
        searchItems,
        search, category, targetSubcategory, targetGarmentType, targetLength, targetSilhouette, targetMaterial, targetFit,
      );
    }
    if (!candidates.length) throw new Error(`SHEIN 搜索结果中没有与原产品图同类或相似类型（${target.label || category}）的商品；工作台已排除不同服装大类和明确冲突的版型，请确认分类后重试或手动上传`);
    const matched = [];
    for (const candidate of candidates.slice(0, 30)) {
      try {
        await load(candidate.url);
        const details = await poll(browser, scanProductPage, value => value.images.length >= minimumReferenceImages, 20);
        const verifiedProductText = [candidate.title, ...details.images.map(image => image.alt)].join(" ");
        const verifiedType = similarTypeMatch(verifiedProductText, {
          category,
          subcategory: targetSubcategory,
          garmentType: targetGarmentType,
          length: targetLength,
          silhouette: targetSilhouette,
          material: targetMaterial,
          fit: targetFit,
        });
        if (!verifiedType.matched) continue;
        matched.push({
          productUrl: candidate.url, productTitle: candidate.title,
          salesText: candidate.salesText, observedAt: new Date().toISOString(), gallery: details.images.slice(0, 8),
          categoryMatch: verifiedType.tier,
          matchedTypeLabel: verifiedType.label,
        });
        if (matched.length === 12) break;
      } catch (error) {
        if (/页面验证|验证窗口/.test(error instanceof Error ? error.message : "")) throw error;
      }
    }
    if (matched.length < 3) throw new Error(`没有找到三组都包含至少${minimumReferenceImages === 4 ? "四" : "三"}张可检查主图的同类或相似类型商品（${target.label || category}）；已排除不同服装大类和明确冲突的版型，请确认分类后重试或手动上传`);
    return { searchUrl, query: search, observedAt: new Date().toISOString(), candidates: matched, usedSimilarFallback: matched.some(item => item.categoryMatch === "similar_type") };
  }
  return { find, close: () => { if (window && !window.isDestroyed()) window.destroy(); window = undefined; } };
}

module.exports = { createSheinReferenceFinder, rankCandidate, prioritizeCandidates, soldCount, isSheinProductUrl, categoryCompatible, subcategoryMatch, exactTypeMatch, exactTypeTarget, similarTypeMatch, relaxedSearchQuery };
