import { beforeAll, describe, expect, it } from "vitest";
import Module from "../../vendor/manifold/manifold.js";
import { defaultProject } from "../../src/models.js";
import { addBin } from "../../src/layout.js";
import { buildBin, buildBaseplate, LIP_H, stlBytes, trianglePositions } from "../../src/geometry.js";

let wasm;
beforeAll(async () => { wasm = await Module(); wasm.setup(); });

const sample = (drawer, cells = [[0, 0]], body) => {
  const p = defaultProject();
  [p.drawer.width_mm, p.drawer.depth_mm] = drawer;
  const b = addBin(p, cells);
  if (body) b.body_mm = body;
  return b;
};
const extent = ({ x, y, w, d }) => ({ left: x, right: x+w, back: -y, front: -y-d });
const edge = (bounds, side) => ({ left: bounds.min[0], right: bounds.max[0], back: bounds.max[1], front: bounds.min[1] })[side];
const inward = (side) => side === "left" || side === "front" ? 1 : -1;
// The same normal foot profile, measured from its full-height perimeter. The
// clipped extension uses the standard 0.15 mm lower ledge (0.25 mm when
// every side is explicitly extended and the body has zero nominal grid inset).
const insetAt = [[.1, 2.85], [.8, 2.15], [2.6, 2.15], [3.5, 1.25], [4.74, .01]];

function fromStl(solid) {
  const bytes = stlBytes(trianglePositions(solid, true));
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vertices = [], indices = new Map(), tris = [];
  for (let i = 0; i < v.getUint32(80,true); i++) {
    const ids = [0,1,2].map(j => {
      const p = [0,4,8].map(k => v.getFloat32(96 + 50*i + 12*j + k,true)), key = p.join();
      if (!indices.has(key)) { indices.set(key,vertices.length/3); vertices.push(...p); }
      return indices.get(key);
    });
    if (new Set(ids).size === 3) tris.push(...ids);
  }
  const mesh = new wasm.Mesh({ numProp: 3, vertProperties: new Float32Array(vertices), triVerts: new Uint32Array(tris) });
  mesh.merge();
  return new wasm.Manifold(mesh);
}
function stacks(s, height) {
  expect(s.status()).toBe("NoError");
  for (const lift of [0,.2,.6,1.2,2,3.5]) {
    expect(s.intersect(s.translate([0,0,height-LIP_H+lift])).volume()).toBeLessThan(.01);
  }
}
function noFloatingFoot(s) {
  for (let z=.3;z<4.75;z+=.2) {
    const previous=s.slice(z-.2).offset(.3,"Round",2,16);
    const newlyFloating=s.slice(z).decompose().filter(c=>c.area()>.02&&c.intersect(previous).area()<.01);
    expect(newlyFloating).toHaveLength(0);
  }
}

describe("drawer-edge feet keep the normal stacking taper", () => {
  const cases = [
    ["width", [62,42], [[0,0]], undefined, ["right"]],
    ["depth", [42,62], [[0,0]], undefined, ["front"]],
    ["corner", [62,62], [[0,0]], undefined, ["right","front"]],
    ["lower width", [126,126], [[1,1]], {x:22.1,y:42.1,w:61.8,d:41.8}, ["left"]],
    ["lower depth", [126,126], [[1,1]], {x:42.1,y:22.1,w:41.8,d:61.8}, ["back"]],
    ["lower corner", [126,126], [[1,1]], {x:22.1,y:22.1,w:61.8,d:61.8}, ["left","back"]],
    ["all sides", [126,126], [[1,1]], {x:22.1,y:22.1,w:81.8,d:81.8}, ["left","right","back","front"]],
    ["38 mm spare", [500,420], [[10,0]], undefined, ["right"]],
    ["concave corner", [104,104], [[0,0],[1,0],[1,1]], undefined, ["right","front"]],
  ];
  it.each(cases)("%s has ordinary-like foot sections, unchanged upper dimensions and a collision-free stack", (name,drawer,cells,body,sides)=>{
    const b=sample(drawer,cells,body);
    const [s]=buildBin(wasm,b,42);
    expect(s.decompose()).toHaveLength(1);
    const outer=extent(b.body_mm);
    for (const [z,d] of insetAt) for (const side of sides) {
      expect(edge(s.slice(z).bounds(),side)).toBeCloseTo(outer[side]+inward(side)*(d+(name==="all sides"?.25:.15)),2);
    }
    for (const side of ["left","right","front","back"]) expect(edge(s.slice(20).bounds(),side)).toBeCloseTo(outer[side],2);
    stacks(fromStl(s),b.height_mm);
    noFloatingFoot(s);
  });

  it("keeps the rounded corner radius of the same normal tapered section",()=>{
    const b=sample([62,62]),[s]=buildBin(wasm,b,42),{right,front}=extent(b.body_mm);
    for(const [z,d] of insetAt){
      // The standard corner is centered R=3.75 mm in from the outer body
      // and the 45-degree arc loses exactly the section inset in radius.
      const diagonal=Math.max(...s.slice(z).toPolygons().flat().map(([x,y])=>x-y));
      expect(diagonal).toBeCloseTo(right-front-7.5+Math.SQRT2*(3.75-d-.15),2);
    }
  });

  it.each([1,2,5.5,7])("a %s mm partial extension never creates a foot that begins in mid-air", spare=>{
    const b=sample([42+spare,42+spare]),[s]=buildBin(wasm,b,42);
    noFloatingFoot(s);
    stacks(fromStl(s),b.height_mm);
    const {right,front}=extent(b.body_mm);
    expect(s.slice(20).bounds().max[0]).toBeCloseTo(right,2);
    expect(s.slice(20).bounds().min[1]).toBeCloseTo(front,2);
    if (spare<6.4) {
      expect(s.slice(.1).decompose()).toHaveLength(1);
      expect(s.slice(4.74).decompose()).toHaveLength(1);
    }
  });

  it("preserves normal complete feet and baseplate socket spacing",()=>{
    const b=sample([42,42]),[s]=buildBin(wasm,b,42);
    for(const [z,d] of insetAt) expect(s.slice(z).bounds().max[0]).toBeCloseTo(41.75-d,2);
    stacks(fromStl(s),42);
    const extended=sample([62,62]),[part]=buildBin(wasm,extended,42);
    const plate=buildBaseplate(wasm,2,2,42).translate([0,-84,0]);
    expect(part.translate([0,0,.26]).intersect(plate).volume()).toBeLessThan(.01);
  });
});
