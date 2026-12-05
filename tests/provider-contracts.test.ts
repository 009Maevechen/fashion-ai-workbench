import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {DEFAULT_FASHN_TRYON_MODEL,fashnCreditsPerImage,fashnCreditsMessage,buildBflRequest,buildFashnEditRequest,buildFashnRequest,buildOpenAiCompatibleRequest,buildVolcengineRequest,parseOpenAiCompatibleImage,parseVolcengineImage,providerInputImageFilename,volcengineImagesEndpoint} from "../src/lib/ai/provider-contracts";
import type {GenerateInput} from "../src/lib/ai/types";
import {mimoPayAsYouGoKeyError} from "../src/lib/ai/provider-contracts";

const input:GenerateInput={workflow:"tryon",images:["data:model","data:garment"],prompt:"keep details",options:{mode:"standard",sku:"SKU-1",seed:123}};

test("小米按量付费接口会识别套餐密钥，提示不包含密钥内容", () => {
  const baseUrl = "https://api.xiaomimimo.com/v1";
  for (const key of ["tp-example", "ttp-example"]) {
    const error = mimoPayAsYouGoKeyError(baseUrl, key);
    assert.match(error ?? "", /认证失败.*sk-/);
    assert.ok(!error?.includes(key));
  }
  assert.equal(mimoPayAsYouGoKeyError(baseUrl, "sk-example"), undefined);
  assert.equal(mimoPayAsYouGoKeyError("https://token-plan-cn.xiaomimimo.com/v1", "tp-example"), undefined);
});

test("火山桌面桥接默认使用官方REST单次请求并保持无明水印",async()=>{
  const source=await readFile(new URL("../scripts/volcengine-seedream.py",import.meta.url),"utf8");
  assert.match(source,/urllib\.request\.urlopen\(request, timeout=300\)/);
  assert.match(source,/payload\.get\("watermark", False\)/);
  assert.match(source,/VOLCENGINE_USE_PYTHON_SDK/);
  assert.match(source,/if not use_sdk or Ark is None/);
  assert.doesNotMatch(source,/SDK_UNAVAILABLE/);
});

test("火山桥接错误会从JSON中提取真实原因而不是显示整段对象",async()=>{
  const source=await readFile(new URL("../src/lib/ai/providers/volcengine.ts",import.meta.url),"utf8");
  assert.match(source,/JSON\.parse\(errorOutput\)/);
  assert.match(source,/if\(parsed\.error\)message=parsed\.error/);
});

test("火山正式生图使用TCP保活的单次HTTPS 1.1请求",async()=>{
  const source=await readFile(new URL("../src/lib/ai/providers/volcengine.ts",import.meta.url),"utf8");
  assert.match(source,/import https from "node:https"/);
  assert.match(source,/const requestHandle=https\.request/);
  assert.match(source,/socket\.setKeepAlive\(true,VOLCENGINE_TCP_KEEPALIVE_MS\)/);
  assert.doesNotMatch(source,/import http2 from "node:http2"/);
  assert.doesNotMatch(source,/await fetch\(volcengineImagesEndpoint/);
});

test("BFL VTO使用person和garment字段",()=>{
  assert.deepEqual(buildBflRequest(input),{person:"data:model",garment:"data:garment",prompt:"keep details",output_format:"jpeg"});
});

test("FASHN Try-On Max使用当前官方请求结构",()=>{
  assert.deepEqual(buildFashnRequest(input,"tryon-max"),{
    model_name:"tryon-max",
    inputs:{model_image:"data:model",product_image:"data:garment",prompt:"",generation_mode:"balanced",resolution:"2k",num_images:1,output_format:"jpeg",return_base64:false,seed:123},
  });
});

test("FASHN Try-On Max 不接收工作台给通用模型写的长篇结构化指令",()=>{
  const long={...input,prompt:"任务：真实服装商品换装。".repeat(400)};
  const inputs=buildFashnRequest(long,"tryon-max").inputs;
  assert.equal("prompt" in inputs?inputs.prompt:undefined,"");
});

test("FASHN 精细模式使用quality与2K且每次只生成一张",()=>{
  const quality={...input,options:{...input.options,mode:"quality" as const}};
  assert.deepEqual(buildFashnRequest(quality,"tryon-max").inputs,{model_image:"data:model",product_image:"data:garment",prompt:"",generation_mode:"quality",resolution:"2k",num_images:1,output_format:"jpeg",return_base64:false,seed:123});
});

test("FASHN v1.6 使用官方服装字段和 permissive 商业服装审核档位",()=>{
  assert.deepEqual(buildFashnRequest(input,"tryon-v1.6"),{
    model_name:"tryon-v1.6",
    inputs:{
      model_image:"data:model",
      garment_image:"data:garment",
      category:"auto",
      segmentation_free:true,
      moderation_level:"permissive",
      garment_photo_type:"auto",
      mode:"balanced",
      num_samples:1,
      output_format:"jpeg",
      return_base64:false,
      seed:123,
    },
  });
});

test("OpenAI兼容中转站请求保留模型、输入图和随机种子",()=>{assert.deepEqual(buildOpenAiCompatibleRequest(input,"relay-image-model"),{model:"relay-image-model",prompt:"keep details",image:["data:model","data:garment"],images:["data:model","data:garment"],n:1,response_format:"b64_json",size:"1024x1536",seed:123})});
test("OpenAI兼容响应支持临时URL和Base64，并拒绝空结果",()=>{assert.equal(parseOpenAiCompatibleImage({data:[{url:"https://cdn.example.com/output.png"}]}).temporaryImageUrl,"https://cdn.example.com/output.png");assert.equal(parseOpenAiCompatibleImage({data:[{b64_json:"YWJj"}]}).imageBase64,"YWJj");assert.throws(()=>parseOpenAiCompatibleImage({data:[]}),/没有可读取的图片/)});
test("火山方舟文生图请求不发送空image字段",()=>{
  const textInput:GenerateInput={...input,images:[]};
  assert.deepEqual(buildVolcengineRequest(textInput,"doubao-seedream-5-0-pro-260628"),{
    model:"doubao-seedream-5-0-pro-260628",prompt:"keep details",stream:false,response_format:"url",size:"2K",watermark:false,seed:123,
  });
});
test("火山方舟5.0 Pro和Flash不发送不支持的组图参数",()=>{
  assert.equal("sequential_image_generation" in buildVolcengineRequest(input,"doubao-seedream-5-0-pro-260628"),false);
  assert.equal("sequential_image_generation" in buildVolcengineRequest(input,"doubao-seedream-5-0-flash-260915"),false);
  assert.equal(buildVolcengineRequest(input,"doubao-seedream-5-0-lite-260128").sequential_image_generation,"disabled");
});
test("火山方舟多图编辑保留全部参考图",()=>{
  assert.deepEqual(buildVolcengineRequest(input,"seedream-model").image,["data:model","data:garment"]);
});
test("火山方舟端点兼容API根地址和完整生成端点",()=>{
  assert.equal(volcengineImagesEndpoint("https://ark.cn-beijing.volces.com/api/v3"),"https://ark.cn-beijing.volces.com/api/v3/images/generations");
  assert.equal(volcengineImagesEndpoint("https://ark.cn-beijing.volces.com/api/v3/images/generations/"),"https://ark.cn-beijing.volces.com/api/v3/images/generations");
});
test("火山方舟响应支持URL、Base64 Data URL，并拒绝空结果",()=>{
  assert.equal(parseVolcengineImage({data:[{url:"https://cdn.example.com/seedream.png"}]}).temporaryImageUrl,"https://cdn.example.com/seedream.png");
  assert.deepEqual(parseVolcengineImage({data:[{b64_json:"data:image/png;base64,YWJj"}]}),{temporaryImageUrl:undefined,imageBase64:"YWJj",mimeType:"image/png"});
  assert.throws(()=>parseVolcengineImage({data:[]}),/没有可读取的图片/);
});
test("通用多图接口通过文件名严格标记换装双图职责",()=>{
  assert.equal(providerInputImageFilename("tryon",0,"jpg"),"01-model-reference-keep-person-pose-scene.jpg");
  assert.equal(providerInputImageFilename("tryon",1,"png"),"02-garment-product-use-clothing-only.png");
});
test("三姿势三图输入文件名固定人物底图、服装与姿势职责",()=>{
  assert.equal(providerInputImageFilename("pose",0,"jpg",3),"01-source-model-keep-exact-person-and-scene.jpg");
  assert.equal(providerInputImageFilename("pose",1,"png",3),"02-garment-product-use-clothing-only.png");
  assert.equal(providerInputImageFilename("pose",2,"jpg",3),"03-pose-reference-use-pose-only-discard-person.jpg");
});
test("三姿势多张服装证据时最后一张仍是姿势参考",()=>{
  assert.equal(providerInputImageFilename("pose",1,"jpg",4),"02-garment-product-use-clothing-only.jpg");
  assert.equal(providerInputImageFilename("pose",2,"jpg",4),"03-garment-evidence-structure-and-details-only.jpg");
  assert.equal(providerInputImageFilename("pose",3,"jpg",4),"04-pose-reference-use-pose-only-discard-person.jpg");
});
test("三姿势双图输入仍把第二张严格标记为仅姿势参考",()=>{
  assert.equal(providerInputImageFilename("pose",0,"jpg",2),"01-source-model-keep-exact-person-and-scene.jpg");
  assert.equal(providerInputImageFilename("pose",1,"jpg",2),"02-pose-reference-use-pose-only-discard-person.jpg");
});
test("FASHN 连接测试显示剩余积分，返回格式不对时不显示",()=>{
  assert.equal(fashnCreditsMessage({credits:{total:120,subscription:0,on_demand:120}}),"，剩余 120 积分（套餐 0，充值 120）");
  assert.equal(fashnCreditsMessage({credits:{total:50}}),"，剩余 50 积分");
  assert.equal(fashnCreditsMessage({}),"");
  assert.equal(fashnCreditsMessage(null),"");
});

test("FASHN 三姿势用 Edit：底图第一张，最后一张姿势参考图作为 image_context，中间服装证据不发",()=>{
  const pose:GenerateInput={workflow:"pose",images:["data:base","data:garment","data:full","data:pose"],prompt:"长篇中文规则",editInstruction:"Change only the pose.",options:{mode:"standard",sku:"S",seed:7}};
  assert.deepEqual(buildFashnEditRequest(pose),{model_name:"edit",inputs:{image:"data:base",prompt:"Change only the pose.",image_context:"data:pose",generation_mode:"balanced",resolution:"2k",num_images:1,output_format:"jpeg",return_base64:false,seed:7}});
});

test("FASHN 复色用第二张颜色参考图作为 image_context；局部重绘只带 mask",()=>{
  const recolor:GenerateInput={workflow:"recolor",images:["data:pose1","data:color","data:part"],prompt:"x",editInstruction:"Recolor.",options:{mode:"fast",sku:"S"}};
  const r=buildFashnEditRequest(recolor).inputs;
  assert.equal(r.image,"data:pose1");assert.equal(r.image_context,"data:color");assert.equal(r.resolution,"1k");assert.equal(r.generation_mode,"fast");
  const inpaint:GenerateInput={workflow:"inpaint",images:["data:src"],mask:"data:mask",prompt:"x",editInstruction:"Fix.",options:{mode:"quality",sku:"S"}};
  const i=buildFashnEditRequest(inpaint).inputs;
  assert.equal(i.mask,"data:mask");assert.equal("image_context" in i,false);assert.equal(i.generation_mode,"quality");
  assert.throws(()=>buildFashnEditRequest({...inpaint,editInstruction:"  "}),/简短的编辑指令/);
});

test("FASHN 积分预估：默认 Max 按档位，v1.6 每张固定 1 分",()=>{
  assert.equal(DEFAULT_FASHN_TRYON_MODEL,"tryon-max");
  for(const mode of ["fast","standard","quality"] as const)assert.equal(fashnCreditsPerImage("tryon-v1.6",mode),1);
  assert.equal(fashnCreditsPerImage("tryon-max","fast"),1);
  assert.equal(fashnCreditsPerImage("tryon-max","standard"),3);
  assert.equal(fashnCreditsPerImage("edit","quality"),4);
});

test("工作台界面把 FASHN 换装标为 Max，积分按实际模型计算而不是写死",async()=>{
  for(const file of ["../src/components/workbench/TryonPanel.tsx","../src/components/ProviderSettingsManager.tsx"]){
    const source=await readFile(new URL(file,import.meta.url),"utf8");
    assert.match(source,/FASHN Try-On Max/);
    assert.doesNotMatch(source,/"FASHN Try-On v1\.6"|每张 4 credits/);
  }
  const panel=await readFile(new URL("../src/components/workbench/TryonPanel.tsx",import.meta.url),"utf8");
  assert.match(panel,/fashnCreditsPerImage\(route\.primary\.model, mode\)/);
});

test("FASHN 试衣请求只发调用方给的一句话指令，普通换装仍留空",()=>{
  const ref:GenerateInput={workflow:"pose",images:["data:poseRef","data:garment"],prompt:"长篇中文规则",editInstruction:"Replace only the skirt.",referenceTryon:true,options:{mode:"standard",sku:"S",seed:1}};
  const inputs=buildFashnRequest(ref,"tryon-max").inputs;
  assert.equal("prompt" in inputs?inputs.prompt:undefined,"Replace only the skirt.");
  assert.equal(inputs.model_image,"data:poseRef");
  assert.equal("product_image" in inputs?inputs.product_image:undefined,"data:garment");
  const plain=buildFashnRequest(input,"tryon-max").inputs;
  assert.equal("prompt" in plain?plain.prompt:undefined,"");
});
