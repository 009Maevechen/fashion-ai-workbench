export function uniqueArchivePath(requested:string,used:Set<string>){
  if(!used.has(requested)){used.add(requested);return requested}
  const dot=requested.lastIndexOf("."),base=dot>requested.lastIndexOf("/")?requested.slice(0,dot):requested,extension=dot>requested.lastIndexOf("/")?requested.slice(dot):"";
  let version=2,candidate="";
  do{candidate=`${base}_v${version}${extension}`;version++}while(used.has(candidate));
  used.add(candidate);return candidate;
}

export function archiveImagePath(requested:string,data:Uint8Array){
  const extension=data.length>=8&&data[0]===0x89&&data[1]===0x50&&data[2]===0x4e&&data[3]===0x47?".png"
    :data.length>=3&&data[0]===0xff&&data[1]===0xd8&&data[2]===0xff?".jpg"
    :data.length>=12&&String.fromCharCode(...data.subarray(0,4))==="RIFF"&&String.fromCharCode(...data.subarray(8,12))==="WEBP"?".webp"
    :undefined;
  if(!extension)throw new Error("交付图片格式不是受支持的 PNG、JPEG 或 WebP");
  return requested.replace(/\.[^/.]+$/,extension);
}
