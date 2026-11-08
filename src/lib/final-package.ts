import type {Project} from "./db";
import {duplicateColorNames} from "./color-sets";
import {confirmedColorResults} from "./recolor-collection";

/** 用户真实确认或独立上传的原色姿势图，不含补位图。 */
export function confirmedOriginalPoseImages(project:Project){
  const standalone=(project.assets.standaloneRecolorPoseImages||[]).filter(Boolean);
  return standalone.length?standalone:(project.confirmedPoseImages||[]).filter(Boolean);
}

/** 交付用的原色图：不足 3 张时，用已确认的换装图补上缺的那一张。 */
export function originalColorImages(project:Project){
  const images=confirmedOriginalPoseImages(project);
  const tryon=project.confirmedTryonImage;
  return images.length>0&&images.length<3&&tryon&&!images.includes(tryon)?[...images,tryon]:images;
}

export function finalPackageIssues(project:Project){
  const colors=project.targetColors||[];
  const poseCount=new Set(confirmedOriginalPoseImages(project)).size;
  const emptyColors=colors.filter(color=>!confirmedColorResults(color).some(Boolean));
  const staleColors=colors.filter(color=>color.status==="stale");
  return [
    !project.confirmedTryonImage&&"尚未确认换装结果",
    (poseCount<2||poseCount>3)&&"尚未确认两张或三张姿势图",
    colors.length===0&&"尚未建立任何颜色套装",
    emptyColors.length>0&&`${emptyColors.length} 款颜色还没有生成出可导出照片`,
    duplicateColorNames(colors).size>0&&"存在重复颜色名称",
    project.dependencyStatus&&project.dependencyStatus!=="current"&&"上游输入已经变化，当前结果需要重新生成或重新审核",
    staleColors.length>0&&`${staleColors.length} 套复色结果已过期`,
  ].filter(Boolean) as string[];
}

export function finalPackagePhotoCount(project:Project){
  const urls=[
    project.confirmedTryonImage,
    ...originalColorImages(project),
    ...(project.targetColors||[]).flatMap(confirmedColorResults),
    ...(project.confirmedRecolorImages||[]),
  ].filter(Boolean) as string[];
  return new Set(urls).size;
}
