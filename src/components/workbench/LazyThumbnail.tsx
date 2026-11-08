"use client";
import {useEffect,useRef,useState,type ImgHTMLAttributes} from "react";

/** Does not assign img.src until the thumbnail is near the viewport. */
export default function LazyThumbnail({src,alt,...props}:ImgHTMLAttributes<HTMLImageElement> & {src:string;alt:string}){
  const ref=useRef<HTMLImageElement>(null),[visible,setVisible]=useState(false),[loaded,setLoaded]=useState(false),[failed,setFailed]=useState(false);
  useEffect(()=>{setLoaded(false);setFailed(false)},[src]);
  useEffect(()=>{
    const element=ref.current;if(!element)return;
    if(!("IntersectionObserver" in globalThis)){setVisible(true);return}
    const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){setVisible(true);observer.disconnect()}},{rootMargin:"240px 0px"});
    observer.observe(element);return()=>observer.disconnect();
  },[]);
  const {onLoad,onError,className="",...rest}=props;
  return <img ref={ref} src={visible?src:undefined} data-thumbnail-src={src} data-load-state={failed?"error":loaded?"loaded":"loading"} alt={failed?`${alt}（加载失败，可点击重试或查看大图）`:alt} loading="lazy" decoding="async" {...rest} className={`studio-thumbnail ${className}`} onLoad={event=>{setLoaded(true);onLoad?.(event)}} onError={event=>{setFailed(true);onError?.(event)}}/>;
}
