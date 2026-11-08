import {NextResponse} from "next/server";
import {getProject,updateProject} from "@/lib/db";
import {prepareSourceAssetCleanup} from "@/lib/asset-cleanup";
import {moveFilesToTrashStrict} from "@/lib/ai/storage";
import {invalidateForAssetChange} from "@/lib/workflow";

export async function DELETE(_:Request,{params}:{params:Promise<{id:string}>}){
  try{
    const id=(await params).id,project=await getProject(id);if(!project)throw new Error("项目不存在");
    const cleanup=prepareSourceAssetCleanup(project);if(!cleanup.clearedAssetCount&&!cleanup.urls.length)return NextResponse.json({project,message:"当前任务没有可清空的素材",clearedCount:0});
    await updateProject(id,{assets:cleanup.assets,assetImageVersions:{},assetEvidence:{},productVisualAnalysis:undefined,productImageEnhancement:undefined,targetColors:cleanup.targetColors,poseReferenceInputs:[],selectedPoseTemplateGroupId:undefined,poseTemplateSnapshot:undefined,garmentDetailLock:undefined});
    await invalidateForAssetChange(id,"garmentImage");await invalidateForAssetChange(id,"modelReferenceImage");await invalidateForAssetChange(id,"standalonePoseInputImage");await invalidateForAssetChange(id,"colorReferenceImage");await invalidateForAssetChange(id,"standaloneRecolorPoseImages");
    // 项目状态持久化成功后才归档文件，避免更新失败却留下失效路径。
    let archiveWarning:string|undefined;
    try{await moveFilesToTrashStrict(cleanup.urls,id)}
    catch(error){archiveWarning=`项目引用已清空；部分旧素材仍保留在原保存位置：${error instanceof Error?error.message:"文件归档失败"}`}
    return NextResponse.json({project:await getProject(id),message:archiveWarning||"当前任务素材已清空，生成结果已保留",clearedCount:cleanup.clearedAssetCount,archiveWarning});
  }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"清空素材失败"},{status:400})}
}
