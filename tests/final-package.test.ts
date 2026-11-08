import test from "node:test";
import assert from "node:assert/strict";
import {finalPackageIssues,finalPackagePhotoCount,originalColorImages} from "../src/lib/final-package";
import type {Project} from "../src/lib/db";

const project:Project={id:"p1",sku:"SKU-1",productName:"测试上衣",productType:"上衣",currentStep:5,status:"等待最终确认",createdAt:"2026-01-01T00:00:00.000Z",updatedAt:"2026-01-01T00:00:00.000Z",assets:{},settings:{},dependencyStatus:"current",confirmedTryonImage:"/api/files/SKU-1/tryon/01.jpg",confirmedPoseImages:["/api/files/SKU-1/pose/01.jpg","/api/files/SKU-1/pose/02.jpg"],targetColors:[{id:"black",name:"黑色",hex:"#111111",sourceCount:2,status:"confirmed",poseResults:["/api/files/SKU-1/recolor/black/01.jpg","/api/files/SKU-1/recolor/black/02.jpg"]}]};

test("两张已确认姿势及对应复色套图可以按货号整组确认",()=>{
  assert.deepEqual(finalPackageIssues(project),[]);
});

test("上游过期和尚未人工确认的复色图会明确提示",()=>{
  assert.ok(finalPackageIssues({...project,dependencyStatus:"needs_review"}).length>0);
  assert.ok(finalPackageIssues({...project,targetColors:[{...project.targetColors![0],status:"success",poseResults:["/one.jpg"]}]}).some(issue=>issue.includes("还没有生成出可导出照片")));
});

test("错误和未完成项只作提示，只要有照片就可组成导出包",()=>{
  const partial={...project,dependencyStatus:"needs_review" as const,targetColors:[{...project.targetColors![0],status:"failed" as const,poseResults:["/one.jpg"]}]};
  assert.ok(finalPackageIssues(partial).length>0);
  assert.equal(finalPackagePhotoCount(partial),3);
  assert.equal(finalPackagePhotoCount({...project,confirmedTryonImage:undefined,confirmedPoseImages:[],targetColors:[],confirmedRecolorImages:[]}),0);
});

test("最终照片只统计逐张人工确认的复色图",()=>{
  const partial={...project,targetColors:[{...project.targetColors![0],status:"partial_success" as const,poseResults:["/generated/one.jpg","/generated/two.jpg"],confirmedPoseResults:["/confirmed/one.jpg",""]}]};
  assert.equal(finalPackagePhotoCount(partial),4);
  assert.ok(finalPackageIssues(partial).some(issue=>issue.includes("还没有生成出可导出照片"))===false);
});

test("复色独立上传图优先作为原色交付且不混入旧姿势图",()=>{
  const standalone={
    ...project,
    assets:{
      standaloneRecolorPoseImages:[
        "/api/files/SKU-1/original/upload-01.jpg",
        "/api/files/SKU-1/original/upload-02.jpg",
        "/api/files/SKU-1/original/upload-03.jpg",
        "/api/files/SKU-1/original/upload-04.jpg",
      ],
    },
  };
  assert.deepEqual(originalColorImages(standalone),standalone.assets.standaloneRecolorPoseImages);
  assert.equal(finalPackagePhotoCount(standalone),7);
  assert.deepEqual(originalColorImages({...standalone,assets:{standaloneRecolorPoseImages:[]}}),[...project.confirmedPoseImages!,project.confirmedTryonImage!]);
});
