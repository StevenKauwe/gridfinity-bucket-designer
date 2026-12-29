import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import JSZip from "jszip";
import Module from "../../vendor/manifold/manifold.js";
import { LIP_H } from "../../src/geometry.js";

function mesh(wasm, v, t) {
  const m = new wasm.Mesh({ numProp: 3, vertProperties: new Float32Array(v), triVerts: new Uint32Array(t) });
  m.merge();
  const s = new wasm.Manifold(m);
  expect(s.status()).toBe("NoError");
  return s;
}
function readSTL(wasm, bytes) {
  const points=[], triangles=[], ids=new Map(), d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  expect(bytes.byteLength).toBe(84+50*d.getUint32(80,true));
  for(let i=0;i<d.getUint32(80,true);i++){
    const row=[0,1,2].map(j=>{
      const p=[0,4,8].map(k=>d.getFloat32(96+50*i+12*j+k,true)),key=p.join();
      if(!ids.has(key)){ids.set(key,points.length/3);points.push(...p);}
      return ids.get(key);
    });
    if(new Set(row).size===3)triangles.push(...row);
  }
  return mesh(wasm,points,triangles);
}
function read3MF(wasm, xml) {
  const meshes=[...xml.matchAll(/<mesh>.*?<\/mesh>/g)];expect(meshes).toHaveLength(1);
  const v=[...meshes[0][0].matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"\/>/g)].flatMap(a=>a.slice(1).map(Number));
  const t=[...meshes[0][0].matchAll(/<triangle v1="([^"]+)" v2="([^"]+)" v3="([^"]+)"\/>/g)].flatMap(a=>a.slice(1).map(Number));
  return mesh(wasm,v,t);
}

test("extended drawer edges stack in the actual STL and Bambu exports", async ({page},testInfo)=>{
  const wasm=await Module();wasm.setup();
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  for(const [label,w,d] of [["wide",62,42],["deep",42,62],["corner",62,62],["narrow",44,44]]){
    await page.goto("/");
    await page.locator("#file").setInputFiles({name:label+".json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({
      name:label,drawer:{width_mm:w,depth_mm:d,height_mm:80},buckets:[{id:"bin-1",name:label,base_cells:{x:0,y:0,w:1,d:1},body_mm:{x:.1,y:.1,w:w-.2,d:d-.2},height_mm:42}]
    }))});
    await page.locator('[data-act="pick"][data-id="bin-1"]:visible').click();
    const saved=async(action,ext)=>{
      const [d]=await Promise.all([page.waitForEvent("download"),page.locator('[data-act="'+action+'"]').click()]);
      await d.saveAs(testInfo.outputPath(label+"."+ext));return readFile(await d.path());
    };
    const stl=readSTL(wasm,await saved("stl","stl"));
    const zip=await JSZip.loadAsync(await saved("bambu","3mf"),{checkCRC32:true});
    const bambu=read3MF(wasm,await zip.file("3D/3dmodel.model").async("string"));
    for(const s of [stl,bambu]){
      expect(s.decompose()).toHaveLength(1);
      const base=s.boundingBox().min;
      const aligned=s.translate(base.map(v=>-v));
      expect(aligned.boundingBox().max[0]).toBeCloseTo(w-.2,2);
      expect(aligned.boundingBox().max[1]).toBeCloseTo(d-.2,2);
      expect(aligned.intersect(aligned.translate([0,0,42-LIP_H])).volume()).toBeLessThan(.01);
      if(label!=="narrow"){
        const section=aligned.slice(.8).bounds();
        if(w>42)expect(section.max[0]).toBeCloseTo(w-.2-.15-2.15,2);
        if(d>42)expect(section.min[1]).toBeCloseTo(.15+2.15,2);
      }else{
        // The tiny partial feet are gone, not hovering over the plate; the
        // body still reaches the edge above the original full foot.
        expect(aligned.slice(.1).decompose()).toHaveLength(1);
        expect(aligned.slice(4.74).decompose()).toHaveLength(1);
        expect(aligned.slice(20).bounds().max[0]).toBeCloseTo(w-.2,2);
      }
    }
  }
  expect(errors).toEqual([]);
});
