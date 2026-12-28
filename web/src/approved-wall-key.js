// Physical fit trial 12C single tooth, with the original C receiver.
// Coordinates: X across the cut, Y upward from the installed floor,
// Z inward from the wall rail. The 2.80 mm exterior face lies on the print bed.
// Keep these absolute latch dimensions; do not scale them with the bin height.
const prism = (wasm, pts, z0, z1) =>
  wasm.Manifold.extrude(wasm.CrossSection.evenOdd([pts]), z1 - z0).translate([0, 0, z0]);
const side = (wasm, pts, x0, x1) =>
  wasm.Manifold.extrude(wasm.CrossSection.evenOdd([pts]), x1 - x0)
    .transform([0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, x0, 0, 0, 1]);
const cube = (wasm, x, y, z, a, b, c) =>
  wasm.Manifold.cube([a - x, b - y, c - z]).translate([x, y, z]);
const twins = (wasm, s) => wasm.Manifold.union([s, s.mirror([1, 0, 0])]);

// 12C single tooth has the full lower hook of the tested C+ lead-in shifted
// 0.24 mm toward the rail and a single 0.74 mm deep retaining shoulder.
export function singleToothWallKey(wasm, panel) {
  const { Manifold: M } = wasm;
  const w = 3.8, a = 6.4, root = 9.45, face = 2.8, web = 1.58;
  const back = 1.575, neck = 2.30, tip = -1.985, blend = 0.76, shift = 0.24;
  // Upper web is the exact retained C+ shape. This source generates only
  // y >= 0; the discarded lower cam is not part of the resulting tooth.
  const webProfile = [
    [root, web], [root, face], [0.76, face], [0.23, neck], [0, neck],
    [0, back], [1.65, web],
  ];
  const upperPlan = prism(wasm, [
    [w, root + 0.05], [-w, root + 0.05], [-w, -0.1], [w, -0.1],
  ], -0.1, 3.4);
  const upper = side(wasm, webProfile, -a, a).intersect(upperPlan);
  const join = upper.intersect(cube(wasm, -20, 0, -1, 20, blend, 5))
    .transform([1, 0, 0, 0, 0, 1, shift / blend, 0, 0, 0, 1, 0, 0, 0, -shift, 1]);
  const top = upper.intersect(cube(wasm, -20, blend, -1, 20, 50, 5));

  const edge = 2.06, shoulder = -0.70;
  const tooth = [
    [0, 1.335], [0, edge], [-0.30, edge], [shoulder, edge], [shoulder, face],
    [-1.36, face], [-1.63, 2.59], [tip, 2.31], [tip, 2.19], [-1.78, 1.91],
    [-1.45, 1.61], [-1.10, 1.495], [-0.35, 1.415],
  ];
  const lowerPlan = prism(wasm, [
    [w, 0.01], [-w, 0.01], [-w, -0.22], [-w - 0.15, -0.37],
    [-a, -0.37], [-a, -2.085], [a, -2.085], [a, -0.37],
    [w + 0.15, -0.37], [w, -0.22],
  ], -0.1, 3.1);
  const trim = twins(wasm, side(wasm, [
    [shoulder, edge], [shoulder, 3.2], [0, 3.2], [0, 1.315],
  ], w + 0.001, 7));
  const low = side(wasm, tooth, -a, a).intersect(lowerPlan.subtract(trim));
  const sheet = M.union([low, join, top]);

  // The C (solid) body, not the B slotted body.
  // On taller bins the unchanged rail taper makes the shell wider. Continue
  // the same 12C lower bevel plane, not a fixed-width clipping box that would
  // leave an uncleared strip outside the tested 42 mm panel.
  const width = panel.boundingBox().max[0];
  const bevelX = Math.max(8.4, width + .01);
  const bevelY = .05 + (bevelX - 6.05) * (1.47 / 2.35);
  const bevel = prism(wasm, [[6.05,-2],[6.05,.05],[bevelX,bevelY],[bevelX,-2]], -.1, 3.1);
  const blockOut = cube(wasm, -w, -2, 1.29, w, root, 3.2);
  const rootRelief = side(wasm, [
    [root - 0.01, 1.25], [root - 0.01, web], [root, web], [root + 0.25, web - 0.02],
    [root + 0.57, web - 0.10], [root + 0.94, 1.34], [root + 0.94, 1.25],
  ], -w, w);
  const rigid = panel.subtract(blockOut).subtract(twins(wasm, bevel)).subtract(rootRelief);
  const reliefWidth = Math.max(9, width + .01);
  const retreat = side(wasm, [[-2,-1],[-2,.185],[7.25,.185],[9.25,0],[9.25,-1]], -reliefWidth, reliefWidth);
  const roof = side(wasm, [
    [0.01, 1.335], [0.01, 1.575], [2.40, 1.575], [5.85, 1.35], [5.85, 1.335],
  ], -4.68, 4.68);
  return rigid.add(sheet).subtract(retreat).subtract(roof);
}

// Original regular C walls: unchanged mating pocket and pad, including the
// positive lip ledge and guide. They must be added/subtracted from each half.
export function singleToothWallReceiver(wasm) {
  const half = 6.68, depth = 2.25, slope = 1.34, front = 3.565, frontSlope = .345;
  const back = 1.575, drive = .15, z0 = back + drive - 1.56 * slope;
  const stop = -.48, lip = 2.54, ramp = -.18;
  return {
    pad: side(wasm, [[0,3.00],[.20,3.00],[.20,3.36],[0,3.56],[-.28,3.56],[-.28,2.72]], -half, half),
    pocket: side(wasm, [[.49,1.125],[0,1.125],[(z0-1.125)/slope,1.125],[-2.03,z0+2.03*slope],[-depth,z0+2.03*slope],
      [-depth,front-depth*frontSlope],[stop-.46,front+frontSlope*(stop-.46)],[stop,lip+.215],[stop,lip],[ramp,lip],[.20,3.00],[.5,3.00]], -half, half),
  };
}
