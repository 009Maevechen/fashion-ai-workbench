import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const home = readFileSync(
  new URL("../src/app/workbench/page.tsx", import.meta.url),
  "utf8",
);
const projectList = readFileSync(
  new URL("../src/components/ProjectList.tsx", import.meta.url),
  "utf8",
);
const projectHeader = readFileSync(
  new URL("../src/components/workbench/ProjectHeader.tsx", import.meta.url),
  "utf8",
);
const recolorPanel = readFileSync(
  new URL("../src/components/workbench/RecolorPanel.tsx", import.meta.url),
  "utf8",
);
const referenceColorSampler = readFileSync(
  new URL(
    "../src/components/workbench/ReferenceColorSampler.tsx",
    import.meta.url,
  ),
  "utf8",
);
const tryonPanel = readFileSync(
  new URL("../src/components/workbench/TryonPanel.tsx", import.meta.url),
  "utf8",
);
const posePanel = readFileSync(
  new URL("../src/components/workbench/PosePanel.tsx", import.meta.url),
  "utf8",
);
const finalPanel = readFileSync(
  new URL("../src/components/workbench/FinalPanel.tsx", import.meta.url),
  "utf8",
);
const imagePreviewDialog = readFileSync(
  new URL("../src/components/workbench/ImagePreviewDialog.tsx", import.meta.url),
  "utf8",
);
const globalStyles = readFileSync(
  new URL("../src/app/globals.css", import.meta.url),
  "utf8",
);
const workflowStyles = readFileSync(
  new URL("../src/app/workflow.css", import.meta.url),
  "utf8",
);
const appChrome = readFileSync(
  new URL("../src/components/AppChrome.tsx", import.meta.url),
  "utf8",
);
const electronMain = readFileSync(
  new URL("../electron/main.cjs", import.meta.url),
  "utf8",
);
const rootPage = readFileSync(
  new URL("../src/app/page.tsx", import.meta.url),
  "utf8",
);
const portfolioHeader = readFileSync(
  new URL("../src/components/portfolio/SiteHeader.tsx", import.meta.url),
  "utf8",
);

test("工作台根入口与作品集导航分离", () => {
  assert.match(rootPage, /redirect\("\/workbench"\)/);
  assert.doesNotMatch(appChrome, /href="\/portfolio"/);
  assert.match(portfolioHeader, /href="\/portfolio"/);
  assert.doesNotMatch(portfolioHeader, /href="\/workbench"/);
});

test("工作台首页和项目页使用明确的信息层级", () => {
  assert.match(home, /workbench-home/);
  assert.match(home, /workbench-stats/);
  assert.match(projectList, /project-create-action/);
  assert.match(projectList, /project-row-actions/);
  assert.match(projectHeader, /section-kicker/);
  assert.match(projectHeader, /aria-current=\{number===step\?"step"/);
  assert.match(globalStyles, /工作台视觉层级 v1/);
  assert.match(workflowStyles, /制作流程统一层级/);
});

test("三项生成操作保留在各自流程面板的原位置", () => {
  assert.match(tryonPanel, /<div className="generate-footer">/);
  assert.match(posePanel, /<div className="generate-footer">/);
  assert.match(recolorPanel, /<div className="recolor-batch-bar">/);
  for (const panel of [tryonPanel, posePanel, recolorPanel]) {
    assert.doesNotMatch(panel, /PrimaryActionBar/);
  }
});

test("各制作流程的历史图片可完整预览并保留返回制作过程入口", () => {
  for (const panel of [tryonPanel, posePanel, recolorPanel]) {
    assert.match(panel, /compact:\s*true/);
    assert.match(panel, /完整查看/);
    assert.match(panel, /actionLabel:/);
  }
  assert.match(imagePreviewDialog, /history-image-dialog/);
  assert.match(imagePreviewDialog, /dialog-primary-action/);
  assert.match(workflowStyles, /\.image-dialog\.history-image-dialog/);
  assert.match(workflowStyles, /\.dialog-primary-action/);
});

test("颜色调整浮层支持拖动且保留可恢复入口", () => {
  assert.match(recolorPanel, /onPointerDown=\{startPaletteDrag\}/);
  assert.match(recolorPanel, /onPointerMove=\{movePalette\}/);
  assert.match(recolorPanel, /onPointerUp=\{stopPaletteDrag\}/);
  assert.match(recolorPanel, /拖动此处移动 · 双击居中/);
  assert.match(workflowStyles, /\.recolor-drag-handle/);
  assert.match(
    workflowStyles,
    /\.recolor-control-card\.palette-open::before\s*\{[^}]*pointer-events:\s*none/s,
  );
});

test("复色重试立即进入后台队列并显示生成状态", () => {
  assert.match(recolorPanel, /await enqueue\("\/api\/recolor"/);
  assert.match(recolorPanel, /status:\s*"generating" as const/);
  assert.match(recolorPanel, /只负责把选中姿势快速送入后台队列/);
});

test("复色真实图片未确认时仍提供查看已生成图片入口", () => {
  assert.match(recolorPanel, /查看已生成图片/);
  assert.match(
    recolorPanel,
    /setPreview\(\{ images: activeGeneratedImages, index: 0 \}\)/,
  );
});

test("复色结果卡必须显示逐张重试与确认操作栏", () => {
  assert.match(recolorPanel, /recolor-card-review-bar/);
  assert.match(recolorPanel, /确认此张/);
  assert.match(recolorPanel, /confirmingJobIds/);
  assert.match(recolorPanel, /aria-busy=\{confirming \|\| undefined\}/);
  assert.match(
    recolorPanel,
    /disabled=\{\s*currentConfirmed \|\|\s*confirming \|\|\s*!canManuallyConfirmRecolorJob\(active, job, url\)/,
  );
  assert.match(workflowStyles, /recolor-result-pair>\.recolor-card-review-bar/);
  assert.doesNotMatch(
    workflowStyles,
    /recolor-result-pair>div:first-child\{display:none\}/,
  );
});

test("复色验收支持统一确认当前颜色与所有颜色", () => {
  assert.match(recolorPanel, /统一确认当前颜色/);
  assert.match(recolorPanel, /统一确认所有颜色/);
  assert.match(recolorPanel, /confirmCurrentColor/);
  assert.match(recolorPanel, /confirmAllColors/);
  assert.match(recolorPanel, /confirmableRecolorImagesForColor/);
});

test("锁定颜色时会点名待确认的颜色款", () => {
  assert.match(recolorPanel, /pendingReview\s*\.map\(colorReferenceReviewMessage\)/);
  assert.match(recolorPanel, /待确认：\{colorReferenceReviewMessage\(color\)\}/);
});

test("取色结果可以整体应用到当前色款并进入生成参数", () => {
  assert.match(referenceColorSampler, /立即整体替换当前色款/);
  assert.match(referenceColorSampler, /旧名称、旧色值和旧局部配色均已失效/);
  assert.match(referenceColorSampler, /autoApplyCurrent/);
  assert.match(recolorPanel, /applySampledColorToCurrent/);
  assert.match(recolorPanel, /applyHexToCurrentColor/);
  assert.match(recolorPanel, /userSelectedMainColorPatch/);
  assert.match(recolorPanel, /autoApplyCurrent/);
  assert.match(recolorPanel, /disabled=\{busy \|\| colorsLocked\}/);
});

test("最终画廊优先展示复色页独立上传的原色照片", () => {
  assert.match(finalPanel, /originalColorImages\(p\)/);
  assert.match(finalPanel, /standaloneRecolorPoseImages/);
  assert.match(finalPanel, /独立上传/);
});

test("独立复色项目返回换装步骤时明确恢复并展示已保存图片", () => {
  assert.match(tryonPanel, /standaloneRecolorPoseImages/);
  assert.match(tryonPanel, /confirmedRecolorImages/);
  assert.match(tryonPanel, /图片仍已保存/);
  assert.match(tryonPanel, /查看复色图片/);
  assert.match(tryonPanel, /查看最终结果/);
  assert.match(workflowStyles, /\.retained-workflow-results/);
});

test("换装结果已选中时可发起服务端确认，不被短暂滞后的本地历史列表锁死", () => {
  assert.match(
    tryonPanel,
    /const canAttemptConfirmSelected = Boolean\(selected\)/,
  );
  assert.match(tryonPanel, /disabled=\{!canAttemptConfirmSelected\}/);
  assert.match(
    tryonPanel,
    /点击确认后将根据已保存的任务记录进行最终校验/,
  );
});

test("Windows 桌面安装包启用独立界面适配和系统身份", () => {
  assert.match(appChrome, /getAppInfo/);
  assert.match(appChrome, /desktop-platform-win32/);
  assert.match(globalStyles, /Windows 桌面安装包/);
  assert.match(globalStyles, /Segoe UI Variable/);
  assert.match(globalStyles, /@media \(forced-colors: active\)/);
  assert.match(electronMain, /setAppUserModelId\("com\.cross-border-visual-service-system\.desktop"\)/);
});
