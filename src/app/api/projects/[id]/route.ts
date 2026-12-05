import {NextResponse} from "next/server";
import {deleteProject,getProject,listJobs,updateProject,updateProjectWith} from "@/lib/db";
import {moveProjectToTrash} from "@/lib/ai/storage";
import {recolorColorsWithSavedJobs} from "@/lib/recolor-collection";
import {resolveCurrentContentReview} from "@/lib/content-policy";

export async function GET(_:Request,{params}:{params:Promise<{id:string}>}){
  const id=(await params).id,p=await getProject(id);
  if(!p)return NextResponse.json({error:"项目不存在"},{status:404});
  // 旧任务可能已保存真实图片，但因 AI 质检为 needs_redo 而没有写回颜色集合。
  // 读取项目时从持久化任务恢复这些图片，使其始终可见并可由用户人工验收。
  const targetColors=recolorColorsWithSavedJobs(p,await listJobs({projectId:id}));
  const contentReview=resolveCurrentContentReview(p.contentReview,{productName:p.productName,productType:p.productType,garmentType:p.garmentProfile?.garmentType,primaryCategory:p.garmentProfile?.primaryCategory,secondaryCategory:p.garmentProfile?.secondaryCategory});
  const colorsChanged=JSON.stringify(targetColors)!==JSON.stringify(p.targetColors||[]);
  const reviewChanged=contentReview!==p.contentReview;
  return NextResponse.json(colorsChanged||reviewChanged?await updateProject(id,{...(colorsChanged?{targetColors}:{}),...(reviewChanged?{contentReview}:{})}):p);
}
export async function PATCH(r:Request,{params}:{params:Promise<{id:string}>}){try{const patch=await r.json();if("confirmedGarmentSpec" in patch)throw new Error("请通过服装确认资料专用入口保存正式版本");if("recolorRound" in patch)throw new Error("请通过新一轮复色按钮创建轮次");return NextResponse.json(await updateProjectWith((await params).id,current=>{if(current.recolorRound&&Array.isArray(patch.targetColors)&&patch.targetColors.some((c:{recolorRoundId?:string})=>c.recolorRoundId!==current.recolorRound!.id))throw new Error("复色轮次已变化，请刷新后再保存当前轮次");return patch}))}catch(e){return NextResponse.json({error:e instanceof Error?e.message:"保存失败"},{status:400})}}
export async function DELETE(r:Request,{params}:{params:Promise<{id:string}>}){const id=(await params).id,p=await getProject(id);if(!p)return NextResponse.json({error:"项目不存在"},{status:404});if(new URL(r.url).searchParams.get("trash")==="1")await moveProjectToTrash(p.sku,p.id);await deleteProject(id);return new NextResponse(null,{status:204})}
