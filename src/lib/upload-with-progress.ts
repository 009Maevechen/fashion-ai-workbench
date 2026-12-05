/** Browser transport: reports bytes actually uploaded, then server processing. */
export function uploadWithProgress(form:FormData):Promise<{url:string;enhancedUrl?:string}>{
  const file=form.get("file");
  const notify=(loaded:number,total:number,processing=false)=>window.dispatchEvent(new CustomEvent("workbench:upload-progress",{detail:{file,loaded,total,processing}}));
  return new Promise((resolve,reject)=>{
    const request=new XMLHttpRequest();
    request.open("POST","/api/upload");
    request.responseType="json";
    request.timeout=180000;
    request.upload.onprogress=event=>{if(event.lengthComputable)notify(event.loaded,event.total)};
    request.upload.onload=()=>notify(0,0,true);
    request.onerror=()=>reject(new Error("上传连接中断，请检查网络后重试"));
    request.ontimeout=()=>reject(new Error("上传等待超时，请刷新确认素材是否已保存"));
    request.onabort=()=>reject(new Error("上传已取消"));
    request.onload=()=>{const data=request.response;if(request.status>=200&&request.status<300&&data?.url)resolve(data);else reject(new Error(data?.error||`图片上传失败（${request.status}）`))};
    request.send(form);
  });
}
