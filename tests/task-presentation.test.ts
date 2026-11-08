import assert from "node:assert/strict";
import test from "node:test";
import {hasActiveProjectGeneration,isActiveJob,taskSubjectLabel} from "../src/lib/task-presentation";
import type {Project} from "../src/lib/db";

const project=(patch:Partial<Project>={}):Project=>({
  id:"project",
  sku:"SKU",
  productName:"上衣",
  productType:"上衣",
  currentStep:4,
  status:"未开始",
  createdAt:"2026-01-01",
  updatedAt:"2026-01-01",
  assets:{},
  settings:{},
  ...patch,
});

test("项目已进入生成中时，即使单张任务尚未创建也继续轮询",()=>{
  assert.equal(hasActiveProjectGeneration(project({status:"生成中"})),true);
  assert.equal(hasActiveProjectGeneration(project({stepStatuses:{"4":"generating"}})),true);
  assert.equal(hasActiveProjectGeneration(project({targetColors:[{id:"gray",name:"浅灰色",status:"generating"}]})),true);
});

test("项目和任务都结束后停止轮询",()=>{
  assert.equal(hasActiveProjectGeneration(project({status:"等待最终确认",stepStatuses:{"4":"partial_success"},targetColors:[{id:"gray",name:"浅灰色",status:"partial_success"}]})),false);
  assert.equal(isActiveJob({status:"needs_redo"}),false);
});

test("任务中心写明复色的颜色、第几张和对应姿势",()=>{
  assert.equal(taskSubjectLabel({workflow:"recolor",slot:2,colorName:"冷白色",inputImages:["/api/files/JL34215/pose/JL34215_original_pose02.jpg"]}),"冷白色 · 第2张 · 姿势2");
  assert.equal(taskSubjectLabel({workflow:"recolor",slot:4,colorName:"藕粉色",inputImages:["/api/files/JL34215/tryon/JL34215_tryon_01.png"]}),"藕粉色 · 第4张 · 商品模特图");
  assert.equal(taskSubjectLabel({workflow:"recolor",slot:4,colorName:"砖红色",inputImages:["/api/files/JL34215/source/recolor-pose-4-abc.jpg"]}),"砖红色 · 第4张 · 姿势4");
  assert.equal(taskSubjectLabel({workflow:"recolor",slot:1,colorName:"",inputImages:[]}),"未命名颜色 · 第1张 · 姿势1");
  assert.equal(taskSubjectLabel({workflow:"pose",slot:3,inputImages:[]}),"姿势3");
  assert.equal(taskSubjectLabel({workflow:"tryon",slot:1,inputImages:[]}),"候选01");
});
