"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const entry = path.resolve(__dirname, "../src/main.js");
const req = require("node:module").createRequire(entry);
const handlers = {};
const electron = {
  app: {on(){}, whenReady: () => new Promise(() => {})},
  BrowserWindow: {fromWebContents: () => ({isDestroyed: () => true})},
  ipcMain: {handle(name, handler) {handlers[name] = handler;}}
};
let finish, starts = 0, installs = 0, removals = 0;
const native = {
  probe: () => ({components:{emulator:true,systemImage:true},virtualization:{available:true},avd:{exists:false}}),
  getMode: () => "phone",
  createAvd: () => new Promise(resolve => {finish = resolve;}),
  stopEmulator: async () => ({ok:true}),
  startEmulator: () => {starts++; return {ok:false};},
  sendInput: async (kind, key) => ({ok:true,kind,key}),
  installAndLaunch: async () => {installs++;},
  PATHS:{},isEmulatorRunning:()=>false,imageDir:()=>__dirname,
  avdsUsingImage:()=>["OtherAVD"],avdNames:()=>["phonebox"],
  runAsync:()=>{removals++;}
};
const ctx = {require:k=>k==="fs"?{...fs,rmSync:()=>{throw Error("unexpected delete")}}:k==="electron"?electron:k==="./native"?native:req(k),
  console,process,Buffer,setTimeout,clearTimeout,setInterval,clearInterval,__dirname:path.dirname(entry)};
vm.runInNewContext(fs.readFileSync(entry,"utf8"),ctx);
const evt = {sender:{getURL:()=>"file:///test/index.html",isDestroyed:()=>false}};
const call = (k,...a)=>handlers[k](evt,...a);

(async()=>{
  assert.equal((await call("native-input","key",19)).key,19);
  assert.equal((await call("native-input","tap",1)).ok,false);
  const boot = call("native-start");
  await call("native-stop");
  finish({ok:true});
  assert.equal((await boot).cancelled,true);
  assert.equal(starts,0);
  assert.equal((await call("native-remove-image")).ok,false);
  assert.equal(removals,0);
  assert.notEqual(ctx.storageKeyFor({fileName:"甲.hap"}),ctx.storageKeyFor({fileName:"乙.hap"}));
  const zip = {names:["assets/www/style.css"],read:async()=>Buffer.from("ok")};
  assert.equal((await req("./apk").inspectApk(entry,zip)).hasWebAssets,false);
  const server = ctx.makeServer(()=>({zip,root:"assets/www",entryHtml:"index.html"}));
  zip.names.push("assets/www/index.html");
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  try {
    const url = "http://127.0.0.1:"+server.address().port;
    assert.equal((await fetch(url+"/route")).status,200);
    assert.equal((await fetch(url+"/missing.js")).status,404);
  } finally {server.close();}
  const y=req("yauzl"), open=y.open;
  let opened=0,closed=0;
  y.open=(p,o,cb)=>open(p,o,(err,z)=>{
    if(z){opened++;z.once("close",()=>closed++);}
    cb(err,z);
  });
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"phonebox-check-"));
  try {
    for(const suffix of ["ipa","hap","apk"]){
      const f=path.join(dir,"sample."+suffix);
      fs.writeFileSync(f,Buffer.concat([Buffer.from("504b0506","hex"),Buffer.alloc(18)]));
      const s=await call("session-open",f);
      assert.ok(s.id,s.msg);
      if(suffix==="apk"){
        assert.equal((await call("native-install-launch",f,"wrong-id",2)).ok,false);
        assert.equal(installs,0);
      }
      await call("session-close",s.id);
      fs.unlinkSync(f);
    }
    for(let i=0;i<50 && closed<opened;i++) await new Promise(r=>setTimeout(r,10));
    assert.equal(opened,3);
    assert.equal(closed,3);
  } finally {y.open=open; fs.rmdirSync(dir);}
  console.log("PASS regression.test.js");
})().catch(e=>{console.error(e);process.exit(1);});
