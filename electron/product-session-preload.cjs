/* eslint-disable @typescript-eslint/no-require-imports */
const {ipcRenderer}=require("electron");

// The main process verifies the exact window, main frame and origin for every message.
if(window.top===window&&location.protocol==="https:"){
  const readEntries=store=>{
    try{return Object.keys(store).map(key=>[key,store.getItem(key)]).filter(([,value])=>typeof value==="string")}
    catch{return []}
  };
  try{
    const saved=ipcRenderer.sendSync("product-session:restore");
    const sessionEntries=Array.isArray(saved)?saved:Array.isArray(saved?.sessionStorage)?saved.sessionStorage:[];
    const localEntries=Array.isArray(saved?.localStorage)?saved.localStorage:[];
    for(const [key,value] of sessionEntries){
      if(sessionStorage.getItem(key)===null)sessionStorage.setItem(key,value);
    }
    for(const [key,value] of localEntries){
      if(localStorage.getItem(key)===null)localStorage.setItem(key,value);
    }
  }catch{/* The site can still display its normal sign-in page. */}
  let previous="";
  const save=()=>{
    try{
      const sessionEntries=readEntries(sessionStorage);
      const localEntries=readEntries(localStorage);
      const payload={sessionStorage:sessionEntries,localStorage:localEntries};
      const serialized=JSON.stringify(payload);
      if(serialized===previous)return;
      previous=serialized;
      ipcRenderer.send("product-session:save",payload);
    }catch{/* Main process persistence errors are logged without session contents. */}
  };
  window.addEventListener("pagehide",save);
  window.addEventListener("DOMContentLoaded",save);
  window.addEventListener("hashchange",save);
  setInterval(save,1000);
}
