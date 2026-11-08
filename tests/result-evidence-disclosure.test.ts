import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import test from "node:test";

const source=readFileSync(resolve(process.cwd(),"src/components/workbench/ResultCard.tsx"),"utf8");

test("质检长说明默认收进可展开的信息框",()=>{
  assert.match(source,/<details className="quality-issues result-evidence">/);
  assert.match(source,/<details className=\{`subject-fidelity result-evidence \$\{job\.consistencyCheck\.status\}`\}>/);
  assert.match(source,/<details className=\{`subject-fidelity result-evidence \$\{job\.subjectFidelity\.status\}`\}>/);
  assert.doesNotMatch(source,/<details open>/);
});
