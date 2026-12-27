import {NextResponse} from "next/server";
import sharp from "sharp";
import {getProject,updateProject} from "@/lib/db";
import {localImage,saveOutput} from "@/lib/ai/storage";
import {safeSegment} from "@/lib/ai/validators";
import {rotatedDimensions,rotateAndExtract} from "@/lib/image-limits";
import {detectAutoColorCropRegion,type NormalizedCropRegion} from "@/lib/auto-color-crop";
import {detectAutoStripeColorFromRegion} from "@/lib/auto-stripe-color";

async function extractAndSaveCrop(
  sku: string,
  colorId: string,
  input: Buffer,
  region: NormalizedCropRegion,
) {
  const {width,height}=await rotatedDimensions(input);
  const left=Math.max(0,Math.round(region.x*width));
  const top=Math.max(0,Math.round(region.y*height));
  const cropWidth=Math.min(width-left,Math.max(10,Math.round(region.width*width)));
  const cropHeight=Math.min(height-top,Math.max(10,Math.round(region.height*height)));
  const out=await rotateAndExtract(input,{left,top,width:cropWidth,height:cropHeight},95);
  return saveOutput(sku,"source/colors",`${safeSegment(colorId)}-${crypto.randomUUID()}.jpg`,out);
}

type RawDecoded = { data: Uint8Array; width: number; height: number; channels: number };

async function decodeForStripe(input: Buffer): Promise<RawDecoded> {
  const { data, info } = await sharp(input)
    .rotate()
    .resize({ width: 1200, height: 1200, fit: "inside", withoutEnlargement: true })
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

function buildStripePatch(
  existing: {
    trimPart?: string;
    trimColorName?: string;
    trimHex?: string;
    sampledStripe?: { source?: string; name: string; hex: string; regions: string[] };
    colorRegions?: Array<{ part: string; colorName: string; hex?: string; confidence?: number }>;
  },
  detected?: { name: string; hex: string; regions: string[]; sampleCount: number },
) {
  if (!detected || (existing.sampledStripe && existing.sampledStripe.source !== "automatic")) return {};
  const nextRegions = existing.colorRegions?.length
    ? existing.colorRegions.map((region) =>
        /条纹|stripe|包边|trim/i.test(region.part)
          ? { ...region, colorName: detected.name, hex: detected.hex }
          : region,
      )
    : undefined;
  return {
    trimColorName: detected.name,
    trimHex: detected.hex,
    trimPart: existing.trimPart || "条纹",
    ...(nextRegions ? { colorRegions: nextRegions } : {}),
  };
}

export async function POST(request:Request,{params}:{params:Promise<{id:string}>}){
  try{
    const id=(await params).id;
    const body=await request.json() as {
      colorId?:string;
      region?:NormalizedCropRegion;
      auto?:boolean;
      autoAll?:boolean;
      force?:boolean;
    };
    const project=await getProject(id);
    if(!project)throw new Error("项目不存在");
    const targetColors=project.targetColors||[];
    const sharedReference=project.assets.colorReferenceCropImage||project.assets.colorReferenceImage||project.assets.garmentImage;

    // 批量自动框选全部色款 + 自动精准识别每款条纹色
    if(body.autoAll){
      if(!targetColors.length)throw new Error("当前没有可框选的颜色款");
      const allCandidates=targetColors.map(c=>({
        id:c.id,
        name:c.name,
        hex:c.userConfirmedHex||c.hex||c.baseHex||"#808080",
      }));
      const imageCache=new Map<string,Buffer>();
      const rawCache=new Map<string,RawDecoded>();
      const loadRef=async(refPath:string)=>{
        const cached=imageCache.get(refPath);
        if(cached)return cached;
        const buf=await localImage(refPath);
        imageCache.set(refPath,buf);
        return buf;
      };
      const loadRaw=async(refPath:string,buf:Buffer)=>{
        const cached=rawCache.get(refPath);
        if(cached)return cached;
        const decoded=await decodeForStripe(buf);
        rawCache.set(refPath,decoded);
        return decoded;
      };
      const updated=[];
      const results:Array<{colorId:string;url:string;region:NormalizedCropRegion;sampledHex:string;stripe?:{name:string;hex:string}}>=[];
      for(const item of targetColors){
        const primaryRef=(item.referenceImages||[]).find(img=>img.isPrimary)||(item.referenceImages||[])[0];
        const refPath=primaryRef?.path||sharedReference;
        if(!refPath){
          updated.push(item);
          continue;
        }
        const input=await loadRef(refPath);
        const bodyHex=item.userConfirmedHex||item.hex||item.baseHex||"#808080";
        let region=item.cropRegion;
        let url=item.cropImage;
        let sampledHex=bodyHex;
        if(body.force||!url||!region){
          const candidates=primaryRef?.path
            ? [{id:item.id,name:item.name,hex:bodyHex}]
            : allCandidates;
          const detected=await detectAutoColorCropRegion(
            input,
            {id:item.id,name:item.name,hex:bodyHex},
            candidates,
          );
          region=detected.region;
          sampledHex=detected.sampledHex;
          url=await extractAndSaveCrop(project.sku,item.id,input,region);
        }
        const decoded=await loadRaw(refPath,input);
        const stripe=detectAutoStripeColorFromRegion(decoded,region,sampledHex);
        const stripePatch=buildStripePatch(item,stripe);
        results.push({
          colorId:item.id,
          url,
          region,
          sampledHex,
          ...(stripe?{stripe:{name:stripe.name,hex:stripe.hex}}:{}),
        });
        updated.push({
          ...item,
          ...stripePatch,
          cropImage:url,
          cropRegion:region,
          status:"ready" as const,
          manualReviewConfirmed:true,
          designNeedsReview:false,
        });
      }
      await updateProject(id,{targetColors:updated});
      return NextResponse.json({autoAll:true,count:results.length,results,colors:updated});
    }

    const {colorId}=body;
    if(!colorId)throw new Error("缺少颜色款标识");
    // 优先使用该颜色款独立上传的参考图（主参考图优先），其次使用已框选的多色挂拍图，最后回退到原参考图/主图。
    const color=targetColors.find(item=>item.id===colorId);
    if(!color)throw new Error("颜色款不存在");
    const primaryRef=(color.referenceImages||[]).find(img=>img.isPrimary)||(color.referenceImages||[])[0];
    const reference=primaryRef?.path||sharedReference;
    if(!reference)throw new Error("请先上传该颜色款的参考图或产品主图");
    const input=await localImage(reference);

    const bodyHex=color.userConfirmedHex||color.hex||color.baseHex||"#808080";
    let region=body.region;
    let sampledHex:string|undefined;
    if(body.auto||!region){
      const candidates=primaryRef?.path
        ? [{id:color.id,name:color.name,hex:bodyHex}]
        : targetColors.map(c=>({
            id:c.id,
            name:c.name,
            hex:c.userConfirmedHex||c.hex||c.baseHex||"#808080",
          }));
      const detected=await detectAutoColorCropRegion(
        input,
        {id:color.id,name:color.name,hex:bodyHex},
        candidates,
      );
      region=detected.region;
      sampledHex=detected.sampledHex;
    }

    if(region.width<0.05||region.height<0.08||region.width*region.height<0.008){
      throw new Error("请完整框选该颜色款的整件服装，不能只框颜色小块");
    }
    if(region.x<0||region.y<0||region.x+region.width>1.001||region.y+region.height>1.001){
      throw new Error("颜色款框选区域越界，请重新框选");
    }
    const url=await extractAndSaveCrop(project.sku,colorId,input,region);
    const decoded=await decodeForStripe(input);
    const stripe=detectAutoStripeColorFromRegion(decoded,region,sampledHex||bodyHex);
    const stripePatch=buildStripePatch(color,stripe);
    const colors=targetColors.map(item=>item.id===colorId?{
      ...item,
      ...stripePatch,
      cropImage:url,
      cropRegion:region,
      status:"ready" as const,
      manualReviewConfirmed:true,
      designNeedsReview:false,
    }:item);
    await updateProject(id,{targetColors:colors});
    return NextResponse.json({
      url,
      region,
      sampledHex,
      stripe:stripe?{name:stripe.name,hex:stripe.hex}:undefined,
      auto:Boolean(body.auto),
    });
  }catch(error){
    return NextResponse.json({error:error instanceof Error?error.message:"裁剪失败"},{status:400});
  }
}
