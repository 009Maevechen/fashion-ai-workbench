import fs from "node:fs/promises";
import path from "node:path";

const desktop=path.join(process.env.HOME||"","Desktop");
const archive=path.join(desktop,"跨境视觉服务系统-历史版本（请勿直接运行）");
const entries=[
  ["跨境视觉服务系统-旧版备份-20260923.app","V001_20260923_旧版备份.app"],
  ["跨境视觉服务系统-火山适配前备份-20261001.app","V002_20261001_火山适配前备份.app"],
  ["跨境视觉服务系统-火山下载修复前-20261001.app","V003_20261001_火山下载修复前.app"],
  ["跨境视觉服务系统-gpt-image切换前-20261001.app","V004_20261001_gpt-image切换前.app"],
  ["跨境视觉服务系统-稳定恢复副本-20261001.app","V004_20261001_稳定恢复_重复副本.app"],
  ["跨境视觉服务系统-损坏构建-20261001.app","V005_20261001_损坏构建.app"],
  ["跨境视觉服务系统-细节锁修复前-20261001.app","V006_20261001_细节锁修复前.app"],
  ["跨境视觉服务系统-火山换装修复前-20261001.app","V007_20261001_火山换装修复前.app"],
  ["跨境视觉服务系统-关闭火山水印前-20261001.app","V008_20261001_关闭火山水印前.app"],
  ["跨境视觉服务系统-连接修复前-20261002.app","V009_20261002_连接修复前.app"],
  ["跨境视觉服务系统-姿势严格复刻前-20261002.app","V010_20261002_姿势严格复刻前.app"],
  ["跨境视觉服务系统-姿势锁定无镜头版-20261002.app","V011_20261002_姿势锁定无镜头版.app"],
  ["跨境视觉服务系统-版本锁定前-20261002.app","V012_20261002_版本锁定前.app"],
  ["跨境视觉服务系统-姿势替换修复前-20261002.app","V013_20261002_姿势替换修复前.app"],
  ["跨境视觉服务系统-多部位配色识别前-20261002.app","V014_20261002_多部位配色识别前.app"],
  ["跨境视觉服务系统-严格细节复刻前-20261002.app","V015_20261002_严格细节复刻前.app"],
  ["跨境视觉服务系统-复色独立档案前-20261002.app","V016_20261002_复色独立档案前.app"],
  ["跨境视觉服务系统-酒红波点识别修复前-20261002.app","V017_20261002_酒红波点识别修复前.app"],
  ["跨境视觉服务系统-SDK断连修复前-20261003.app","V018_20261003_SDK断连修复前.app"],
  ["跨境视觉服务系统-复色重试修复前-20261003.app","V019_20261003_复色重试修复前.app"],
  ["跨境视觉服务系统-姿势颜色锁定前-20261003.app","V020_20261003_姿势颜色锁定前.app"],
  ["跨境视觉服务系统-结果查看修复前-20261004.app","V021_20261004_结果查看修复前.app"],
  ["跨境视觉服务系统-结果查看中间版-20261004.app","V022_20261004_结果查看中间版.app"],
  ["跨境视觉服务系统-确认按钮修复前-20261006.app","V023_20261006_确认按钮修复前.app"],
  ["跨境视觉服务系统-批量确认前-20261006.app","V024_20261006_批量确认前.app"],
  ["跨境视觉服务系统-原色交付修复前-20261006.app","V025_20261006_原色交付修复前.app"],
  ["跨境视觉服务系统-工作流恢复修复前-20261006.app","V026_20261006_工作流恢复修复前.app"],
];

if(!desktop||desktop==="Desktop")throw new Error("无法确认桌面位置");
await fs.mkdir(archive,{recursive:true});
for(const [sourceName,targetName] of entries){
  const source=path.join(desktop,sourceName),target=path.join(archive,targetName);
  try{await fs.access(source)}catch{continue}
  try{await fs.access(target);throw new Error(`归档目标已存在：${targetName}`)}catch(error){if(error?.code!=="ENOENT")throw error}
  await fs.rename(source,target);
  console.log(`已归档 ${sourceName} -> ${targetName}`);
}
await fs.copyFile(path.join(process.cwd(),"docs","工作台版本清单.md"),path.join(archive,"版本清单与使用说明.md"));
console.log(`历史版本已整理到 ${archive}`);
