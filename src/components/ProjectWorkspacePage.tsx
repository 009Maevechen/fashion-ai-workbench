import {notFound} from "next/navigation";
import {getProject,listJobs,updateProject} from "@/lib/db";
import {providerHealth} from "@/lib/ai/config";
import {getWorkflowRuntimeSummary} from "@/lib/ai/provider-settings";
import Workspace from "@/components/Workspace";
import {recolorColorsWithSavedJobs} from "@/lib/recolor-collection";
import {originalColorImages} from "@/lib/final-package";
import {confirmedColorResults} from "@/lib/recolor-collection";
import {storedOutputExists} from "@/lib/ai/storage";

export default async function ProjectWorkspacePage({id,step}:{id:string;step?:number}){
  const project=await getProject(id);
  if(!project)notFound();
  const [initialJobs,modelRouting]=await Promise.all([listJobs({projectId:project.id}),getWorkflowRuntimeSummary()]);
  const targetColors=recolorColorsWithSavedJobs(project,initialJobs);
  const initial=JSON.stringify(targetColors)===JSON.stringify(project.targetColors||[])
    ? project
    : await updateProject(project.id,{targetColors});
  const imageAvailability:Record<string,boolean>={};
  if(step===5){
    const urls=[...new Set([...originalColorImages(initial),...(initial.targetColors||[]).flatMap(confirmedColorResults)].filter(Boolean))];
    await Promise.all(urls.map(async url=>{imageAvailability[url]=await storedOutputExists(url)}));
  }
  return <Workspace key={project.id} initial={initial} initialJobs={initialJobs} health={providerHealth()} modelRouting={modelRouting} imageAvailability={imageAvailability} initialStep={step}/>;
}
