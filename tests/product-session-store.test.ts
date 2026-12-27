import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {EventEmitter} from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
const require=createRequire(import.meta.url);
const {createProductSessionStore}=require("../electron/product-session-store.cjs");
const systems=[{id:"main",origin:"https://main.example.test",partition:"persist:main"},{id:"backup",origin:"https://backup.example.test",partition:"persist:backup"}];
type Cookie={name:string;value:string;domain:string;path:string;expirationDate?:number};
class Cookies extends EventEmitter{
  values:Cookie[]=[];
  async get(){return structuredClone(this.values)}
  async set(value:Cookie){this.values.push(value)}
  async flushStore(){}
}
async function fixture(){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),"product-session-test-"));
  const key=crypto.randomBytes(32);
  const safeStorage={isEncryptionAvailable:()=>true,encryptString:(value:string)=>{
    const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv("aes-256-gcm",key,iv);
    return Buffer.concat([iv,cipher.update(value),cipher.final(),cipher.getAuthTag()]);
  },decryptString:(value:Buffer)=>{
    const cipher=crypto.createDecipheriv("aes-256-gcm",key,value.subarray(0,12));
    cipher.setAuthTag(value.subarray(-16));
    return Buffer.concat([cipher.update(value.subarray(12,-16)),cipher.final()]).toString();
  }};
  const sessions=()=>systems.map(()=>({cookies:new Cookies(),flushStorageData(){}}));
  const make=(items:ReturnType<typeof sessions>)=>createProductSessionStore({systems,safeStorage,directory:()=>directory,fromPartition:(partition:string)=>items[systems.findIndex(s=>s.partition===partition)]});
  return {directory,make,sessions};
}

test("重启后恢复会话 Cookie 和网页会话存储，两个网站互相隔离且磁盘不含明文令牌",async()=>{
  const f=await fixture(),first=f.sessions(),store=f.make(first);
  await store.ready(systems[0]);await store.ready(systems[1]);
  first[0].cookies.values=[{name:"auth",value:"session-token-main",domain:"main.example.test",path:"/"}];
  store.updateStorage(systems[0],[["token","storage-token-main"],["password","must-not-save"]]);
  store.updateStorage(systems[1],[["token","storage-token-backup"]]);
  await store.flush();
  const bytes=await fs.readFile(path.join(f.directory,"main.bin"));
  assert.equal(bytes.includes(Buffer.from("session-token-main")),false);
  assert.equal(bytes.includes(Buffer.from("storage-token-main")),false);
  assert.equal((await fs.stat(path.join(f.directory,"main.bin"))).mode&0o777,0o600);
  const second=f.sessions(),restarted=f.make(second);
  await restarted.ready(systems[0]);await restarted.ready(systems[1]);
  assert.equal(second[0].cookies.values[0].value,"session-token-main");
  assert.deepEqual(restarted.storage(systems[0]),[["token","storage-token-main"]]);
  assert.deepEqual(restarted.storage(systems[1]),[["token","storage-token-backup"]]);
  assert.equal(second[1].cookies.values.length,0);
});
test("退出登录的清空状态不会在下次启动复活",async()=>{
  const f=await fixture(),sessions=f.sessions(),store=f.make(sessions);
  await store.ready(systems[0]);
  store.updateStorage(systems[0],[["token","old-login"]]);await store.flush();
  store.updateStorage(systems[0],[]);sessions[0].cookies.values=[];await store.flush();
  const restarted=f.make(f.sessions());await restarted.ready(systems[0]);
  assert.deepEqual(restarted.storage(systems[0]),[]);
});
test("过期与其他域名 Cookie 不会恢复，现有 Cookie 优先于旧快照",async()=>{
  const f=await fixture(),first=f.sessions(),store=f.make(first);await store.ready(systems[0]);
  first[0].cookies.values=[{name:"expired",value:"old",domain:"main.example.test",path:"/",expirationDate:1},{name:"other",value:"wrong",domain:"other.test",path:"/"},{name:"auth",value:"old",domain:"main.example.test",path:"/"}];
  await store.flush();
  const second=f.sessions();second[0].cookies.values=[{name:"auth",value:"newer",domain:"main.example.test",path:"/"}];
  const restarted=f.make(second);await restarted.ready(systems[0]);
  assert.deepEqual(second[0].cookies.values.map(c=>c.value),["newer"]);
});
test("密文损坏时保留原记录并报告恢复失败",async()=>{
  const f=await fixture(),file=path.join(f.directory,"main.bin");await fs.writeFile(file,"corrupt");
  const store=f.make(f.sessions());await assert.rejects(store.ready(systems[0]),/无法解密/);
  assert.equal(await fs.readFile(file,"utf8"),"corrupt");
});
test("localStorage 与 sessionStorage 一并加密持久化并支持单站立即落盘",async()=>{
  const f=await fixture(),first=f.sessions(),store=f.make(first);
  await store.ready(systems[0]);
  assert.equal(store.hasSavedSession(systems[0]),false);
  store.updateStorage(systems[0],[["sessToken","s1"]]);
  store.updateLocalStorage(systems[0],[["jwtToken","l1"],["user_password","secret"]]);
  assert.equal(store.hasSavedSession(systems[0]),true);
  await store.flushSystem(systems[0]);
  const bytes=await fs.readFile(path.join(f.directory,"main.bin"));
  assert.equal(bytes.includes(Buffer.from("l1")),false);
  const restarted=f.make(f.sessions());
  await restarted.ready(systems[0]);
  assert.deepEqual(restarted.storage(systems[0]),[["sessToken","s1"]]);
  assert.deepEqual(restarted.localStorage(systems[0]),[["jwtToken","l1"]]);
  assert.equal(restarted.hasSavedSession(systems[0]),true);
});
