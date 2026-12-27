import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import Module from "node:module";
import JSZip from "jszip";
import sharp from "sharp";

// 绕过 Next.js 的虚拟模块 server-only（tsx 单测环境）
const origLoad = (Module as unknown as { _load: (id: string, parent: unknown, isMain: boolean) => unknown })._load;
(Module as unknown as { _load: (id: string, parent: unknown, isMain: boolean) => unknown })._load = function (
  id: string,
  parent: unknown,
  isMain: boolean,
) {
  if (id === "server-only") return {};
  return origLoad.call(this, id, parent, isMain);
};

async function makePng(width: number, height: number, color: { r: number; g: number; b: number }): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: color },
  })
    .png()
    .toBuffer();
}

/**
 * 构造包含空行、WPS DISPIMG、Excel 浮动图、跨行浮动图、6 张参考图、重复款号多色 SKU 的真实 .xlsx 文件
 */
async function buildTestWorkbook(validHttpUrl: string, brokenHttpUrl: string): Promise<Buffer> {
  const zip = new JSZip();

  // 生成不同颜色/分辨率的真实测试图
  const tsProdImg = await makePng(900, 1200, { r: 190, g: 40, b: 60 }); // TS17019 商品图（高清）
  const tsRef1 = await makePng(800, 1100, { r: 40, g: 120, b: 190 });
  const tsRef2 = await makePng(800, 1100, { r: 50, g: 160, b: 120 });
  const tsRef3 = await makePng(320, 420, { r: 210, g: 160, b: 40 }); // 故意低清 (<600px)

  const gyfProd = await makePng(1000, 1300, { r: 30, g: 45, b: 95 }); // GYF24181 商品图（WPS DISPIMG）
  const gyfRefs = await Promise.all([
    makePng(900, 1200, { r: 100, g: 100, b: 200 }),
    makePng(900, 1200, { r: 120, g: 90, b: 180 }),
    makePng(900, 1200, { r: 140, g: 80, b: 160 }),
    makePng(900, 1200, { r: 160, g: 70, b: 140 }),
    makePng(900, 1200, { r: 180, g: 60, b: 120 }),
    makePng(900, 1200, { r: 200, g: 50, b: 100 }),
  ]);

  const crossRowImg = await makePng(800, 1000, { r: 90, g: 190, b: 90 });

  zip.file("xl/media/ts_prod.png", tsProdImg);
  zip.file("xl/media/ts_ref1.png", tsRef1);
  zip.file("xl/media/ts_ref2.png", tsRef2);
  zip.file("xl/media/ts_ref3_low.png", tsRef3);
  zip.file("xl/media/gyf_prod.png", gyfProd);
  gyfRefs.forEach((buf, idx) => zip.file(`xl/media/gyf_ref${idx + 1}.png`, buf));
  zip.file("xl/media/cross_row.png", crossRowImg);

  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>
</Types>`,
  );

  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
  );

  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="主表" sheetId="1" r:id="rId1"/>
    <sheet name="圣诞节" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`,
  );

  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
</Relationships>`,
  );

  zip.file(
    "xl/worksheets/sheet2.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>图片</t></is></c>
      <c r="B1" s="1"/>
      <c r="C1" t="inlineStr"><is><t>SKU</t></is></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>主图</t></is></c>
      <c r="B2" t="inlineStr"><is><t>ZM11832</t></is></c>
      <c r="C2" t="inlineStr"><is><t>ZM11832-Red-M</t></is></c>
      <c r="D2"><f>_xlfn.DISPIMG(&quot;ID_GYF_PROD&quot;,1)</f></c>
    </row>
  </sheetData>
</worksheet>`,
  );

  // WPS DISPIMG 映射（gyf_prod + gyf_ref1..3 使用 DISPIMG，gyf_ref4..6 使用 Excel 浮动图）
  zip.file(
    "xl/cellimages.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<etc:cellImages xmlns:etc="http://www.wps.cn/officeDocument/2017/etCustomData" xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="ID_GYF_PROD"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill></xdr:pic></etc:cellImage>
  <etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="2" name="ID_GYF_R1"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId2"/></xdr:blipFill></xdr:pic></etc:cellImage>
  <etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="3" name="ID_GYF_R2"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId3"/></xdr:blipFill></xdr:pic></etc:cellImage>
  <etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="4" name="ID_GYF_R3"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId4"/></xdr:blipFill></xdr:pic></etc:cellImage>
</etc:cellImages>`,
  );

  zip.file(
    "xl/_rels/cellimages.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/gyf_prod.png"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/gyf_ref1.png"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/gyf_ref2.png"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/gyf_ref3.png"/>
</Relationships>`,
  );

  // 注意：第 2 行和第 3 行故意留空，TS17019 在实际第 4 行！
  // GYF24181 在第 6 行（右侧有 6 张参考图：3 张 WPS DISPIMG + 3 张 Excel 浮动图）
  // 第 8、9 行是同款号 MULTI99 的两个颜色变体（MULTI99-BLK / MULTI99-WHT）
  // 第 11 行有一张跨行浮动图（从第 11 行跨到第 12 行）
  const escapeXml = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  zip.file(
    "xl/worksheets/sheet1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t>款号</t></is></c>
      <c r="B1" t="inlineStr"><is><t>完整SKU</t></is></c>
      <c r="C1" t="inlineStr"><is><t>颜色</t></is></c>
      <c r="D1" t="inlineStr"><is><t>商品名称</t></is></c>
      <c r="E1" t="inlineStr"><is><t>商品图</t></is></c>
      <c r="F1" t="inlineStr"><is><t>参考图1</t></is></c>
      <c r="G1" t="inlineStr"><is><t>参考图2</t></is></c>
      <c r="H1" t="inlineStr"><is><t>参考图3</t></is></c>
      <c r="I1" t="inlineStr"><is><t>参考图4</t></is></c>
      <c r="J1" t="inlineStr"><is><t>参考图5</t></is></c>
      <c r="K1" t="inlineStr"><is><t>参考图6</t></is></c>
    </row>
    <row r="4">
      <c r="A4" t="inlineStr"><is><t>TS17019</t></is></c>
      <c r="B4" t="inlineStr"><is><t>TS17019</t></is></c>
      <c r="C4" t="inlineStr"><is><t>酒红色</t></is></c>
      <c r="D4" t="inlineStr"><is><t>条纹针织套装</t></is></c>
      <c r="I4" t="inlineStr"><is><t>${escapeXml(validHttpUrl)}</t></is></c>
      <c r="J4" t="inlineStr"><is><t>${escapeXml(brokenHttpUrl)}</t></is></c>
    </row>
    <row r="6">
      <c r="A6" t="inlineStr"><is><t>GYF24181</t></is></c>
      <c r="B6" t="inlineStr"><is><t>GYF24181</t></is></c>
      <c r="C6" t="inlineStr"><is><t>藏蓝色</t></is></c>
      <c r="D6" t="inlineStr"><is><t>六图多姿势套装</t></is></c>
      <c r="E6"><f>_xlfn.DISPIMG("ID_GYF_PROD",1)</f></c>
      <c r="F6"><f>_xlfn.DISPIMG("ID_GYF_R1",1)</f></c>
      <c r="G6"><f>_xlfn.DISPIMG(&quot;ID_GYF_R2&quot;,1)</f><v>=DISPIMG(&quot;ID_GYF_R2&quot;,1)</v></c>
      <c r="H6"><f>_xlfn.DISPIMG("ID_GYF_R3",1)</f></c>
    </row>
    <row r="8">
      <c r="A8" t="inlineStr"><is><t>MULTI99</t></is></c>
      <c r="B8" t="inlineStr"><is><t>MULTI99-BLK</t></is></c>
      <c r="C8" t="inlineStr"><is><t>黑色</t></is></c>
      <c r="D8" t="inlineStr"><is><t>多色款-黑</t></is></c>
    </row>
    <row r="9">
      <c r="A9" t="inlineStr"><is><t>MULTI99</t></is></c>
      <c r="B9" t="inlineStr"><is><t>MULTI99-WHT</t></is></c>
      <c r="C9" t="inlineStr"><is><t>米白</t></is></c>
      <c r="D9" t="inlineStr"><is><t>多色款-白</t></is></c>
    </row>
    <row r="11">
      <c r="A11" t="inlineStr"><is><t>CROSS01</t></is></c>
      <c r="B11" t="inlineStr"><is><t>CROSS01</t></is></c>
      <c r="C11" t="inlineStr"><is><t>杏色</t></is></c>
      <c r="D11" t="inlineStr"><is><t>跨行浮动图测试</t></is></c>
    </row>
    <row r="12">
      <c r="A12" t="inlineStr"><is><t>NEXT12</t></is></c>
      <c r="B12" t="inlineStr"><is><t>NEXT12</t></is></c>
      <c r="C12" t="inlineStr"><is><t>白色</t></is></c>
      <c r="D12" t="inlineStr"><is><t>相邻下一行隔离测试</t></is></c>
    </row>
  </sheetData>
  <drawing r:id="rId1"/>
</worksheet>`,
  );

  zip.file(
    "xl/worksheets/_rels/sheet1.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>`,
  );

  // Drawing anchors (0-based row/col: row 3 => Excel 第 4 行 TS17019; row 5 => 第 6 行 GYF24181; row 10 => 第 11 行 CROSS01)
  const anchor = (fromRow: number, fromCol: number, toRow: number, toCol: number, toRowOff: number, rId: string) => `
  <xdr:twoCellAnchor>
    <xdr:from><xdr:col>${fromCol}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${fromRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>${toCol}</xdr:col><xdr:colOff>100000</xdr:colOff><xdr:row>${toRow}</xdr:row><xdr:rowOff>${toRowOff}</xdr:rowOff></xdr:to>
    <xdr:pic><xdr:blipFill><a:blip r:embed="${rId}"/></xdr:blipFill></xdr:pic>
  </xdr:twoCellAnchor>`;

  zip.file(
    "xl/drawings/drawing1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  ${anchor(1, 0, 1, 0, 100000, "rId1")}
  ${anchor(3, 4, 4, 4, -38100, "rId1")}
  ${anchor(3, 5, 3, 5, 100000, "rId2")}
  ${anchor(3, 6, 3, 6, 100000, "rId3")}
  ${anchor(3, 7, 3, 7, 100000, "rId4")}
  ${anchor(5, 8, 5, 8, 100000, "rId5")}
  ${anchor(5, 9, 5, 9, 100000, "rId6")}
  ${anchor(5, 10, 5, 10, 100000, "rId7")}
  ${anchor(10, 4, 11, 4, 300000, "rId8")}
</xdr:wsDr>`,
  );

  zip.file(
    "xl/drawings/_rels/drawing1.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/ts_prod.png"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/ts_ref1.png"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/ts_ref2.png"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/ts_ref3_low.png"/>
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/gyf_ref4.png"/>
  <Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/gyf_ref5.png"/>
  <Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/gyf_ref6.png"/>
  <Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/cross_row.png"/>
</Relationships>`,
  );

  return zip.generateAsync({ type: "nodebuffer" });
}

test("从表格取图做图：空行精准绑定(TS17019)、多图挑选(GYF24181)、多色SKU消歧、跨行警告、低清与失效链接隔离、正式素材落盘与保护", async () => {
  // 隔离测试数据目录，绝不污染真实工作台数据库与项目素材
  const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), "table-sku-lookup-test-"));
  process.env.AI_STUDIO_DATA_DIR = tmpDataDir;
  process.env.AI_STUDIO_OUTPUTS_DIR = path.join(tmpDataDir, "outputs");

  const {
    saveUploadedTableSession,
    lookupSkuInTable,
    fetchReferenceLinksForWorkbench,
    applyTableAssetsToProject,
  } = await import("../src/lib/table-sku-lookup");
  const { updateProject } = await import("../src/lib/db");

  // 启动本地测试 HTTP 服务器模拟有效原图链接与失效链接
  const remotePng = await makePng(880, 1120, { r: 70, g: 130, b: 220 });
  const server = http.createServer((req, res) => {
    if (req.url === "/valid.png") {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(remotePng);
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not Found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const validUrl = `${baseUrl}/valid.png`;
  const brokenUrl = `${baseUrl}/broken-404.jpg`;

  try {
    const workbookBuf = await buildTestWorkbook(validUrl, brokenUrl);
    const saved = await saveUploadedTableSession(workbookBuf, "acceptance-test.xlsx");
    assert.equal(saved.session.activeSheet, "主表");
    assert.equal(saved.session.headerRow, 1);

    // 1. TS17019：前面有第 2、3 空行，必须精准绑定到第 4 行，不发生错行
    const tsResult = await lookupSkuInTable(saved.session.id, "TS17019");
    assert.equal(tsResult.exactMatch, true);
    assert.equal(tsResult.matchedRow?.rowNumber, 4);
    assert.equal(tsResult.matchedRow?.sku, "TS17019");
    // 商品图 + 3 张浮动参考图 + 1 张有效远程链接 = 5 张；1 张失效链接单独进 failedItems
    assert.equal(tsResult.images.length, 5);
    assert.equal(tsResult.failedItems.length, 1);
    assert.match(tsResult.failedItems[0].error, /404/);
    const tsProduct = tsResult.images.find((i) => i.suggestedRole === "product");
    assert(tsProduct, "TS17019 应识别出商品图");
    assert.equal(tsProduct.width, 900);
    assert.equal(tsProduct.lowResolution, false);
    assert.equal(tsProduct.crossesRows, false, "负 rowOff(-38100) 不得误判为跨行");
    const tsLowRes = tsResult.images.find((i) => i.lowResolution);
    assert(tsLowRes, "应识别出低清图并标记 lowResolution");
    assert.match(tsLowRes.clarityNote, /原始素材分辨率不足/);

    // 2. GYF24181：WPS DISPIMG + Excel 浮动图共 7 张（1 商品图 + 1 换装模特图 + 3 姿势 + 2 候选图）
    const gyfResult = await lookupSkuInTable(saved.session.id, "GYF24181");
    assert.equal(gyfResult.exactMatch, true);
    assert.equal(gyfResult.matchedRow?.rowNumber, 6);
    assert.equal(gyfResult.images.length, 7);
    assert.equal(gyfResult.images.filter((i) => i.sourceType === "dispimg").length, 4);
    assert.equal(gyfResult.images.filter((i) => i.sourceType === "embedded").length, 3);
    assert.equal(gyfResult.images.filter((i) => i.suggestedRole === "model").length, 1);
    assert.equal(gyfResult.images.filter((i) => i.suggestedRole === "candidate").length, 2);

    // 3. 多颜色 SKU：搜款号 MULTI99 返回 2 条候选行让用户选；搜完整 SKU MULTI99-WHT 精准命中第 9 行
    const multiAmbiguous = await lookupSkuInTable(saved.session.id, "MULTI99");
    assert.equal(multiAmbiguous.exactMatch, false);
    assert.equal(multiAmbiguous.ambiguousMatches.length, 2);
    const multiExact = await lookupSkuInTable(saved.session.id, "MULTI99-WHT");
    assert.equal(multiExact.exactMatch, true);
    assert.equal(multiExact.matchedRow?.rowNumber, 9);

    // 4. 跨行浮动图：CROSS01 第 11 行应标记 crossesRows=true 并发出警告；且下一行 NEXT12 绝不混入第 11 行的图片
    const crossResult = await lookupSkuInTable(saved.session.id, "CROSS01");
    assert.equal(crossResult.exactMatch, true);
    assert.equal(crossResult.images.length, 1);
    assert.equal(crossResult.images[0].crossesRows, true);
    assert(crossResult.warnings.some((w) => w.includes("跨行")));
    const nextRowResult = await lookupSkuInTable(saved.session.id, "NEXT12");
    assert.equal(nextRowResult.exactMatch, true);
    assert.equal(nextRowResult.matchedRow?.rowNumber, 12);
    assert.equal(nextRowResult.images.length, 0, "一行一货号：下一行绝不能带入上一行的图片");

    // 4b. 跨工作表 + 含自闭合空单元格后另一列 SKU 匹配（圣诞节表 B1 留空、C1=SKU，且不混入 sheet1 第 2 行的浮动图）
    const sheet2Result = await lookupSkuInTable(saved.session.id, "ZM11832");
    assert.equal(sheet2Result.exactMatch, true);
    assert.equal(sheet2Result.sheetName, "圣诞节");
    assert.equal(sheet2Result.matchedRow?.rowNumber, 2);
    assert.equal(sheet2Result.images.length, 1, "圣诞节工作表不得混入其他工作表的浮动图");
    assert.equal(sheet2Result.images[0].sourceType, "dispimg");
    const sheet2AltCol = await lookupSkuInTable(saved.session.id, "ZM11832-Red-M");
    assert.equal(sheet2AltCol.exactMatch, true);
    assert.equal(sheet2AltCol.sheetName, "圣诞节");
    assert.equal(sheet2AltCol.matchedRow?.rowNumber, 2);

    // 5. 粘贴参考链接：1 条有效 + 1 条失效，不能因失效链接丢掉有效图片
    const linkRes = await fetchReferenceLinksForWorkbench([validUrl, brokenUrl], "TS17019");
    assert.equal(linkRes.images.length, 1);
    assert.equal(linkRes.failedItems.length, 1);

    // 6. 保存正式素材（/api/image-index/... → /api/files/...）+ 重新导入保护已确认素材
    const poses = gyfResult.images.filter((i) => i.suggestedRole.startsWith("pose_")).map((i) => i.url);
    const prod = gyfResult.images.find((i) => i.suggestedRole === "product")!;
    const applied1 = await applyTableAssetsToProject({
      sku: "GYF24181",
      productName: "六图多姿势套装",
      productImage: prod.url,
      poseImages: poses,
      tableSource: {
        tableId: saved.session.id,
        fileName: saved.session.fileName,
        sheetName: "主表",
        rowNumber: 6,
      },
    });
    assert(applied1.applied.garmentImage?.startsWith("/api/files/GYF24181/source/"));
    assert.equal(applied1.applied.poseReferenceImages.length, 3);
    for (const p of applied1.applied.poseReferenceImages) {
      assert(p.startsWith("/api/files/GYF24181/source/"), `姿势槽必须为正式素材路径，实际为 ${p}`);
    }

    // 模拟人工确认商品资料与姿势 1，重新导入不同图片但不勾选 replaceSlots，确认不会被覆盖
    await updateProject(applied1.project.id, {
      confirmedGarmentSpec: {
        summary: "已人工确认",
        confirmedAt: new Date().toISOString(),
      } as never,
      confirmedPoseImages: [applied1.applied.poseReferenceImages[0], "", ""],
    });

    const applied2 = await applyTableAssetsToProject({
      sku: "GYF24181",
      projectId: applied1.project.id,
      productImage: tsProduct.url,
      poseImages: [tsResult.images[1].url, poses[1], poses[2]],
      replaceSlots: [],
    });
    assert.equal(applied2.applied.garmentImage, applied1.applied.garmentImage, "已确认商品图不得被重新导入覆盖");
    assert.equal(applied2.applied.poseReferenceImages[0], applied1.applied.poseReferenceImages[0], "已确认姿势 1 不得被覆盖");
    assert(applied2.skippedConfirmedSlots.length >= 2);
  } finally {
    server.close();
    await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
  }
});
