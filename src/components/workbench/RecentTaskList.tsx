import type { Job } from "@/lib/db";
import {thumbnailUrl} from "@/lib/image-url";
import LazyThumbnail from "./LazyThumbnail";
import {TaskStatus} from "./TaskStatus";
import {projectStepHref} from "@/lib/project-navigation";
export default function RecentTaskList({ jobs }: { jobs: Job[] }) { return <details className="card recent-section studio-history-disclosure"><summary><b>最近任务记录</b><span>{jobs.length} 项 · 展开查看</span></summary>{jobs.length ? <div className="recent-list">{jobs.slice(0,5).map(j=><div className="recent-row" key={j.id}><div className="thumb-stack">{j.outputImages.slice(0,2).map(x=><LazyThumbnail src={thumbnailUrl(x,240)} alt="任务缩略图" key={x}/>)}</div><div><b>{j.workflow==="tryon"?"换装":j.workflow==="pose"?"三种姿势":"服装复色"} · 任务 #{j.slot}</b><br/><small>{j.sku}</small></div><div>{j.provider}<br/><small>{j.model}</small></div><TaskStatus job={j}/><span>{new Date(j.startedAt).toLocaleString("zh-CN")}</span><a href={projectStepHref(j.projectId,j.workflow==="tryon"?2:j.workflow==="pose"?3:4)}>查看</a></div>)}</div>:<div className="empty-state"><div><b>还没有生成任务</b><p>上传素材并开始生成后，任务会显示在这里。</p></div></div>}</details> }
