import "server-only";
import {getModel} from "./config";
import type {GenerateInput,ImageProvider} from "./types";
import type {ProviderRuntimeConfig} from "./provider-settings-types";
import {BflProvider} from "./providers/bfl";
import {FashnProvider} from "./providers/fashn";
import {VolcengineProvider} from "./providers/volcengine";
import {GeminiProvider} from "./providers/gemini";
import {DashScopeProvider} from "./providers/dashscope";
import {FluxProvider} from "./providers/flux";
import {CustomProvider} from "./providers/custom";
import {OpenAiCompatibleProvider} from "./providers/openai-compatible";
import {SycImageProvider} from "./providers/syc/image-provider";
import {classifyProviderModelError} from "./provider-model-status";
import {updateProviderModelStatus} from "./provider-settings";

export async function generateImage(input:GenerateInput,runtime?:ProviderRuntimeConfig){
  const legacy=input.provider&&input.model?{provider:input.provider,model:input.model}:getModel(input.workflow,input.options.mode);
  const model=runtime?.model||legacy.model,type=runtime?.type||legacy.provider;
  let provider:ImageProvider;
  if(type==="openai-compatible")provider=new OpenAiCompatibleProvider(runtime!);
  else if(type==="syc-openai-compatible")provider=new SycImageProvider(runtime!);
  else if(type==="bfl")provider=new BflProvider(runtime);
  else if(type==="fashn")provider=new FashnProvider(runtime);
  else if(type==="volcengine")provider=new VolcengineProvider(runtime);
  else if(type==="gemini")provider=new GeminiProvider(runtime);
  else if(type==="dashscope")provider=new DashScopeProvider(runtime);
  else if(type==="flux")provider=new FluxProvider(runtime);
  else if(type==="custom")provider=runtime?new OpenAiCompatibleProvider(runtime):new CustomProvider();
  else throw new Error(`不支持的 Provider：${type}`);
  try{
    const result=await provider.generate(input,model);
    if(runtime?.source==="stored")await updateProviderModelStatus(runtime.id,model,"success").catch(()=>{});
    return result;
  }catch(error){
    if(runtime?.source==="stored"){
      const cause=error instanceof Error?error:new Error("图片模型调用失败");
      await updateProviderModelStatus(runtime.id,model,classifyProviderModelError(cause),cause.message).catch(()=>{});
    }
    throw error;
  }
}
