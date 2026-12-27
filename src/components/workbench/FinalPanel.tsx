"use client";

import {resultWorkflow} from "@/lib/tryon-confirmation";
import {useState} from "react";
import type {Job,Project} from "@/lib/db";
import ImagePreviewDialog from "./ImagePreviewDialog";
import {useInpaint} from "./useInpaint";
import {expectedColorResultCount,normalizedColorName} from "@/lib/color-sets";
import {confirmedColorResults} from "@/lib/recolor-collection";
import {thumbnailUrl} from "@/lib/image-url";
import CopyImageButton from "./CopyImageButton";
import LazyThumbnail from "./LazyThumbnail";
import {finalPackageIssues,originalColorImages} from "@/lib/final-package";

type GalleryImage={url?:string;label:string;status:"passed"|"review"|"failed";missingFile?:boolean;job?:Job};
type GalleryGroup={title:string;swatch?:string;images:GalleryImage[]};

export default function FinalPanel({p,jobs,imageAvailability,onStep,onComplete,post}:{p:Project;jobs:Job[];imageAvailability:Record<string,boolean>;onStep:(step:number)=>void;onComplete:()=>Promise<void>;post:(url:string,body:unknown)=>Promise<unknown>}){
  const [busy,setBusy]=useState(false),[downloadBusy,setDownloadBusy]=useState(false),[error,setError]=useState(""),[folderOpen,setFolderOpen]=useState(false),[preview,setPreview]=useState<{images:string[];index:number}|null>(null);
  const colors=p.targetColors||[],recolorJobs=jobs.filter(job=>resultWorkflow(job)==="recolor"),failedJobs=recolorJobs.filter(job=>job.status==="failed"||job.status==="interrupted");
  const jobFor=(url?:string,colorId?:string,slot?:number)=>recolorJobs.find(job=>(url&&job.outputImages.includes(url))||(colorId&&job.targetColorId===colorId&&job.slot===slot));
  const originalImages=originalColorImages(p),usesStandaloneOriginals=Boolean(p.assets.standaloneRecolorPoseImages?.some(Boolean));
  const originalJobFor=(url?:string)=>url?jobs.find(job=>job.outputImages.includes(url)):undefined;
  const groups:GalleryGroup[]=[
    {title:"原色",images:(usesStandaloneOriginals?originalImages:Array.from({length:3},(_,index)=>originalImages[index]||"")).map((url,index)=>({url:url&&imageAvailability[url]!==false?url:undefined,label:url&&url===p.confirmedTryonImage?"换装图（补位）":`${usesStandaloneOriginals?"独立上传":"姿势"} ${String(index+1).padStart(2,"0")}`,status:url&&imageAvailability[url]!==false?"passed":"failed",missingFile:Boolean(url&&imageAvailability[url]===false),job:originalJobFor(url)}))},
    ...colors.map((color,colorIndex)=>({title:normalizedColorName(color)||`颜色 ${colorIndex+1}`,swatch:color.hex,images:Array.from({length:expectedColorResultCount(color)},(_,index)=>{const savedUrl=confirmedColorResults(color)[index],url=savedUrl&&imageAvailability[savedUrl]!==false?savedUrl:undefined,job=jobFor(savedUrl,color.id,index+1);return {url,label:`姿势 ${String(index+1).padStart(2,"0")}`,status:url?"passed" as const:savedUrl?"failed" as const:job?.outputImages.length?"review" as const:"failed" as const,missingFile:Boolean(savedUrl&&!url),job}})})),
  ];
  const galleryImages=groups.flatMap(group=>group.images),available=galleryImages.filter(image=>image.url),passed=galleryImages.filter(image=>image.status==="passed"&&image.url).length,review=galleryImages.filter(image=>image.status==="review").length,failed=galleryImages.filter(image=>image.status==="failed").length,missingFiles=galleryImages.filter(image=>image.missingFile).length,previewImages=available.flatMap(image=>image.url?[image.url]:[]);
  const completionIssues=finalPackageIssues(p);
  async function downloadArchive(){
    setDownloadBusy(true);setError("");
    try{
      const response=await fetch(`/api/projects/${p.id}/download`);
      if(!response.ok){const data=await response.json().catch(()=>({error:"下载失败，请重试"}));throw new Error(data.error||`下载失败：HTTP ${response.status}`)}
      const url=URL.createObjectURL(await response.blob());
      const link=document.createElement("a");link.href=url;link.download=`${p.sku}_results.zip`;document.body.appendChild(link);link.click();link.remove();
      window.setTimeout(()=>URL.revokeObjectURL(url),60000);
    }catch(cause){setError(cause instanceof Error?cause.message:"下载失败，请重试")}
    finally{setDownloadBusy(false)}
  }
  async function completeProject(){setBusy(true);setError("");try{await onComplete()}catch(e){setError(e instanceof Error?e.message:"无法标记项目完成")}finally{setBusy(false)}}
  const inpaint=useInpaint({project:p,sourceStep:"recolor",submit:post});
  return <div className="stack final-qc-page">
    <section className="card final-qc-toolbar">
      <div className="final-qc-title"><div><span className="eyebrow">图片交付画廊</span><h2>{p.sku} · {p.productName}</h2></div><span className={`badge ${p.status==="已完成"?"success":"wait"}`}>{p.status}</span></div>
      <div className="final-qc-metrics"><div className="passed"><b>{passed}</b><span>已选入</span></div><div className="review"><b>{review}</b><span>待人工选择</span></div><div className="failed"><b>{failed}</b><span>暂无可用图</span></div></div>
      <div className="final-qc-actions"><button className="secondary" type="button" disabled={!available.length} title={!available.length?"还没有已保存的图片":undefined} onClick={()=>setFolderOpen(value=>!value)}>{folderOpen?"收起交付说明":"查看交付说明"}</button><button className="secondary" type="button" disabled={!failedJobs.length} title={!failedJobs.length?"没有失败项":undefined} onClick={()=>onStep(4)}>重新生成失败项</button><button className="primary final-download-button" type="button" disabled={downloadBusy||!available.length} title={!available.length?"还没有可下载的图片":undefined} onClick={downloadArchive}>{downloadBusy?"正在准备压缩包…":"⬇ 下载整体图片压缩包"}</button><button className="primary final-complete-button" type="button" disabled={busy||p.status==="已完成"||!available.length||missingFiles>0||completionIssues.length>0} title={completionIssues[0]||(!available.length?"至少需要一张交付图片":undefined)} onClick={completeProject}>{busy?"正在保存…":p.status==="已完成"?"项目已完成":"标记项目完成"}</button></div>
      {missingFiles>0&&<div className="error" role="alert">有 {missingFiles} 张历史图片的保存文件已丢失，已从可下载数量中排除。请返回对应步骤重新生成或上传。</div>}
      {p.status!=="已完成"&&completionIssues.length>0&&<div className="notice" role="status">完成前请处理：{completionIssues.join("；")}。现有已保存图片仍可单独或打包下载。</div>}
      {folderOpen&&<div className="final-folder-inline"><span aria-hidden="true">📂</span><div><b>{p.sku} · 交付图片</b><small>{available.length} 张已保存图片；下方每张图片都可单独下载</small></div><a className="button secondary" href={`/api/projects/${p.id}/download`}>下载 ZIP</a></div>}
      {error&&<div className="error">{error}</div>}
    </section>
    <section className="card final-delivery-gallery">
      {groups.map(group=><section className="final-qc-group" key={group.title}><div className="final-qc-group-head"><div>{group.swatch&&<i style={{background:group.swatch}}/>}<h3>{group.title}</h3></div><span>{group.images.filter(image=>image.url).length}/{group.images.length}</span></div><div className="final-qc-grid">{group.images.map((image,index)=><article className={`final-qc-image ${image.status}`} key={`${group.title}-${index}`}><div className="final-qc-image-head"><b>{image.label}</b><span>{image.status==="passed"?"已选入":image.status==="review"?"待选择":"暂无可用图"}</span></div>{image.url?<button className="image-button" data-photo-copy-ignore type="button" onClick={()=>setPreview({images:previewImages,index:previewImages.indexOf(image.url!)})}><LazyThumbnail src={thumbnailUrl(image.url,640)} alt={`${group.title}${image.label}`}/></button>:<div className="final-qc-placeholder"><b>{image.status==="review"?"尚未选入":"暂无图片"}</b><small>{image.status==="review"?"已有生成结果，可返回复色页人工确认":image.missingFile?"保存的图片文件已丢失，请返回对应步骤重新生成或上传":image.job?.error||"返回复色页单张重试"}</small></div>}<div className="final-qc-image-actions">{image.url&&<><button type="button" onClick={()=>setPreview({images:previewImages,index:previewImages.indexOf(image.url!)})}>查看大图</button><a href={image.url} download>下载</a><CopyImageButton url={image.url}/>{image.job&&<button type="button" onClick={()=>inpaint.openInpaint(image.job!)}>🖌 外部局部返修</button>}</>}{image.status!=="passed"&&<button type="button" onClick={()=>onStep(group.title==="原色"&&!usesStandaloneOriginals?3:4)}>{image.status==="review"?"去选择":"单张重试"}</button>}</div></article>)}</div></section>)}
    </section>
    <div className="actions final-back-actions"><button className="secondary" onClick={()=>onStep(2)}>返回换装</button><button className="secondary" onClick={()=>onStep(3)}>返回姿势</button><button className="secondary" onClick={()=>onStep(4)}>返回复色</button></div>{preview&&<ImagePreviewDialog {...preview} onClose={()=>setPreview(null)}/>}{inpaint.dialog}
  </div>;
}
