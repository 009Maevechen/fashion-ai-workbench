"use client";

import {createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes} from "react";
import {createPortal} from "react-dom";

export function Button({variant="secondary", loading=false, children, className="", disabled, ...props}:ButtonHTMLAttributes<HTMLButtonElement>&{variant?:"primary"|"secondary"|"danger"|"ghost";loading?:boolean}) {
  return <button type="button" {...props} className={`studio-button ${variant} ${className}`} disabled={disabled||loading} aria-busy={loading||undefined}>{loading&&<span className="studio-spinner" aria-hidden="true"/>}{children}</button>;
}

export function Input({error, className="", ...props}:InputHTMLAttributes<HTMLInputElement>&{error?:boolean}) {
  return <input {...props} className={`studio-input ${className}`} aria-invalid={error||props["aria-invalid"]}/>;
}
export function Select({error, className="", ...props}:SelectHTMLAttributes<HTMLSelectElement>&{error?:boolean}) {
  return <select {...props} className={`studio-input ${className}`} aria-invalid={error||props["aria-invalid"]}/>;
}

/** Shared focus scope for existing and new production dialogs. */
export function useDialogFocus(open:boolean, onClose:()=>void) {
  const ref=useRef<HTMLDivElement>(null), closeRef=useRef(onClose);
  closeRef.current=onClose;
  useEffect(()=>{
    if(!open)return;
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
    const element=ref.current;
    if(!element)return;
    const bodyOverflow=document.body.style.overflow;
    document.body.style.overflow="hidden";
    const focusable=()=>Array.from(element.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]')).filter(item=>item.getClientRects().length>0);
    (element.querySelector<HTMLElement>("[autofocus]")||focusable()[0]||element).focus();
    function key(event:KeyboardEvent){
      // Only the topmost dialog should handle the event.
      const dialogs=Array.from(document.querySelectorAll('[aria-modal="true"]'));
      const scope=element!.matches('[aria-modal="true"]')?element:element!.querySelector('[aria-modal="true"]');
      if(scope&&dialogs.at(-1)!==scope)return;
      if(event.key==="Escape"){event.preventDefault();event.stopPropagation();closeRef.current();return}
      if(event.key!=="Tab")return;
      const items=focusable(), first=items[0], last=items.at(-1);
      if(!first){event.preventDefault();element!.focus();return}
      if(event.shiftKey&&(document.activeElement===first||!element!.contains(document.activeElement))){event.preventDefault();last?.focus()}
      else if(!event.shiftKey&&(document.activeElement===last||!element!.contains(document.activeElement))){event.preventDefault();first.focus()}
    }
    element.addEventListener("keydown",key);
    return()=>{element.removeEventListener("keydown",key);document.body.style.overflow=bodyOverflow;if(previous?.isConnected)previous.focus()};
  },[open]);
  return ref;
}

export function Modal({open,title,children,onClose,kind="modal"}:{open:boolean;title:string;children:ReactNode;onClose:()=>void;kind?:"modal"|"drawer"}) {
  const id=useId(), ref=useDialogFocus(open,onClose);
  if(!open)return null;
  return createPortal(<div className={`studio-overlay ${kind}`} onMouseDown={event=>{if(event.target===event.currentTarget)onClose()}}>
    <div ref={ref} className={`studio-dialog ${kind}`} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}>
      <header className="studio-dialog-head"><h2 id={id}>{title}</h2><Button variant="ghost" onClick={onClose} aria-label={`关闭${title}`}>×</Button></header>{children}
    </div></div>,document.body);
}
export function Drawer(props:Omit<Parameters<typeof Modal>[0],"kind">){return <Modal {...props} kind="drawer"/>}

export function ConfirmDialog({open,title,description,confirmLabel="确认",busy=false,error,onClose,onConfirm}:{open:boolean;title:string;description:string;confirmLabel?:string;busy?:boolean;error?:string;onClose:()=>void;onConfirm:()=>void}) {
  return <Modal open={open} title={title} onClose={()=>{if(!busy)onClose()}}><p className="studio-dialog-description">{description}</p>{error&&<ErrorPanel message={error}/>}<footer className="studio-dialog-actions"><Button disabled={busy} onClick={onClose}>取消</Button><Button variant="danger" loading={busy} onClick={onConfirm}>{busy?"正在处理…":confirmLabel}</Button></footer></Modal>;
}

export function Tabs({label,items,value,onChange}:{label:string;items:{id:string;label:string;count?:number}[];value:string;onChange:(value:string)=>void}){
  return <div className="studio-tabs" role="group" aria-label={label}>{items.map((item,index)=><button key={item.id} type="button" aria-pressed={value===item.id} className={value===item.id?"active":""} onClick={()=>onChange(item.id)} onKeyDown={event=>{if(!["ArrowLeft","ArrowRight","Home","End"].includes(event.key))return;event.preventDefault();const next=event.key==="Home"?0:event.key==="End"?items.length-1:(index+(event.key==="ArrowRight"?1:-1)+items.length)%items.length;onChange(items[next].id);(event.currentTarget.parentElement?.children[next] as HTMLElement)?.focus()}}>{item.label}{item.count!==undefined&&<span>{item.count}</span>}</button>)}</div>;
}
export function Tooltip({text,children}:{text:string;children:ReactNode}){const id=useId();return <span className="studio-tooltip" aria-describedby={id}>{children}<span role="tooltip" id={id}>{text}</span></span>}

export function ProgressIndicator({label,value}:{label:string;value?:number}){
  return <div className="studio-progress" role="status"><span>{value===undefined&&<i className="studio-spinner" aria-hidden="true"/>}{label}</span>{value!==undefined&&<progress aria-label={label} max={100} value={Math.max(0,Math.min(100,value))}/>}</div>;
}
export function ErrorPanel({message,title="操作未完成",onRetry}:{message:string;title?:string;onRetry?:()=>void}){
  return <div className="studio-error" role="alert"><details open><summary>{title}</summary><p>{message}</p></details>{onRetry&&<Button onClick={onRetry}>重试</Button>}</div>;
}

type ToastMessage={id:number;message:string;tone:"success"|"error"|"info"};
const ToastContext=createContext<(message:string,tone?:ToastMessage["tone"])=>void>(()=>{});
export function useToast(){return useContext(ToastContext)}
export function ToastProvider({children}:{children:ReactNode}){
  const [items,setItems]=useState<ToastMessage[]>([]),sequence=useRef(0),timers=useRef<ReturnType<typeof setTimeout>[]>([]);
  const notify=useCallback((message:string,tone:ToastMessage["tone"]="success")=>{
    const id=++sequence.current;
    setItems(current=>[...current.slice(-2),{id,message,tone}]);
    timers.current.push(setTimeout(()=>setItems(current=>current.filter(item=>item.id!==id)),tone==="error"?10000:5000));
  },[]);
  useEffect(()=>()=>timers.current.forEach(clearTimeout),[]);
  return <ToastContext.Provider value={notify}>{children}<div className="studio-toasts" aria-live="polite" aria-atomic="false">{items.map(item=><div key={item.id} className={`studio-toast ${item.tone}`}><span>{item.message}</span><button type="button" aria-label="关闭通知" onClick={()=>setItems(current=>current.filter(value=>value.id!==item.id))}>×</button></div>)}</div></ToastContext.Provider>;
}
