import test from "node:test";
import assert from "node:assert/strict";
import {projectModuleHref,projectResumeHref,projectStepFromPath,projectStepHref,workbenchSkuHref} from "../src/lib/project-navigation";

test("项目列表尚未加载时仍可打开制作流程总览",()=>{
  assert.equal(projectModuleHref("tryon",""),"/workbench/tryon");
  assert.equal(projectModuleHref("tryon","current"),"/projects/current/tryon");
});

test("制作流程只使用当前 SKU，不暗中跳到别的项目",()=>{
  assert.equal(projectModuleHref("pose","current"),"/projects/current/pose");
  assert.equal(projectModuleHref("recolor",""),"/workbench/recolor");
  assert.equal(projectModuleHref("final",""),"/workbench/final");
});

test("恢复实际待处理步骤并保留返回表格的 SKU",()=>{
  assert.equal(projectStepHref("p1",3),"/projects/p1/pose");
  assert.equal(projectStepFromPath("/projects/p1/recolor",1),4);
  assert.equal(projectStepFromPath("/projects/p1/pose",5),3);
  assert.equal(projectStepFromPath("/projects/p1",2),2);
  assert.equal(projectResumeHref({id:"p1",currentStep:4,stepStatuses:{"2":"needs_redo"}}),"/projects/p1/tryon");
  assert.equal(projectResumeHref({id:"p1",currentStep:3,stepStatuses:{}}),"/projects/p1/pose");
  assert.equal(workbenchSkuHref("JR 00507"),"/workbench?sku=JR%2000507#sku-project-list");
});

test("五个制作流程均有独立入口，并拒绝无效模块",()=>{
  for(const segment of ["details","tryon","pose","recolor","final"]){
    assert.equal(projectModuleHref(segment,""),`/workbench/${segment}`);
    assert.equal(projectModuleHref(segment,"p1"),`/projects/p1/${segment}`);
  }
  assert.equal(projectModuleHref("unknown","p1"),null);
  assert.equal(projectModuleHref("../settings",""),null);
});
