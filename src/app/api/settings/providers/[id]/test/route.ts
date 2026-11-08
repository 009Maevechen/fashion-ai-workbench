import {NextResponse} from "next/server";
import {z} from "zod";
import {testProviderConnection,testProviderImage,testProviderVision} from "@/lib/ai/provider-test";
import {updateProviderTestResult} from "@/lib/ai/provider-settings";
import type {ProviderTestStatus} from "@/lib/ai/provider-settings-types";
import {classifyProviderModelError} from "@/lib/ai/provider-model-status";

const schema=z.object({mode:z.enum(["connection","image","vision"]).default("connection"),model:z.string().min(1).max(200).optional()});
export async function POST(request:Request,{params}:{params:Promise<{id:string}>}){
  const id=(await params).id;
  let mode:"connection"|"image"|"vision"="connection";
  try{
    const input=schema.parse(await request.json().catch(()=>({})));mode=input.mode;
    const result=mode==="image"?await testProviderImage(id):mode==="vision"?await testProviderVision(id,input.model):await testProviderConnection(id);
    await updateProviderTestResult(id,mode,"success",undefined,"latencyMs" in result?result.latencyMs:undefined);
    return NextResponse.json(result);
  }catch(error){
    const cause=error instanceof Error?error:new Error("测试失败");
    const status:ProviderTestStatus=classifyProviderModelError(cause);
    await updateProviderTestResult(id,mode,status,cause.message).catch(()=>{});
    return NextResponse.json({error:cause.message,status},{status:400});
  }
}
