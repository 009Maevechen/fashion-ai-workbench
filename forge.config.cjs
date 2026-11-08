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
    appBundleId:"com.ai-fashion-workbench.desktop",
    executableName:"ai-fashion-workbench",
    ...(process.env.ELECTRON_ZIP_DIR?{electronZipDir:process.env.ELECTRON_ZIP_DIR}:{}),
    // Keep the silver Electron atom icon used by the current production workbench.
    // Omitting a custom icon makes Electron Packager retain that native icon on macOS.
    extendInfo:{CFBundleDisplayName:"AI服装工作台",CFBundleName:"AI服装工作台"},
    win32metadata:{CompanyName:"AI Fashion Workbench",FileDescription:"AI服装图片生产工作台",InternalName:"AI Fashion Workbench",OriginalFilename:"ai-fashion-workbench.exe",ProductName:"AI服装工作台"},
    extraResource:["desktop-runtime","scripts/volcengine-seedream.py"],
    ignore:ignoreProjectArtifact,
  },
  rebuildConfig:{},
  makers:[{name:"@electron-forge/maker-squirrel",config:{name:"ai_fashion_workbench",authors:"AI Fashion Workbench",description:"AI服装图片生产工作台",setupExe:"AI服装工作台 Setup.exe",noMsi:true}},{name:"@electron-forge/maker-dmg",config:{name:"AI服装工作台",format:"ULFO"},platforms:["darwin"]}],
  plugins:[{name:"@electron-forge/plugin-auto-unpack-natives",config:{}}],
};
