import test from "node:test";
import assert from "node:assert/strict";
import {canManuallyConfirmRecolorJob,confirmableRecolorImagesForColor,confirmedColorResults,confirmedRecolorImagesFor,displayRecolorResultForSlot,mergeConfirmedColorResults,mergeRecolorPoseResults,recolorColorsWithSavedJobs,removeRecolorCollectionImage} from "../src/lib/recolor-collection";
import type {Job,Project} from "../src/lib/db";

const project:Project={id:"p",sku:"SKU",productName:"上衣",productType:"上衣",currentStep:5,status:"等待最终确认",createdAt:"2026-01-01",updatedAt:"2026-01-01",assets:{},settings:{},targetColors:[{id:"black",name:"黑色",hex:"#000000",status:"success",poseResults:["/api/files/SKU/recolor/black/01.jpg","/api/files/SKU/recolor/black/02.jpg"]}]};

test("复色集合可以只删除用户选中的单张图片",()=>{
  const patch=removeRecolorCollectionImage(project,"black","/api/files/SKU/recolor/black/01.jpg");
  assert.deepEqual(patch.targetColors[0].poseResults,["/api/files/SKU/recolor/black/02.jpg"]);
  assert.equal(patch.targetColors[0].status,"success");
  assert.equal(patch.stepStatuses["4"],"completed");
});

test("不允许通过集合删除接口删除其他图片",()=>{
  assert.throws(()=>removeRecolorCollectionImage(project,"black","/api/files/other.jpg"),/不属于/);
});

test("无需确认颜色，成功任务会自动进入对应最终结果集合",()=>{
  const pending:Project={...project,targetColors:[{id:"white",name:"冷白色",hex:"#FCFCFD",status:"ready",sourceCount:2}]};
  const base={projectId:"p",sku:"SKU",workflow:"recolor",provider:"test",model:"image",mode:"standard",inputImages:[],promptVersion:"v1",startedAt:"2026-01-01",outputImages:[],status:"success"} satisfies Omit<Job,"id"|"slot"|"targetColorId"|"colorName">;
  const jobs:Job[]=[
    {...base,id:"one",slot:1,targetColorId:"white",colorName:"冷白色",outputImages:["/api/files/SKU/recolor/冷白色/01.jpg"]},
    {...base,id:"two",slot:2,targetColorId:"white",colorName:"冷白色",outputImages:["/api/files/SKU/recolor/冷白色/02.jpg"]},
  ];
  const [white]=recolorColorsWithSavedJobs(pending,jobs);
  assert.deepEqual(white.poseResults,jobs.map(job=>job.outputImages[0]));
  assert.equal(white.status,"success");
});

test("复色 AI 质检失败仍进入人工结果集合，过期结果不替换当前结果",()=>{
  const base={id:"qc",projectId:"p",sku:"SKU",workflow:"recolor",provider:"test",model:"image",mode:"standard",inputImages:[],promptVersion:"v1",startedAt:"2026-01-01",outputImages:["/api/files/review.png"],status:"needs_redo",slot:1,targetColorId:"black"} satisfies Job;
  const stale:Job={...base,id:"stale",startedAt:"2026-01-02",dependencyStatus:"stale",outputImages:["/api/files/stale.png"]};
  assert.equal(recolorColorsWithSavedJobs(project,[base,stale])[0].poseResults?.[0],"/api/files/review.png");
});

test("已保存的失败质检图片按原姿势槽位恢复且不压缩空位",()=>{
  const pending:Project={...project,targetColors:[{id:"brown",name:"深棕色",status:"failed",sourceCount:4,poseResults:[]}]};
  const base={projectId:"p",sku:"SKU",workflow:"recolor",provider:"test",model:"image",mode:"standard",inputImages:[],promptVersion:"v1",startedAt:"2026-01-01",outputImages:[],status:"needs_redo",targetColorId:"brown"} satisfies Omit<Job,"id"|"slot">;
  const recovered=recolorColorsWithSavedJobs(pending,[
    {...base,id:"one",slot:1,outputImages:["/api/files/one.jpg"]},
    {...base,id:"three",slot:3,outputImages:["/api/files/three.jpg"]},
  ])[0];
  assert.deepEqual(recovered.poseResults,["/api/files/one.jpg","","/api/files/three.jpg",""]);
  assert.equal(recovered.status,"partial_success");
});

test("恢复已保存图片不会撤销颜色套装的人工确认状态",()=>{
  const confirmed:Project={...project,targetColors:[{...project.targetColors![0],status:"confirmed",sourceCount:2}]};
  const job={id:"latest",projectId:"p",sku:"SKU",workflow:"recolor",provider:"test",model:"image",mode:"standard",inputImages:[],promptVersion:"v1",startedAt:"2026-01-02",outputImages:["/api/files/latest.jpg"],status:"needs_redo",slot:1,targetColorId:"black"} satisfies Job;
  assert.equal(recolorColorsWithSavedJobs(confirmed,[job])[0].status,"confirmed");
});

test("单张重新确认只替换对应姿势并保留同色其他人工确认图",()=>{
  const color={...project.targetColors![0],sourceCount:3,confirmedPoseResults:["/confirmed/one.jpg","/confirmed/two.jpg","/confirmed/three.jpg"]};
  const confirmed=mergeConfirmedColorResults(color,[{slot:2,url:"/confirmed/two-retry.jpg"}]);
  assert.deepEqual(confirmed,["/confirmed/one.jpg","/confirmed/two-retry.jpg","/confirmed/three.jpg"]);
});

test("最终复色清单只收录人工确认结果并兼容旧版整套确认",()=>{
  const colors=[
    {...project.targetColors![0],status:"confirmed" as const},
    {id:"white",name:"白色",status:"partial_success" as const,confirmedPoseResults:["","/confirmed/white-two.jpg",""]},
    {id:"red",name:"红色",status:"success" as const,poseResults:["/generated/red-one.jpg"]},
  ];
  assert.deepEqual(confirmedColorResults(colors[0]),project.targetColors![0].poseResults);
  assert.deepEqual(confirmedColorResults(colors[2]),[]);
  assert.deepEqual(confirmedRecolorImagesFor(colors),[
    "/api/files/SKU/recolor/black/01.jpg",
    "/api/files/SKU/recolor/black/02.jpg",
    "/confirmed/white-two.jpg",
  ]);
});

test("统一确认颜色只提交当前生成批次中尚未确认的真实图片",()=>{
  const color={
    id:"pink",
    name:"藕粉色",
    status:"partial_success" as const,
    sourceCount:3,
    generationStartedAt:"2026-01-02",
    poseResults:["/api/files/pink-one.jpg","/api/files/pink-two.jpg","/api/files/pink-three.jpg"],
    confirmedPoseResults:["/api/files/pink-one.jpg","",""]
  };
  const base={projectId:"p",sku:"SKU",workflow:"recolor",provider:"test",model:"image",mode:"standard",inputImages:[],promptVersion:"v1",startedAt:"2026-01-03",status:"needs_redo",targetColorId:"pink"} satisfies Omit<Job,"id"|"slot"|"outputImages">;
  const jobs:Job[]=[
    {...base,id:"one",slot:1,outputImages:["/api/files/pink-one.jpg"]},
    {...base,id:"two",slot:2,outputImages:["/api/files/pink-two.jpg"]},
    {...base,id:"three",slot:3,dependencyStatus:"stale",outputImages:["/api/files/pink-three.jpg"]},
    {...base,id:"old",slot:3,startedAt:"2026-01-01",outputImages:["/api/files/old-three.jpg"]},
  ];
  assert.deepEqual(confirmableRecolorImagesForColor(color,jobs),[
    "/api/files/pink-two.jpg",
  ]);
});

test("当前颜色集合明确保留的过期图片可人工确认，其他过期历史图仍禁止",()=>{
  const kept="/api/files/gray-pose01.jpg",old="/api/files/gray-old.jpg";
  const color={id:"gray",name:"浅灰色",status:"success" as const,sourceCount:3,poseResults:[kept,"",""]};
  const base={projectId:"p",sku:"SKU",workflow:"recolor",provider:"test",model:"image",mode:"standard",inputImages:[],promptVersion:"v1",startedAt:"2026-01-01",status:"stale" as const,dependencyStatus:"stale" as const,targetColorId:"gray",slot:1} satisfies Omit<Job,"id"|"outputImages">;
  const keptJob={...base,id:"kept",outputImages:[kept]};
  const oldJob={...base,id:"old",outputImages:[old]};
  assert.equal(canManuallyConfirmRecolorJob(color,keptJob,kept),true);
  assert.equal(canManuallyConfirmRecolorJob(color,oldJob,old),false);
  assert.deepEqual(confirmableRecolorImagesForColor(color,[oldJob,keptJob]),[kept]);
});

test("已持久化成功图片优先于同姿势后续失败记录显示",()=>{
  const color={
    id:"white",
    name:"冷白色",
    status:"partial_success" as const,
    sourceCount:4,
    generationStartedAt:"2026-01-02",
    poseResults:["","","/api/files/white-three.jpg",""]
  };
  const base={projectId:"p",sku:"SKU",workflow:"recolor",provider:"test",model:"image",mode:"standard",inputImages:[],promptVersion:"v1",targetColorId:"white",slot:3} satisfies Omit<Job,"id"|"startedAt"|"status"|"outputImages">;
  const saved={...base,id:"saved",startedAt:"2026-01-02",status:"needs_redo",outputImages:["/api/files/white-three.jpg"]} satisfies Job;
  const failed={...base,id:"failed",startedAt:"2026-01-03",status:"failed",outputImages:[]} satisfies Job;
  const displayed=displayRecolorResultForSlot(color,[failed,saved],3);
  assert.equal(displayed.url,"/api/files/white-three.jpg");
  assert.equal(displayed.job?.id,"saved");
});

test("旧版压缩后的错位 URL 不得显示到其他姿势槽位",()=>{
  const color={
    id:"white",
    name:"冷白色",
    status:"partial_success" as const,
    sourceCount:4,
    generationStartedAt:"2026-01-02",
    poseResults:["/api/files/white-two.jpg","","",""]
  };
  const slotTwo={id:"slot-two",projectId:"p",sku:"SKU",workflow:"recolor",provider:"test",model:"image",mode:"standard",inputImages:[],promptVersion:"v1",targetColorId:"white",slot:2,startedAt:"2026-01-02",status:"needs_review",outputImages:["/api/files/white-two.jpg"]} satisfies Job;
  assert.equal(displayRecolorResultForSlot(color,[slotTwo],1).url,"");
  assert.equal(displayRecolorResultForSlot(color,[slotTwo],2).url,"/api/files/white-two.jpg");
});

test("单张重新生成只替换当前槽位并保留同色其他已保存图片",()=>{
  assert.deepEqual(
    mergeRecolorPoseResults(
      ["/api/files/gray-one.jpg","/api/files/gray-two-old.jpg","/api/files/gray-three.jpg"],
      ["","/api/files/gray-two-new.jpg",""],
      2,
    ),
    ["/api/files/gray-one.jpg","/api/files/gray-two-new.jpg","/api/files/gray-three.jpg"],
  );
});

test("单张重试失败时保留原槽位结果，整套重做仍使用新结果集合",()=>{
  const previous=["/api/files/one-old.jpg","/api/files/two-old.jpg"];
  assert.deepEqual(mergeRecolorPoseResults(previous,["",""],1),previous);
  assert.deepEqual(mergeRecolorPoseResults(previous,["/api/files/one-new.jpg",""]),["/api/files/one-new.jpg",""]);
});

test("外部修图替换的复色槽位即使未带轮次ID也能正常展示与确认",()=>{
  const repaired="/api/files/SKU/black-pose3-repaired.png";
  const color={
    id:"black",
    name:"纯黑色",
    status:"partial_success" as const,
    sourceCount:3,
    recolorRoundId:"round-2",
    poseResults:["","",repaired],
  };
  const inpaintJob={
    id:"inpaint-3",
    projectId:"p",
    sku:"SKU",
    workflow:"inpaint",
    provider:"external-repair",
    model:"gemini",
    mode:"quality",
    inputImages:["/api/files/SKU/black-pose3.jpg"],
    outputImages:[repaired],
    promptVersion:"external-batch-repair-v1",
    startedAt:"2026-01-04",
    status:"needs_review",
    targetColorId:"black",
    slot:3,
    inpaint:{sourceImageId:"orig-3",sourceStep:"recolor",sourceUrl:"/api/files/SKU/black-pose3.jpg",maskUrl:"",editPrompt:"",decision:"pending"},
  } satisfies Job;
  const displayed=displayRecolorResultForSlot(color,[inpaintJob],3);
  assert.equal(displayed.url,repaired);
  assert.equal(displayed.job?.id,"inpaint-3");
  assert.equal(canManuallyConfirmRecolorJob(color,inpaintJob,repaired),true);
});
