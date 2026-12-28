import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import JSZip from "jszip";
import Module from "../../vendor/manifold/manifold.js";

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

test("physical 42 mm coupon geometry survives real STL and Bambu browser downloads", async ({page},testInfo) => {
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
  const key=model(w,reference.key.vertices,reference.key.triangles);
  const originalFly=model(w,reference.butterfly.vertices,reference.butterfly.triangles);
  const butterfly=centered(originalFly.rotate([180,0,0]));
  expect(diff(butterfly,originalFly)).toBeGreaterThan(1);
  const packedKeyName=Object.keys(stl.files).find(s=>s.endsWith("wall-key-print-2.stl"));
  const packedFlyName=Object.keys(stl.files).find(s=>s.endsWith("butterfly-print-1.stl"));
  expect(diff(centered(stlSolid(w,await stl.file(packedKeyName).async("uint8array"))),key)).toBeLessThan(.005);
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
