import { expect, it } from "vitest";
import { layOut } from "../../src/packing.js";

const corner = [{ x: 0, y: 0, right: 8, top: 8 }];
const width = 210, depth = 195;
const A = [200,190], B = [50,209.8];
const safe = (spots, exclusions, w=width, d=depth) => {
  for (const [i, s] of spots.entries()) {
    for (const r of s.boxes) {
      expect(r.x).toBeGreaterThanOrEqual(-1e-6);expect(r.right).toBeLessThanOrEqual(w+1e-6);
      expect(r.y).toBeGreaterThanOrEqual(-1e-6);expect(r.top).toBeLessThanOrEqual(d+1e-6);
      for (const e of exclusions) expect(Math.max(r.x-e.right,e.x-r.right,r.y-e.top,e.y-r.top)).toBeGreaterThanOrEqual(1-1e-6);
      for (const o of spots.slice(0,i).filter((o)=>o.plate===s.plate)) for (const t of o.boxes) {
        expect(Math.max(r.x-t.right,t.x-r.right,r.y-t.top,t.y-r.top)).toBeGreaterThanOrEqual(6-1e-6);
      }
    }
  }
};

it("retries the optional edge margin after a keep-out refusal without changing accepted positions", () => {
  const alone = layOut([A],width,depth,corner);
  expect(alone[0].boxes[0]).toEqual({x:9,y:2,right:209,top:192});
  safe(alone,corner);
  const forward = layOut([A,B],width,depth,corner), reverse = layOut([B,A],width,depth,corner);
  for (const spots of [forward, reverse]) {expect(new Set(spots.map(s=>s.plate)).size).toBe(2);safe(spots,corner);}
  // Existing accepted layout from the previous rotation retry, no repacking.
  expect(reverse[0]).toMatchObject({ plate: 1, turn: 1, boxes: [{ y: 9, top: 59 }] });
  expect(reverse[0].boxes[0].x).toBeCloseTo(0.1, 9);
  expect(reverse[0].boxes[0].right).toBeCloseTo(209.9, 9);
  expect(reverse[1]).toMatchObject({ plate: 0, turn: 0, boxes: [{ x: 9, y: 0, right: 209, top: 190 }] });
  expect(() => layOut([[211,196]],width,depth,corner)).toThrow("won't fit");
  expect(() => layOut([[202,190]],width,depth,corner)).toThrow("won't fit");
  safe(layOut([[80,42],[80,42]],width,depth,corner),corner);
});

it("fits single rectangles exactly when one of the four free strips has room", () => {
  for (const e of [corner[0],{x:202,y:0,right:210,top:8},{x:0,y:187,right:8,top:195},
    {x:202,y:187,right:210,top:195},{x:90,y:80,right:110,top:100}]) {
    for (const w of [40,80,160,190,194,195,200,201,202,208,210,211]) for (const d of [40,80,160,186,187,188,190,194,195,196,200,209,210,211]) {
      // Non-overlap with one rectangle implies the piece is fully in at least
      // one of four free strips. Check that independent geometry, in either turn.
      const strips = [[e.x-1,depth],[width-e.right-1,depth],[width,e.y-1],[width,depth-e.top-1]];
      const fits = strips.some(([x,y])=>(w<=x&&d<=y)||(d<=x&&w<=y));
      let spots;
      try {spots=layOut([[w,d]],width,depth,[e]);} catch(error){expect(error.message).toContain("won't fit");}
      expect(Boolean(spots),`${w}×${d} at ${JSON.stringify(e)}`).toBe(fits);
      if(spots)safe(spots,[e]);
    }
  }
});
