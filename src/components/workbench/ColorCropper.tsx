"use client";
import {useEffect,useRef,useState} from "react";
export type CropRegion={x:number;y:number;width:number;height:number};
export default function ColorCropper({src,region,onChange,label="参考图"}:{src:string;region?:CropRegion;onChange:(r:CropRegion)=>void;label?:string}){
  const ref=useRef<HTMLDivElement>(null);
  const imageRef=useRef<HTMLImageElement>(null);
  const [start,setStart]=useState<{x:number;y:number}|null>(null);
  const [draft,setDraft]=useState<CropRegion|undefined>(region);

  useEffect(()=>{
    setDraft(region);
  },[region]);

  function point(e:React.PointerEvent){
    const b=imageRef.current!.getBoundingClientRect();
    return{
      x:Math.max(0,Math.min(1,(e.clientX-b.left)/b.width)),
      y:Math.max(0,Math.min(1,(e.clientY-b.top)/b.height)),
    };
  }

  return (
    <div
      ref={ref}
      className="cropper"
      onPointerDown={e=>{
        e.currentTarget.setPointerCapture(e.pointerId);
        setStart(point(e));
      }}
      onPointerMove={e=>{
        if(!start)return;
        const p=point(e);
        const r={
          x:Math.min(start.x,p.x),
          y:Math.min(start.y,p.y),
          width:Math.abs(p.x-start.x),
          height:Math.abs(p.y-start.y),
        };
        setDraft(r);
      }}
      onPointerUp={()=>{
        if(draft?.width&&draft.height)onChange(draft);
        setStart(null);
      }}
    >
      <img ref={imageRef} src={src} alt={label} draggable={false}/>
      {draft&&(
        <span
          className="crop-box"
          style={{
            left:`${draft.x*100}%`,
            top:`${draft.y*100}%`,
            width:`${draft.width*100}%`,
            height:`${draft.height*100}%`,
          }}
        />
      )}
    </div>
  );
}
