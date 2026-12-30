import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import Module from "../../vendor/manifold/manifold.js";
import { parseImportedProject } from "../../src/models.js";
import { keepSizes } from "../../src/layout.js";
import { binParts, looseParts, projectObjects, trianglePositions, stlBytes, FIT, joinLimit, wallKey } from "../../src/geometry.js";
import { bambuFiles, planPlates, stockSettings } from "../../src/bambu.js";

let wasm, ref, ref08, ref12, project, b, parts, local;
const input = new URL("../fixtures/approved-joins/", import.meta.url);
const read = (name) => JSON.parse(readFileSync(new URL(name, input), "utf8"));
const difference = (a,b) => a.subtract(b).volume() + b.subtract(a).volume();
const box = (x,y,z,a,c,d) => wasm.Manifold.cube([a-x,c-y,d-z]).translate([x,y,z]);
const mesh = ({ vertices, triangles }) => new wasm.Manifold(new wasm.Mesh({
  numProp: 3, vertProperties: new Float32Array(vertices), triVerts: new Uint32Array(triangles),
}));
const centered = (s) => {
  const {min,max}=s.boundingBox();
  return s.translate([-(min[0]+max[0])/2,-(min[1]+max[1])/2,-min[2]]);
};
beforeAll(async () => {
  wasm = await Module(); wasm.setup();
  ref = read("physical-meshes.json");
  ref08 = read("loose-wall-key-08.json");
  ref12 = read("loose-wall-key-12.json");
  project = parseImportedProject(JSON.stringify(read("seam.json"))); keepSizes(project);
  b = project.buckets[0]; parts = binParts(wasm,b,project);
  const center=[parts.cuts.x[0],-b.body_mm.y-b.body_mm.d/2,0];
  local=parts.pieces.map(p=>p.translate(center.map(v=>-v)));
});

describe("physically selected Gridfinity join", () => {
  it("uses the selected 12C .12 mating groove, unchanged tooth and original matching C walls", () => {
    expect(FIT.rail).toBe(.06);
    expect(FIT.snapRail).toBe(.12);
    expect(parts.loose.filter(k=>k.rail?.lock==="single-tooth")).toHaveLength(2);
    const key = looseParts(wasm,parts.loose).find(k=>k.rightEndSupports);
    expect(key.count).toBe(2);
    const actual = centered(key.solid), coupon = mesh(ref12);
    // The measured four-dot print has four shallow identifiers outside x=7.47.
    // Compare the entire mating region independently of those optional dots.
    const mating = box(-7.4,-20,-1,7.4,20,4);
    expect(difference(actual.intersect(mating),coupon.intersect(mating))).toBeLessThan(.002);
    const rail = {height:42,lip:true,lock:"single-tooth"};
    const oldLocal = wallKey(wasm,rail,.06), priorLocal = wallKey(wasm,rail,.08), newLocal = wallKey(wasm,rail);
    const oldPrinted = centered(oldLocal.rotate([180,0,0]));
    const priorPrinted = centered(priorLocal.rotate([180,0,0]));
    expect(difference(priorPrinted.intersect(mating),mesh(ref08).intersect(mating))).toBeLessThan(.002);
    expect(difference(actual.intersect(mating),priorPrinted.intersect(mating))).toBeGreaterThan(2);
    expect(actual.subtract(priorPrinted).volume()).toBeLessThan(.0001);
    expect(actual.boundingBox()).toEqual(priorPrinted.boundingBox());
    expect(difference(oldPrinted,mesh(ref.key))).toBeLessThan(.002);
    expect(actual.subtract(oldPrinted).volume()).toBeLessThan(.0001);
    expect(difference(actual.intersect(mating),oldPrinted.intersect(mating))).toBeGreaterThan(1);
    expect(difference(actual,centered(newLocal.rotate([180,0,0])))).toBeLessThan(.002);
    const tooth = box(-20,-2.1,-.05,20,0,3.1);
    expect(difference(oldLocal.intersect(tooth),newLocal.intersect(tooth))).toBeLessThan(.000001);
    // Clearance is on the key only. Even the old-fit assembled bins are identical.
    const tight=binParts(wasm,b,project,{...FIT,snapRail:.06});
    const prior=binParts(wasm,b,project,{...FIT,snapRail:.08});
    expect(parts.pieces).toHaveLength(tight.pieces.length);
    for(let i=0;i<parts.pieces.length;i++) {
      expect(difference(parts.pieces[i],tight.pieces[i])).toBeLessThan(.000001);
      expect(difference(parts.pieces[i],prior.pieces[i])).toBeLessThan(.000001);
    }
    expect(key.solid.boundingBox().max[2]-key.solid.boundingBox().min[2]).toBeCloseTo(2.8,5);
    const L=mesh(ref.wallL).translate([-6.75,(10.8+20.899993896484375)/2,0]),
      R=mesh(ref.wallR).translate([6.75,(10.8+20.899993896484375)/2,0]);
    // Exclude the unrelated coupon support foot and the separate Hex B region.
    const face=box(-13.499,16.701,4.75,13.499,20.899,42);
    for(let i=0;i<2;i++) expect(difference(local[i].intersect(face),[L,R][i].intersect(face))).toBeLessThan(.002);
    const all=wasm.Manifold.union(parts.pieces);
    for (const {solid,rail} of parts.loose.filter(k=>k.kind==="wall")) {
      expect(rail.fit).toBe(.12);
      // Snap preview is a rigid position sketch, not a flex simulation.
      const hit=all.intersect(solid);
      expect(hit.volume()).toBeLessThan(.5);
      expect(hit.boundingBox().max[2]).toBeLessThan(7);
      expect(all.intersect(solid.translate([0,0,2])).volume()).toBeLessThan(.01);
    }
  });

  it("recreates the Hex B male pins and socket bearing surfaces without intersecting the C latch pocket", () => {
    expect(FIT.rod).toBe(.04);
    const {Manifold:M}=wasm, pinMask=M.union([-1,1].map(sign=>box(.00001,sign*12.6-4.211,-.001,8.151,sign*12.6+4.211,7.001)));
    const pins=mesh(ref.hexL).translate([-1.75,0,0]),receiver=mesh(ref.hexR).translate([5.75,0,0]);
    expect(difference(local[0].intersect(pinMask),pins.intersect(pinMask))).toBeLessThan(.01);
    // A C latch pocket removes material near, but not from, the B socket.
    const socket=(margin=0)=>M.union([-1,1].map(sign=>M.hull([[2.2+margin,0],[4.2+margin,3.5],[2.2+margin,7]]
      .flatMap(([w,z])=>[0,8.15].flatMap(x=>[-1,1].map(s=>[x,12.6*sign+s*w,z]))))));
    expect(difference(local[1].intersect(socket(.25)),receiver.intersect(socket(.25)))).toBeLessThan(.01);
    const removed=receiver.intersect(pinMask).subtract(local[1].intersect(pinMask));
    expect(socket().minGap(removed,5)).toBeGreaterThan(.55);
    for(let d=0;d<=8;d+=.1) expect(local[0].translate([-d,0,0]).intersect(local[1]).volume()).toBeLessThan(.01);
  });

  it("recreates the selected 01 unmarked butterfly and its matching floor recess at nominal zero clearance", () => {
    expect(FIT.floor).toBe(0);
    const fly=looseParts(wasm,parts.loose).find(k=>k.kind==="floor");
    const originalPrint = mesh(ref.butterfly);
    const flipped = centered(originalPrint.rotate([180, 0, 0]));
    const exported = centered(fly.solid);
    expect(difference(exported, flipped)).toBeLessThan(.002);
    // Reject the old orientation rather than merely checking the same volume.
    expect(difference(exported, originalPrint)).toBeGreaterThan(1);
    expect(exported.boundingBox().min[2]).toBeCloseTo(0, 5);
    expect(exported.boundingBox().max[2]).toBeCloseTo(4.2, 5);
    const region=box(-11,-8.2,0,11,8.2,7);
    const left=mesh(ref.floorL).translate([-3.75,0,0]),right=mesh(ref.floorR).translate([7.75,0,0]);
    for(let i=0;i<2;i++) expect(difference(local[i].intersect(region),[left,right][i].intersect(region))).toBeLessThan(.002);
    const assembled=parts.loose.find(k=>k.kind==="floor").solid;
    expect(wasm.Manifold.union(parts.pieces).intersect(assembled).volume()).toBeLessThan(.01);
  });

  it("packs broad-face-down snap wall keys as independent objects with support room and no other setting overrides", () => {
    const objects=projectObjects(wasm,b.name,parts,b.id), wall=objects.find(k=>k.rightEndSupports), physical=mesh(ref12);
    const mating=box(-7.4,-20,-1,7.4,20,4);
    expect(difference(mesh(wall.mesh).intersect(mating),physical.intersect(mating))).toBeLessThan(.002);
    expect(wall.size[0]).toBeCloseTo(physical.boundingBox().max[0]-physical.boundingBox().min[0]+10,4);
    expect(stlBytes(trianglePositions(looseParts(wasm,parts.loose).find(k=>k.rightEndSupports).solid,true)).length).toBeGreaterThan(84);
    const profile=stockSettings(project.printer), plan=planPlates(objects,project.printer,profile);
    const files=bambuFiles(objects,project.printer,profile);
    const settings=files.find(f=>f.name==="Metadata/model_settings.config").text;
    const blocks=[...settings.matchAll(/<object id="\d+">.*?<\/object>/g)].map(r=>r[0]);
    const supports=blocks.filter(k=>k.includes('key="enable_support" value="1"'));
    expect(supports).toHaveLength(2);
    expect(supports.every(k=>k.includes("wall key") && k.includes('key="support_on_build_plate_only" value="1"'))).toBe(true);
    expect(files.find(f=>f.name==="Metadata/project_settings.config").text).toBe(profile.text);
    expect(plan.items.filter(i=>i.object.rightEndSupports)).toHaveLength(2);
  });

  it("continues the lower bevel on a taller rail instead of colliding at its outer ends", () => {
    const pp=binParts(wasm,{ ...b,height_mm:126,scoop:0 },project),whole=wasm.Manifold.union(pp.pieces);
    for(const k of pp.loose.filter(l=>l.kind==="wall")){
      expect(k.rail.lock).toBe("single-tooth");
      expect(k.rail.fit).toBe(.12);
      const hit=whole.intersect(k.solid);
      expect(hit.volume()).toBeLessThan(1);
      if(hit.volume()>.01)expect(hit.boundingBox().max[2]).toBeLessThanOrEqual(7.01);
    }
  });

  it("keeps a matching slide key where the snap does not have its full tested envelope", () => {
    const short={...b,height_mm:21};
    expect(joinLimit(short,project)).toBe("slide");
    const pp=binParts(wasm,short,project);
    expect(pp.loose.filter(k=>k.kind==="wall").every(k=>k.rail.lock==="slide"&&k.rail.fit===.06)).toBe(true);
    expect(wasm.Manifold.union(pp.pieces).intersect(pp.loose.find(k=>k.kind==="wall").solid).volume()).toBeLessThan(.01);
  });
});
