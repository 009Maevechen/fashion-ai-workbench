import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import test from "node:test";

const source=readFileSync(resolve(process.cwd(),"src/components/workbench/ConsistencyCheck.tsx"),"utf8");

test("AI 一致性检测说明默认折叠并使用展开控件",()=>{
  assert.match(source,/<details className="consistency-check-disclosure">/);
  assert.match(source,/<span className="collapsed">展开<\/span>/);
  assert.doesNotMatch(source,/<details open/);
});
