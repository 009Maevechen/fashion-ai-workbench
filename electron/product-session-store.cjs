/* eslint-disable @typescript-eslint/no-require-imports */
const fs=require("node:fs/promises");
const path=require("node:path");
const crypto=require("node:crypto");

function createProductSessionStore({systems,fromPartition,safeStorage,directory,onError=()=>{}}){
  const states=new Map();
  const file=system=>path.join(directory(),`${system.id}.bin`);
  const allowedCookie=(system,cookie)=>{
    const host=new URL(system.origin).hostname,domain=String(cookie.domain||"").replace(/^\./,"");
    return domain&&(host===domain||host.endsWith(`.${domain}`));
  };
  function persist(system,state){
    state.queue=state.queue.catch(()=>{}).then(async()=>{
      if(!safeStorage.isEncryptionAvailable())throw new Error("系统安全存储不可用，无法保存商品系统登录状态");
      const cookies=(await state.session.cookies.get({})).filter(cookie=>allowedCookie(system,cookie));
      state.cookieCount=cookies.length;
      const encrypted=safeStorage.encryptString(JSON.stringify({version:1,origin:system.origin,cookies,storage:state.storage,localStorage:state.localStorage}));
      await fs.mkdir(directory(),{recursive:true});
      const temporary=`${file(system)}.${crypto.randomUUID()}.tmp`;
      try{
        const handle=await fs.open(temporary,"wx",0o600);
        try{await handle.writeFile(encrypted);await handle.sync()}finally{await handle.close()}
        await fs.rename(temporary,file(system));
      }finally{await fs.unlink(temporary).catch(()=>{})}
      await state.session.cookies.flushStore();
      state.session.flushStorageData();
    });
    return state.queue;
  }
  function schedule(system,state){
    clearTimeout(state.timer);
    state.timer=setTimeout(()=>{state.timer=null;void persist(system,state).catch(()=>onError(system))},200);
    state.timer.unref?.();
  }
  function cleanStorage(entries){
    if(!Array.isArray(entries)||entries.length>200)return null;
    let size=0;
    const cleaned=[];
    for(const entry of entries){
      if(!Array.isArray(entry)||entry.length!==2||entry.some(value=>typeof value!=="string"))return null;
      size+=entry[0].length+entry[1].length;
      if(size>1024*1024)return null;
      if(!/password|passwd|pwd/i.test(entry[0]))cleaned.push(entry);
    }
    return cleaned;
  }
  async function initialize(system,state){
    let saved;
    try{saved=JSON.parse(safeStorage.decryptString(await fs.readFile(file(system))))}
    catch(error){if(error?.code!=="ENOENT")throw new Error("本机商品系统登录状态无法解密，请检查系统安全存储权限")}
    if(saved){
      if(saved.version!==1||saved.origin!==system.origin)throw new Error("商品系统登录记录不匹配");
      state.storage=cleanStorage(saved.storage)||[];
      state.localStorage=cleanStorage(saved.localStorage)||[];
      const existing=await state.session.cookies.get({});
      for(const cookie of saved.cookies||[]){
        if(!allowedCookie(system,cookie)||cookie.expirationDate&&cookie.expirationDate<=Date.now()/1000)continue;
        if(existing.some(item=>item.name===cookie.name&&item.domain===cookie.domain&&item.path===cookie.path))continue;
        const cookieUrl=new URL(system.origin);cookieUrl.pathname=cookie.path||"/";
        const details={url:cookieUrl.href,name:cookie.name,value:cookie.value,path:cookie.path||"/",secure:Boolean(cookie.secure),httpOnly:Boolean(cookie.httpOnly)};
        if(cookie.sameSite==="lax"||cookie.sameSite==="strict"||(cookie.sameSite==="no_restriction"&&cookie.secure))details.sameSite=cookie.sameSite;
        if(!cookie.hostOnly)details.domain=cookie.domain;
        if(cookie.expirationDate)details.expirationDate=cookie.expirationDate;
        try{await state.session.cookies.set(details)}catch{onError(system)}
      }
    }
    const currentCookies=(await state.session.cookies.get({})).filter(cookie=>allowedCookie(system,cookie));
    state.cookieCount=currentCookies.length;
    state.session.cookies.on("changed",(_event,cookie)=>{if(allowedCookie(system,cookie))schedule(system,state)});
  }
  function ready(system){
    if(!systems.includes(system))return Promise.reject(new Error("未授权的商品系统"));
    let state=states.get(system.id);
    if(!state){
      state={session:fromPartition(system.partition),storage:[],localStorage:[],cookieCount:0,queue:Promise.resolve(),timer:null};
      states.set(system.id,state);
      state.ready=initialize(system,state).catch(error=>{states.delete(system.id);throw error});
    }
    return state.ready;
  }
  return {
    ready,
    storage(system){return states.get(system.id)?.storage||[]},
    localStorage(system){return states.get(system.id)?.localStorage||[]},
    hasSavedSession(system){
      const state=states.get(system.id);
      if(!state)return false;
      return state.cookieCount>0||state.storage.length>0||state.localStorage.length>0;
    },
    updateStorage(system,entries){
      const state=states.get(system.id),cleaned=cleanStorage(entries);
      if(!state||!cleaned)return;
      state.storage=cleaned;schedule(system,state);
    },
    updateLocalStorage(system,entries){
      const state=states.get(system.id),cleaned=cleanStorage(entries);
      if(!state||!cleaned)return;
      state.localStorage=cleaned;schedule(system,state);
    },
    async flushSystem(system){
      const state=states.get(system.id);
      if(!state)return;
      await state.ready;
      clearTimeout(state.timer);
      state.timer=null;
      await persist(system,state);
    },
    async flush(){
      await Promise.all([...states.entries()].map(async([id,state])=>{
        await state.ready;
        clearTimeout(state.timer);
        state.timer=null;
        await persist(systems.find(system=>system.id===id),state);
      }));
    },
  };
}
module.exports={createProductSessionStore};
