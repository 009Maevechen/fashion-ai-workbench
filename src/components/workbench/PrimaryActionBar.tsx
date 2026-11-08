"use client";
import {useEffect,useState,type ReactNode} from "react";
import {createPortal} from "react-dom";

export default function PrimaryActionBar({title,children}:{title:string;children:ReactNode}){
  const [target,setTarget]=useState<HTMLElement|null>(null);
  useEffect(()=>setTarget(document.getElementById("studio-production-actions")),[]);
  const content=<div className="studio-action-dock"><b>{title}</b><div className="generate-footer">{children}</div></div>;
  return target?createPortal(content,target):<div className="studio-action-placeholder"/>;
}
