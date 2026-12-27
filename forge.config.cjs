/* eslint-disable @typescript-eslint/no-require-imports */
const {execFileSync}=require("node:child_process");
const path=require("node:path");
const packageRoot=process.cwd().replace(/\\/g,"/");
const allowedApplicationRoots=new Set(["electron","package.json","release.json"]);
function ignoreProjectArtifact(filePath){
  const normalized=String(filePath).replace(/\\/g,"/");
  const relative=normalized.startsWith(`${packageRoot}/`)
    ? normalized.slice(packageRoot.length+1)
    : normalized.replace(/^\/+/,"");
  if(!relative)return false;
  const [topLevel]=relative.split("/");
  return !allowedApplicationRoots.has(topLevel);
}

module.exports={
  packagerConfig:{
    asar:true,
    appBundleId:"com.cross-border-visual-service-system.desktop",
    executableName:"跨境视觉服务系统",
    osxSign:{identity:"-",identityValidation:false,preAutoEntitlements:false,preEmbedProvisioningProfile:false,optionsForFile:()=>({timestamp:"none",entitlements:["com.apple.security.cs.allow-jit","com.apple.security.cs.disable-library-validation"]})},
    ...(process.env.ELECTRON_ZIP_DIR?{electronZipDir:process.env.ELECTRON_ZIP_DIR}:{}),
    // Keep the silver Electron atom icon used by the current production workbench.
    // Omitting a custom icon makes Electron Packager retain that native icon on macOS.
    extendInfo:{CFBundleDisplayName:"跨境视觉服务系统",CFBundleName:"跨境视觉服务系统"},
    win32metadata:{CompanyName:"Cross Border Visual Service System",FileDescription:"跨境视觉服务系统",InternalName:"Cross Border Visual Service System",OriginalFilename:"跨境视觉服务系统.exe",ProductName:"跨境视觉服务系统"},
    extraResource:["desktop-runtime","scripts/volcengine-seedream.py","scripts/dwpose-worker.cjs"],
    ignore:ignoreProjectArtifact,
  },
  // Finder can attach metadata when the finished bundle is moved into Documents.
  hooks:{postPackage:(_config,{platform,outputPaths})=>{
    if(platform!=="darwin")return;
    for(const outputPath of outputPaths){
      const app=path.join(outputPath,"跨境视觉服务系统.app");
      const attributes=execFileSync("xattr",[app],{encoding:"utf8"}).trim().split("\n");
      for(const attribute of ["com.apple.FinderInfo","com.apple.ResourceFork"]){
        if(attributes.includes(attribute))execFileSync("xattr",["-d",attribute,app]);
      }
      execFileSync("codesign",["--verify","--deep","--strict",app]);
    }
  }},
  rebuildConfig:{},
  makers:[{name:"@electron-forge/maker-squirrel",config:{name:"cross_border_visual_service_system",authors:"Cross Border Visual Service System",description:"跨境视觉服务系统",setupExe:"跨境视觉服务系统 Setup.exe",noMsi:true}},{name:"@electron-forge/maker-dmg",config:{name:"跨境视觉服务系统",format:"ULFO"},platforms:["darwin"]}],
  plugins:[{name:"@electron-forge/plugin-auto-unpack-natives",config:{}}],
};
