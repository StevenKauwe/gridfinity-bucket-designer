import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import JSZip from "jszip";
import Module from "../../vendor/manifold/manifold.js";
import { wallKey } from "../../src/geometry.js";

const root = new URL("../fixtures/approved-joins/", import.meta.url);
const file = async (name) => readFile(new URL(name, root));
const centered = (s) => {
  const {min,max}=s.boundingBox();
  return s.translate([-(min[0]+max[0])/2,-(min[1]+max[1])/2,-min[2]]);
};
const diff=(a,b)=>a.subtract(b).volume()+b.subtract(a).volume();
const model=(w,v,t)=>new w.Manifold(new w.Mesh({numProp:3,vertProperties:new Float32Array(v),triVerts:new Uint32Array(t)}));
function stlSolid(w,bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), ids=new Map(), verts=[], tris=[];
  for(let i=0;i<view.getUint32(80,true);i++) {
    const tri=[0,1,2].map(j=>{
      const p=[0,4,8].map(k=>view.getFloat32(96+i*50+j*12+k,true)),id=p.join();
      if(!ids.has(id)){ids.set(id,verts.length/3);verts.push(...p);}
      return ids.get(id);
    });
    if(new Set(tri).size===3)tris.push(...tri);
  }
  return model(w,verts,tris);
}

function triangleSolid(w,positions){
  const vertices=[],ids=new Map(),triangles=[];
  for(let i=0;i<positions.length;i+=9){
    const row=[0,3,6].map(j=>{
      const p=positions.slice(i+j,i+j+3),key=p.join();
      if(!ids.has(key)){ids.set(key,vertices.length/3);vertices.push(...p);}
      return ids.get(key);
    });
    if(new Set(row).size===3)triangles.push(...row);
  }
  return model(w,vertices,triangles);
}
async function previewWalls(page){
  return page.evaluate(async()=>{
    const p=JSON.parse(localStorage.getItem("gridfinity-v2"));
    const engine=await import(new URL("src/engine.js",location.href).href);
    const pieces=await engine.previewBin(p.buckets[0],p);
    return pieces.filter(k=>k.kind==="wall").map(k=>Array.from(k.positions));
  });
}
function comparePreview(w,positions,key,faceDown){
  const installed=triangleSolid(w,positions);
  // This specimen cuts along X; its opposing rails are installed 180 degrees
  // apart. Recover either local frame before applying the same print pose.
  const volume=Math.min(...[0,180].map(angle=>{
    const local=installed.rotate([0,0,angle]).rotate([-90,0,0]);
    return diff(centered(faceDown?local.rotate([180,0,0]):local),key);
  }));
  expect(volume).toBeLessThan(.015);
}

test("physical 42 mm mating groove survives real preview, STL and Bambu downloads", async ({page},testInfo) => {
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  await page.goto("/");
  await page.locator("#file").setInputFiles({ name:"join-test.json",mimeType:"application/json",buffer:await file("seam.json") });
  await page.locator('[data-act="pick"][data-id="bin-6"]:visible').click();
  await expect(page.locator(".join")).toContainText("single-tooth wall keys flex");
  const save=async(act,path)=>{
    const [d]=await Promise.all([page.waitForEvent("download"),page.locator(act).click()]);
    await d.saveAs(testInfo.outputPath(path));
    return readFile(await d.path());
  };
  const stl=await JSZip.loadAsync(await save('[data-act="stl"]',"approved-browser-stl.zip"),{checkCRC32:true});
  const archive=await JSZip.loadAsync(await save('[data-act="bambu"]',"approved-browser.3mf"),{checkCRC32:true});
  const reference=JSON.parse(await file("physical-meshes.json")),w=await Module();w.setup();
  const looseReference=JSON.parse(await file("loose-wall-key-12.json"));
  const priorReference=JSON.parse(await file("loose-wall-key-08.json"));
  const coupon=model(w,looseReference.vertices,looseReference.triangles);
  const prior=model(w,priorReference.vertices,priorReference.triangles);
  const original=model(w,reference.key.vertices,reference.key.triangles);
  const mating=w.Manifold.cube([14.8,40,5]).translate([-7.4,-20,-1]);
  const originalFly=model(w,reference.butterfly.vertices,reference.butterfly.triangles);
  const butterfly=centered(originalFly.rotate([180,0,0]));
  expect(diff(butterfly,originalFly)).toBeGreaterThan(1);
  const packedKeyName=Object.keys(stl.files).find(s=>s.endsWith("wall-key-print-2.stl"));
  const packedFlyName=Object.keys(stl.files).find(s=>s.endsWith("butterfly-print-1.stl"));
  const key=centered(stlSolid(w,await stl.file(packedKeyName).async("uint8array")));
  expect(diff(key.intersect(mating),coupon.intersect(mating))).toBeLessThan(.005);
  expect(diff(key.intersect(mating),original.intersect(mating))).toBeGreaterThan(1);
  expect(diff(key.intersect(mating),prior.intersect(mating))).toBeGreaterThan(2);
  const preview=await previewWalls(page);
  expect(preview).toHaveLength(2);
  for(const positions of preview)comparePreview(w,positions,key,true);
  expect(diff(centered(stlSolid(w,await stl.file(packedFlyName).async("uint8array"))),butterfly)).toBeLessThan(.005);
  const settings=await archive.file("Metadata/model_settings.config").async("string");
  const doc=await archive.file("3D/3dmodel.model").async("string");
  let keyCount=0,flyCount=0;
  for(const m of settings.matchAll(/<object id="\d+"><metadata key="name" value="([^"]+)"\/>.*?<part id="(\d+)"[^>]*>.*?<\/object>/g)){
    const [,name,id]=m;
    if(!name.includes("wall key")&&!name.includes("butterfly"))continue;
    const s=doc.match(new RegExp('<object id="'+id+'" type="model">(<mesh>.*?</mesh>)</object>'))[1];
    const v=[...s.matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"\/>/g)].flatMap(a=>a.slice(1).map(Number));
    const t=[...s.matchAll(/<triangle v1="([^"]+)" v2="([^"]+)" v3="([^"]+)"\/>/g)].flatMap(a=>a.slice(1).map(Number));
    if(name.includes("wall key")){
      keyCount++;expect(m[0]).toContain('key="enable_support" value="1"');
      expect(diff(model(w,v,t),key)).toBeLessThan(.005);
    }else{
      flyCount++;expect(m[0]).not.toContain('key="enable_support"');
      expect(diff(model(w,v,t),butterfly)).toBeLessThan(.005);
    }
  }
  expect([keyCount,flyCount]).toEqual([2,1]);
  expect(errors).toEqual([]);
});


test("short slide fallback stays at .06 in preview and both browser exports", async({page})=>{
  await page.goto("/");
  const p=JSON.parse(await file("seam.json"));p.buckets[0].height_mm=21;
  await page.locator("#file").setInputFiles({name:"short.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(p))});
  await page.locator('[data-act="pick"][data-id="bin-6"]:visible').click();
  const save=async(action)=>{
    const [d]=await Promise.all([page.waitForEvent("download"),page.locator('[data-act="'+action+'"]').click()]);
    return readFile(await d.path());
  };
  const w=await Module();w.setup();
  const expected=centered(wallKey(w,{height:21,lip:true,lock:"slide"},.06));
  const wrong=centered(wallKey(w,{height:21,lip:true,lock:"slide"},.08));
  expect(diff(expected,wrong)).toBeGreaterThan(.1);
  const stl=await JSZip.loadAsync(await save("stl"),{checkCRC32:true});
  const name=Object.keys(stl.files).find(s=>s.endsWith("wall-slide-key-print-2.stl"));expect(name).toBeTruthy();
  const key=centered(stlSolid(w,await stl.file(name).async("uint8array")));
  expect(diff(key,expected)).toBeLessThan(.005);
  const walls=await previewWalls(page);expect(walls).toHaveLength(2);
  for(const positions of walls)comparePreview(w,positions,key,false);
  const archive=await JSZip.loadAsync(await save("bambu"),{checkCRC32:true});
  const settings=await archive.file("Metadata/model_settings.config").async("string");
  const doc=await archive.file("3D/3dmodel.model").async("string");
  let count=0;
  for(const m of settings.matchAll(/<object id="\d+"><metadata key="name" value="([^"]+)"\/>.*?<part id="(\d+)"[^>]*>.*?<\/object>/g)){
    const [,name,id]=m;
    if(!name.includes("wall slide key"))continue;
    count++;expect(m[0]).not.toContain('key="enable_support"');
    const s=doc.match(new RegExp('<object id="'+id+'" type="model">(<mesh>.*?</mesh>)</object>'))[1];
    const v=[...s.matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"\/>/g)].flatMap(a=>a.slice(1).map(Number));
    const t=[...s.matchAll(/<triangle v1="([^"]+)" v2="([^"]+)" v3="([^"]+)"\/>/g)].flatMap(a=>a.slice(1).map(Number));
    expect(diff(centered(model(w,v,t)),key)).toBeLessThan(.005);
  }
  expect(count).toBe(2);
});
