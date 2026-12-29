import type {Job,Operation,Project} from "./db";

export function interruptJobs(jobs:Job[],now=new Date().toISOString()){
  let count=0;
  for(const job of jobs)if(job.phase&&!["success","failed","interrupted"].includes(job.phase)){
    job.phase="interrupted";job.status="interrupted";job.requestStatus="interrupted";
    job.error="服务重启导致任务中断；项目与已生成图片已保留，请确认后手动重试";job.errorMessage=job.error;job.finishedAt=now;count++;
  }
  return count;
}

/**
 * 修复已完成（phase 为 success/failed，或已写入 finishedAt 且已有成片）
 * 但因旧版 QC/返修回写未同步更新 status 而长期停留在 generating/queued 的任务。
 */
export function repairCompletedStuckJobs(jobs:Job[],now=new Date().toISOString()){
  let count=0;
  for(const job of jobs){
    if(job.status!=="generating"&&job.status!=="queued")continue;
    const isCompletedPhase=job.phase==="success"||job.phase==="failed"||(!job.phase&&Boolean(job.finishedAt));
    if(!isCompletedPhase)continue;

    if(job.phase==="failed"||(job.error&&job.outputImages.length===0)){
      job.phase="failed";
      job.status="failed";
      job.requestStatus="failed";
      if(!job.finishedAt)job.finishedAt=now;
      count++;
      continue;
    }

    if(job.outputImages.length===0){
      job.phase="interrupted";
      job.status="interrupted";
      job.requestStatus="interrupted";
      if(!job.finishedAt)job.finishedAt=now;
      count++;
      continue;
    }

    const consistencyStatus=job.consistencyCheck?.status;
    const hasFailure=
      job.qcStatus==="FAIL"||
      consistencyStatus==="failed"||
      consistencyStatus==="needs_redo"||
      job.recolorColorCheck?.passed===false||
      job.dimensionCheck?.decision==="fail";
    const hasReview=
      job.qcStatus==="NEEDS_REVIEW"||
      consistencyStatus==="needs_review"||
      (job.qualityIssues?.length??0)>0;
    const repairedStatus:Job["status"]=
      hasFailure
        ?"needs_redo"
        :hasReview
          ?"needs_review"
          :job.workflow==="pose"
            ?"confirmed"
            :"success";

    job.status=repairedStatus;
    job.requestStatus=repairedStatus;
    if(!job.phase)job.phase="success";
    if(repairedStatus==="confirmed"||repairedStatus==="success"){
      if(!job.qcStatus)job.qcStatus="PASS";
    }else if(repairedStatus==="needs_review"){
      if(!job.qcStatus)job.qcStatus="NEEDS_REVIEW";
    }else if(repairedStatus==="needs_redo"){
      if(!job.qcStatus)job.qcStatus="FAIL";
    }
    if(!job.finishedAt)job.finishedAt=now;
    count++;
  }
  return count;
}

export function interruptOperations(operations:Operation[],now=new Date().toISOString()){
  let count=0;
  for(const operation of operations)if(operation.status==="queued"||operation.status==="running"){
    operation.status="interrupted";operation.error="服务重启导致任务中断；不会自动重新调用 API，请手动决定是否重试";operation.updatedAt=now;count++;
  }
  return count;
}

export function reconcileProjects(projects:Project[],operations:Operation[],now=new Date().toISOString()){
  let count=0;
  for(const project of projects){
    let changed=false;
    const related=operations.filter(operation=>operation.projectId===project.id && (operation.workflow!=="recolor" || !project.recolorRound || (operation.payload as Record<string,unknown>)?.recolorRoundId===project.recolorRound.id));
    project.targetColors=(project.targetColors||[]).map(color=>{
      if(color.status!=="generating"&&!(color.status==="failed"&&!color.generationError))return color;
      const current=related.filter(operation=>operation.workflow==="recolor"&&(operation.payload as {targetColorId?:unknown}).targetColorId===color.id&&(!color.generationStartedAt||operation.createdAt>=color.generationStartedAt));
      // 单独核对每个色款；其他色款的活动任务、已保存结果不能掩盖本色款失败。
      if(!current.length||current.some(operation=>operation.status==="queued"||operation.status==="running"))return color;
      const successful=current.some(operation=>operation.status==="success");
      const saved=(color.poseResults||[]).filter(Boolean).length;
      const errors=[...new Set(current.filter(operation=>operation.status==="failed"||operation.status==="interrupted").map(operation=>operation.error).filter(Boolean))];
      changed=true;
      return {...color,status:successful&&saved?(saved>=(color.sourceCount||3)?"success" as const:"partial_success" as const):"failed" as const,generationError:errors.join("；")||(!saved?"本次任务已停止，未取得生成结果；请查看任务中心的执行记录。":undefined)};
    });
    const active=related.some(operation=>operation.status==="queued"||operation.status==="running");
    const statuses=project.stepStatuses||{};
    if(!active&&(project.status==="生成中"||Object.values(statuses).includes("generating"))){project.status="生成失败";project.stepStatuses=Object.fromEntries(Object.entries(statuses).map(([step,status])=>[step,status==="generating"?"failed":status]));project.targetColors=project.targetColors.map(color=>color.status==="generating"?{...color,status:"failed"}:color);changed=true;}
    if(changed){
      const colors=project.targetColors;
      if(!active&&colors.some(color=>color.status==="failed")){
        const saved=colors.some(color=>(color.poseResults||[]).some(Boolean));
        project.stepStatuses={...project.stepStatuses,"4":saved?"partial_success":"failed"};
        if(saved)project.status="部分结果已保存，失败色款需处理";
      }
      project.updatedAt=now;count++;
    }
  }
  return count;
}
