import test from "node:test";
import assert from "node:assert/strict";
import {migrateSycBaseUrl,normalizeSycBaseUrl,SYC_DEFAULT_BASE_URL,sycEndpoint} from "../src/lib/ai/providers/syc/config";
import {parseSycImageResponse,parseSycModels} from "../src/lib/ai/providers/syc/response-parser";
import {normalizeSycImageUrl} from "../src/lib/ai/providers/syc/image-url";
import {sycImageRequestFields} from "../src/lib/ai/providers/syc/request-options";
import {sycImageTransportOptions} from "../src/lib/ai/providers/syc/request-options";
import {readSycImageStream} from "../src/lib/ai/providers/syc/image-stream";
import {readSycResponse,sycResponseTrace} from "../src/lib/ai/providers/syc/errors";
import {serializeSycRequest} from "../src/lib/ai/providers/syc/request-queue";

test("SYC URL保留用户填写的协议和路径",()=>{
  assert.equal(SYC_DEFAULT_BASE_URL,"https://ai.sycagent.top/v1");
  assert.equal(migrateSycBaseUrl("https://sycagent.top/v1/"),"https://ai.sycagent.top/v1");
  assert.equal(normalizeSycBaseUrl("https://sycagent.top"),"https://sycagent.top");
  assert.equal(normalizeSycBaseUrl("https://sycagent.top/v1/"),"https://ai.sycagent.top/v1");
  assert.equal(normalizeSycBaseUrl("http://127.0.0.1:8080/custom"),"http://127.0.0.1:8080/custom");
  assert.equal(normalizeSycBaseUrl("  https://sycagent.top/api  "),"https://sycagent.top/api");
  assert.throws(()=>normalizeSycBaseUrl("ftp://sycagent.top"),/HTTP 或 HTTPS/);
  assert.throws(()=>normalizeSycBaseUrl("https://user:pass@sycagent.top/v1"),/账号或密码/);
  assert.equal(sycEndpoint(SYC_DEFAULT_BASE_URL,"models"),"https://ai.sycagent.top/v1/models");
});

test("SYC模型列表只接受真实data列表",()=>{
  assert.deepEqual(parseSycModels({data:[{id:"gpt-image-2"},{id:"mix-gpt-5.4"}]}),["gpt-image-2","mix-gpt-5.4"]);
  assert.throws(()=>parseSycModels({models:[]}),/data 数组/);
});

test("SYC图片解析兼容Base64、URL与Responses嵌套结构",()=>{
  const png=Buffer.alloc(120,1).toString("base64");
  assert.equal(parseSycImageResponse({data:[{b64_json:png}]}).imageBase64,png);
  assert.equal(parseSycImageResponse({data:[{url:"https://cdn.example.com/a.png"}]}).temporaryImageUrl,"https://cdn.example.com/a.png");
  assert.equal(parseSycImageResponse({output:[{content:[{image_url:"https://cdn.example.com/b.png"}]}]}).temporaryImageUrl,"https://cdn.example.com/b.png");
  assert.throws(()=>parseSycImageResponse({data:[]}),/没有可读取/);
});

test("SYC 内网临时图片地址改用已配置的公共域名下载",()=>{
  assert.equal(normalizeSycImageUrl("http://127.0.0.1:3000/v1/files/result.png","https://ai.sycagent.top/v1"),"https://ai.sycagent.top/v1/files/result.png");
  assert.equal(normalizeSycImageUrl("http://localhost:3000/files/result.png?token=temporary","https://ai.sycagent.top/v1"),"https://ai.sycagent.top/files/result.png?token=temporary");
  assert.equal(normalizeSycImageUrl("https://cdn.example.com/result.png","https://ai.sycagent.top/v1"),"https://cdn.example.com/result.png");
});

test("SYC 非流式请求不发送流式专用参数且遵循返回格式开关",()=>{
  assert.deepEqual(sycImageRequestFields({stream:false,partialImages:1,returnBase64:false,codexCliCompatible:false}),{});
  assert.deepEqual(sycImageRequestFields({stream:false,partialImages:3,returnBase64:true,codexCliCompatible:true}),{response_format:"b64_json",codexCli:true});
  assert.deepEqual(sycImageRequestFields({stream:true,partialImages:2,returnBase64:true,codexCliCompatible:false}),{response_format:"b64_json",stream:true,partial_images:2});
});

test("SYC 图片编辑自动启用流式并至少请求一个中间图",()=>{
  const configured={stream:false,partialImages:0,returnBase64:true,codexCliCompatible:false,timeoutSeconds:600};
  assert.deepEqual(sycImageTransportOptions(configured,0),configured);
  assert.deepEqual(sycImageTransportOptions(configured,8),{...configured,stream:true,partialImages:1});
});

test("SYC 图片流只采用 completed 最终图",async()=>{
  const partial=Buffer.alloc(120,1).toString("base64");
  const completed=Buffer.alloc(140,2).toString("base64");
  const body=[
    `event: image_edit.partial_image\ndata: ${JSON.stringify({type:"image_edit.partial_image",b64_json:partial,partial_image_index:0})}`,
    `event: image_edit.completed\ndata: ${JSON.stringify({type:"image_edit.completed",b64_json:completed,output_format:"png"})}`,
    "data: [DONE]",
    "",
  ].join("\n\n");
  const response=new Response(body,{headers:{"content-type":"text/event-stream"}});
  const result=await readSycImageStream(response);
  assert.equal(result.partialImageCount,1);
  assert.equal(result.eventCount,2);
  assert.equal(parseSycImageResponse(result.payload).imageBase64,completed);
});

test("SYC 图片流不能把中间图冒充最终结果",async()=>{
  const partial=Buffer.alloc(120,1).toString("base64");
  const response=new Response(`data: ${JSON.stringify({type:"image_generation.partial_image",b64_json:partial,partial_image_index:0})}\n\ndata: [DONE]\n\n`);
  await assert.rejects(()=>readSycImageStream(response),/没有返回最终完成图片.*中间图/);
});

test("SYC 命名错误事件保留蒙版拒绝、HTTP 状态及上游原因",async()=>{
  const cases = [
    'event: error\ndata: {"message":"蒙版最多 0 张，请减少后重试。","status_code":400}\n\n',
    'data: {"status_code":400,"message":"蒙版最多 0 张，请减少后重试。"}\n\n',
    'event: error\ndata: 蒙版最多 0 张，请减少后重试。\n\n',
    'event: response.failed\ndata: {"response":{"error":{"message":"蒙版最多 0 张，请减少后重试。"}}}\n\n',
  ];
  for(const body of cases) await assert.rejects(readSycImageStream(new Response(body)),/蒙版最多 0 张/);
  await assert.rejects(readSycImageStream(new Response(cases[0])),/HTTP 400/);
  await assert.rejects(readSycImageStream(new Response('event: error\ndata: {"message":"system cpu overloaded","status_code":503}\n\n')),/HTTP 503.*system cpu overloaded/);
});

test("仅 SSE event 标记的中间图不能被当成最终图，错误 HTTP 不能冒充成功",async()=>{
  const data=Buffer.alloc(140,2).toString("base64");
  await assert.rejects(readSycImageStream(new Response(`event: image_edit.partial_image\ndata: {"b64_json":"${data}"}\n\n`)),/仅收到 1 个中间图/);
  await assert.rejects(readSycImageStream(new Response(`data: {"b64_json":"${data}"}\n\n`,{status:503})),/HTTP 503/);
});

test("SYC 空 499 响应显示图片网关中断而不是 JSON 误报",async()=>{
  const response=new Response(null,{status:499,headers:{"x-oneapi-request-id":"request-123"}});
  await assert.rejects(()=>readSycResponse(response),/HTTP 499.*request-123/);
});

test("SYC 失败诊断记录区分 CDN 与网关的响应头",()=>{
  assert.equal(sycResponseTrace(new Response(null,{status:499})),"响应头为空");
  const trace=sycResponseTrace(new Response(null,{status:499,headers:{server:"Dooki CDN","x-cache":"BYPASS",via:"1.1 edge"}}));
  assert.match(trace,/server=Dooki CDN/);
  assert.match(trace,/via=1\.1 edge/);
  assert.match(trace,/x-cache=BYPASS/);
});

test("SYC 下一张要等上一张完整结束，失败后再隔一段冷却时间才提交",async()=>{
  const events:string[]=[];
  let finishFirst!:()=>void;
  const first=serializeSycRequest(async()=>{events.push("first:start");await new Promise<void>(resolve=>{finishFirst=resolve});events.push("first:end");throw new Error("499")},80);
  const second=serializeSycRequest(async()=>{events.push("second:start");return "ok"},80);
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.deepEqual(events,["first:start"]);
  const failedAt=Date.now();
  finishFirst();
  await assert.rejects(first,/499/);
  assert.equal(await second,"ok");
  assert.ok(Date.now()-failedAt>=70,"失败后应等待冷却时间");
  assert.deepEqual(events,["first:start","first:end","second:start"]);
  // 成功不触发冷却
  const okAt=Date.now();
  await serializeSycRequest(async()=>"a",80);
  await serializeSycRequest(async()=>"b",80);
  assert.ok(Date.now()-okAt<60);
});
