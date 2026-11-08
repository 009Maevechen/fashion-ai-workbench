import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import test from "node:test";

const source=readFileSync(resolve(process.cwd(),"src/components/HistoryTaskTable.tsx"),"utf8");

test("历史项目入口使用统一的继续制作路由并保持预加载",()=>{
  assert.match(source,/import \{projectResumeHref\} from "@\/lib\/project-navigation"/);
  assert.match(source,/href=\{projectResumeHref\(project\)\}/);
  assert.doesNotMatch(source,/prefetch=\{false\}/);
});
