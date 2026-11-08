import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (file: string) => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("已选择的结果再点一次可以取消：单选按钮用点击触发，而不是只在变化时触发", () => {
  const card = read("src/components/workbench/ResultCard.tsx");
  assert.match(card, /type="radio" checked=\{Boolean\(selected\)\} onChange=\{\(\) => \{\}\} onClick=\{onSelect\}/);
  assert.doesNotMatch(card, /onChange=\{onSelect\}/);
});

test("换装候选和三姿势都是切换式选择", () => {
  const tryon = read("src/components/workbench/TryonPanel.tsx");
  assert.match(tryon, /setSelected\(\(value\) => \(value === visibleUrl \? "" : visibleUrl\)\)/);
  const pose = read("src/components/workbench/PosePanel.tsx");
  assert.match(pose, /value\.includes\(url\)\s*\?\s*value\.filter\(\(item\) => item !== url\)/);
});
