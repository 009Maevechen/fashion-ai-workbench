const DEFAULT_LIMIT=6000;
const CORRECTION_BLOCK_MARKER="【最高优先级：用户强制命令】";
const LEGACY_POSE_PROTECTION_PREFIXES=[
  "这是一件",
  "这是上衣类别",
  "只选产品图中",
  "以下商品属性",
  "商品视觉分类",
  "商品结构：",
  "严格保护：",
  "商品细节：",
  "跨流程材质与设计锁定：",
  "跨流程结构与布局锁定：",
  "跨流程颜色精确锁定：",
] as const;

export function normalizeTryonDetailRequirements(value:string,limit=DEFAULT_LIMIT){
  const seen=new Set<string>(),parts:string[]=[];
  for(const raw of value.replace(/\r\n?/g,"\n").split(/\n+/)){
    const part=raw.trim().replace(/[ \t]+/g," ");
    if(!part)continue;
    const key=part.replace(/\s/g,"");
    if(seen.has(key))continue;
    seen.add(key);parts.push(part);
  }
  const result=parts.join("\n");
  if(result.length<=limit)return result;
  const clipped=result.slice(0,limit),boundary=Math.max(clipped.lastIndexOf("。"),clipped.lastIndexOf("；"),clipped.lastIndexOf("\n"));
  return (boundary>=Math.floor(limit*0.75)?clipped.slice(0,boundary+1):clipped).trim();
}

export function composeTryonDetailRequirements(...parts:string[]){
  return normalizeTryonDetailRequirements(parts.filter(Boolean).join("\n"));
}

/**
 * 历史姿势任务曾把“系统商品保护规则 + 咒语机器指令”回写到了
 * 用户可编辑的细节字段。读取旧项目时只保留用户原本的补充要求，避免
 * 下一次生成把内部 prompt 再次当作输入提交。
 */
export function editablePoseDetailRequirements(
  value:string,
  productProtection:string,
  fallback:string,
){
  let editable=value.trim();
  const correctionIndex=editable.indexOf(CORRECTION_BLOCK_MARKER);
  if(correctionIndex>=0)editable=editable.slice(0,correctionIndex).trim();
  const protection=productProtection.trim();
  if(protection&&editable.startsWith(protection))
    editable=editable.slice(protection.length).trim();
  else{
    const lines=editable.split("\n");
    const legacyProtectionLines=lines.filter(line=>
      LEGACY_POSE_PROTECTION_PREFIXES.some(prefix=>line.startsWith(prefix)),
    ).length;
    if(legacyProtectionLines>=2){
      while(lines.length&&LEGACY_POSE_PROTECTION_PREFIXES.some(prefix=>lines[0].startsWith(prefix)))
        lines.shift();
      editable=lines.join("\n").trim();
    }
  }
  if(!editable)editable=fallback.trim();
  return normalizeTryonDetailRequirements(editable,2000);
}
