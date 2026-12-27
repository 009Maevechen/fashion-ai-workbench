import fs from "node:fs/promises";
import path from "node:path";

const root=process.cwd(),source=path.join(root,".next","standalone"),target=path.join(root,"desktop-runtime");
const targetPlatform=(process.env.TARGET_PLATFORM||process.env.npm_config_target_platform||process.platform).trim();
const targetArch=(process.env.TARGET_ARCH||process.env.npm_config_target_arch||process.arch).trim();
const packageInfo=await readJson(path.join(root,"package.json"));
const release=await readJson(path.join(root,"release.json"));
if(packageInfo.version!==release.appVersion)throw new Error(`版本配置不一致：package.json=${packageInfo.version}，release.json=${release.appVersion}`);
// Next.js file tracing can pull previous desktop packages back into
// `.next/standalone` when application code scans the workspace. Copying those
// folders would recursively embed old runtimes/packages into every new App.
// Keep only the standalone server and its actual runtime dependencies.
const excludedStandaloneRoots=new Set(["desktop-runtime","out",".next-build","outputs","uploads","data","logs","temp",".venv"]);
// iCloud/Files On-Demand can leave conflict copies such as `lib 2` or
// `channel 2.js` inside generated node_modules. They are never part of a real
// package release and may block forever while macOS tries to hydrate them.
// Package only canonical dependency files; user data and source assets live
// outside this runtime directory and are not affected.
function isUnusedOnnxRuntimeBinary(segments){
  const ortIndex=segments.indexOf("onnxruntime-node");
  if(ortIndex===-1)return false;
  if(segments[ortIndex+1]!=="bin")return false;
  const napiSegment=segments[ortIndex+2];
  if(!napiSegment||!napiSegment.startsWith("napi-"))return false;
  const platformSegment=segments[ortIndex+3];
  if(platformSegment&&platformSegment!==targetPlatform)return true;
  const archSegment=segments[ortIndex+4];
  if(archSegment&&archSegment!==targetArch)return true;
  return false;
}
function includeCanonicalRuntimeFile(sourcePath){
  // CLI wrappers are not server dependencies. Node's copy operation can turn
  // their relative symlinks into absolute links back to the development tree,
  // which makes a macOS app bundle fail signature verification.
  const segments=path.relative(root,sourcePath).split(path.sep);
  if(segments.some(segment=>segment===".bin"||/ \d+(?:\.|$)/.test(segment)))return false;
  if(isUnusedOnnxRuntimeBinary(segments))return false;
  if(segments.includes("node_modules")){
    const baseName=segments[segments.length-1]||"";
    if(baseName.endsWith(".map")||baseName.endsWith(".d.ts")||baseName.endsWith(".d.mts")||baseName.endsWith(".d.cts"))return false;
  }
  return true;
}
function includeStandaloneRuntime(sourcePath){
  const relative=path.relative(source,sourcePath);
  if(!relative)return true;
  const [topLevel]=relative.split(path.sep);
  return !excludedStandaloneRoots.has(topLevel)&&includeCanonicalRuntimeFile(sourcePath);
}
const portfolioRoute=route=>route==="/"||route==="/work"||route.startsWith("/work/")||route==="/about"||route==="/contact";
const portfolioPageKey=key=>key==="/page"||key==="/work/page"||key.startsWith("/work/")||key==="/about/page"||key==="/contact/page";
async function readJson(file){return JSON.parse(await fs.readFile(file,"utf8"))}
async function writeJson(file,value){await fs.writeFile(file,`${JSON.stringify(value,null,2)}\n`)}
async function alignSharpRuntime(){
  // pnpm may expose a newer top-level @img package alongside sharp 0.33.x.
  // Next's file tracer can then copy the newer native binary into standalone,
  // producing a JS/native ABI mismatch (valid images fail with TypeError).
  const matchingImg=path.join(root,"node_modules","sharp","node_modules","@img");
  const runtimeImg=path.join(target,"node_modules","@img");
  await fs.access(matchingImg).catch(()=>{throw new Error("找不到与 sharp 匹配的原生图片运行库")});
  await fs.rm(runtimeImg,{recursive:true,force:true});
  await fs.cp(matchingImg,runtimeImg,{recursive:true});
}
async function copyRuntimePackage(packageName,copied=new Set()){
  if(copied.has(packageName))return;
  copied.add(packageName);
  const sourcePackage=path.join(root,"node_modules",...packageName.split("/"));
  const targetPackage=path.join(target,"node_modules",...packageName.split("/"));
  const manifest=await readJson(path.join(sourcePackage,"package.json")).catch(()=>{
    throw new Error(`找不到桌面图片运行依赖：${packageName}`);
  });
  await fs.mkdir(path.dirname(targetPackage),{recursive:true});
  await fs.rm(targetPackage,{recursive:true,force:true});
  await fs.cp(sourcePackage,targetPackage,{recursive:true,filter:includeCanonicalRuntimeFile});
  for(const dependencyName of Object.keys(manifest.dependencies||{})){
    await copyRuntimePackage(dependencyName,copied);
  }
}
async function ensureImageRuntimePackages(){
  const copied=new Set();
  for(const packageName of ["sharp","heic-convert","libheif-js","onnxruntime-node"]){
    await copyRuntimePackage(packageName,copied);
  }
}
async function ensureNextDynamicRuntime(){
  // Next 的 standalone 追踪不会包含所有运行时动态加载的内部模块。
  // 项目目录内测试时，Node 会向父目录借用完整的 next 包，掩盖这个问题；
  // 桌面安装后没有父级 node_modules，因此必须携带完整的 Next 运行包。
  const sourceNext=path.join(root,"node_modules","next");
  const targetNext=path.join(target,"node_modules","next");
  await fs.rm(targetNext,{recursive:true,force:true});
  await fs.cp(sourceNext,targetNext,{recursive:true,filter:includeCanonicalRuntimeFile});
}
async function ensureNextServerRuntime(){
  const sourceServer=path.join(root,".next","server");
  const targetServer=path.join(target,".next","server");
  const includeCurrentBuild=sourcePath=>{
    const relative=path.relative(sourceServer,sourcePath);
    return !relative.split(path.sep).some(segment=>/ 2(?:\.|$)/.test(segment));
  };
  await fs.cp(sourceServer,targetServer,{recursive:true,filter:includeCurrentBuild});
}
async function verifyImageRuntime(){
  const required=[
    path.join(target,"node_modules","sharp","package.json"),
    path.join(target,"node_modules","color","package.json"),
    path.join(target,"node_modules","detect-libc","package.json"),
    path.join(target,"node_modules","semver","package.json"),
    path.join(target,"node_modules","heic-convert","package.json"),
    path.join(target,"node_modules","heic-decode","package.json"),
    path.join(target,"node_modules","jpeg-js","package.json"),
    path.join(target,"node_modules","pngjs","package.json"),
    path.join(target,"node_modules","libheif-js","package.json"),
  ];
  for(const file of required)await fs.access(file).catch(()=>{throw new Error(`桌面运行目录缺少图片解码依赖：${path.relative(target,file)}`)});
}
async function prunePortfolio(){
  const next=path.join(target,".next"),server=path.join(next,"server"),app=path.join(server,"app");
  const appPathsFile=path.join(server,"app-paths-manifest.json"),appPaths=await readJson(appPathsFile);
  for(const key of Object.keys(appPaths))if(portfolioPageKey(key))delete appPaths[key];
  await writeJson(appPathsFile,appPaths);

  const routeMapFile=path.join(next,"app-path-routes-manifest.json"),routeMap=await readJson(routeMapFile);
  for(const [key,route] of Object.entries(routeMap))if(portfolioPageKey(key)||portfolioRoute(route))delete routeMap[key];
  await writeJson(routeMapFile,routeMap);

  const buildManifestFile=path.join(next,"app-build-manifest.json"),buildManifest=await readJson(buildManifestFile);
  const removedChunks=new Set(),keptChunks=new Set();
  for(const [key,chunks] of Object.entries(buildManifest.pages)){
    if(portfolioPageKey(key)){for(const chunk of chunks)removedChunks.add(chunk);delete buildManifest.pages[key]}
    else for(const chunk of chunks)keptChunks.add(chunk);
  }
  await writeJson(buildManifestFile,buildManifest);
  for(const chunk of removedChunks)if(!keptChunks.has(chunk))await fs.rm(path.join(next,chunk),{force:true});

  const routesFile=path.join(next,"routes-manifest.json"),routes=await readJson(routesFile);
  routes.staticRoutes=(routes.staticRoutes||[]).filter(item=>!portfolioRoute(item.page));
  routes.dynamicRoutes=(routes.dynamicRoutes||[]).filter(item=>!portfolioRoute(item.page));
  await writeJson(routesFile,routes);

  const prerenderFile=path.join(next,"prerender-manifest.json"),prerender=await readJson(prerenderFile);
  for(const key of Object.keys(prerender.routes||{}))if(portfolioRoute(key))delete prerender.routes[key];
  for(const key of Object.keys(prerender.dynamicRoutes||{}))if(portfolioRoute(key))delete prerender.dynamicRoutes[key];
  await writeJson(prerenderFile,prerender);

  await Promise.all([
    fs.rm(path.join(app,"work"),{recursive:true,force:true}),
    fs.rm(path.join(app,"about"),{recursive:true,force:true}),
    fs.rm(path.join(app,"contact"),{recursive:true,force:true}),
    fs.rm(path.join(target,"public","resume"),{recursive:true,force:true}),
    ...["page.js","page.js.nft.json","page_client-reference-manifest.js","index.html","index.meta","index.rsc","work.html","work.meta","work.rsc","about.html","about.meta","about.rsc","contact.html","contact.meta","contact.rsc"].map(file=>fs.rm(path.join(app,file),{force:true})),
  ]);
  if(Object.keys(appPaths).some(portfolioPageKey))throw new Error("桌面运行目录仍包含作品集路由");
  console.log("Portfolio routes removed from desktop runtime");
}
await fs.access(path.join(source,"server.js"));
await fs.rm(target,{recursive:true,force:true});
await fs.cp(source,target,{recursive:true,filter:includeStandaloneRuntime});
await ensureImageRuntimePackages();
await ensureNextDynamicRuntime();
await ensureNextServerRuntime();
await alignSharpRuntime();
await verifyImageRuntime();
await fs.mkdir(path.join(target,".next"),{recursive:true});
await fs.cp(path.join(root,".next","static"),path.join(target,".next","static"),{recursive:true});
try{await fs.cp(path.join(root,"public"),path.join(target,"public"),{recursive:true})}catch(error){if(error?.code!=="ENOENT")throw error}
await prunePortfolio();
const buildId=(await fs.readFile(path.join(target,".next","BUILD_ID"),"utf8")).trim();
await writeJson(path.join(target,"release.json"),{...release,buildId,preparedAt:new Date().toISOString()});
console.log(`Desktop runtime prepared at ${target}`);
