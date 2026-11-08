import fs from "node:fs/promises";
import path from "node:path";

type TrashCandidate={path:string;modifiedAt:number};

async function candidate(pathname:string):Promise<TrashCandidate|undefined>{
  try{
    const stat=await fs.stat(pathname);
    return stat.isFile()?{path:pathname,modifiedAt:stat.mtimeMs}:undefined;
  }catch(error){
    if((error as NodeJS.ErrnoException).code==="ENOENT")return;
    throw error;
  }
}

/**
 * 回收目录历史上有两种布局：单文件删除会去掉 SKU 层，批量清理会保留完整路径。
 * 只在正常保存目录确实缺失时查找；返回最新副本，由调用方决定是否恢复。
 */
export async function findRecoverableOutput(
  searchDirs:readonly string[],
  parts:readonly string[],
){
  if(parts.length<2)return;
  let newest:TrashCandidate|undefined;
  for(const directory of searchDirs){
    const trash=path.resolve(directory,".trash");
    let batches:import("node:fs").Dirent[];
    try{batches=await fs.readdir(trash,{withFileTypes:true})}
    catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")continue;throw error}
    for(const batch of batches){
      if(!batch.isDirectory())continue;
      try{await fs.access(path.join(trash,batch.name,".intentional-delete"));continue}
      catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error}
      for(const suffix of [parts.slice(1),parts]){
        const pathname=path.resolve(trash,batch.name,...suffix);
        if(!pathname.startsWith(`${trash}${path.sep}`))continue;
        const found=await candidate(pathname);
        if(found&&(!newest||found.modifiedAt>newest.modifiedAt))newest=found;
      }
    }
  }
  return newest?.path;
}
