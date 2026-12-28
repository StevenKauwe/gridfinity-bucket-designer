import { optimize } from "./packing.js";
export { layOut } from "./packing.js";

// Bambu Studio only restores its plate grid when opening a project with settings.
// A build item per *object* also keeps repeated pieces independently editable.
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const n = (v) => +v.toFixed(5);
const PLATE_GAP = 1.2; // Studio's global XY grid has a fifth of a bed between plates

// Stock preset references, not copies of someone's machine config or startup G-code.
// Only offer printers whose entire rectangular bed is available for packing.
const STOCK = [
  { model: "P2S", side: 256, code: "P2S" },
  { model: "A1", side: 256, code: "A1" },
  { model: "A1 mini", side: 180, code: "A1M" },
];

export function stockPrinters({ bed_x_mm, bed_y_mm }) {
  return STOCK.filter(({ side }) => side === bed_x_mm && side === bed_y_mm).map(({ model }) => model);
}

export function stockSettings(printer, model = stockPrinters(printer)[0]) {
  const preset = STOCK.find((p) => p.model === model);
  if (!preset || !stockPrinters(printer).includes(model)) throw new Error("Add settings from a matching Bambu Studio project for this bed.");
  const { side, code } = preset;
  return readSettings(JSON.stringify({
    name: "project_settings", from: "project", version: "02.09.02.62",
    printer_settings_id: `Bambu Lab ${model} 0.4 nozzle`, printer_model: `Bambu Lab ${model}`, printer_variant: "0.4",
    print_settings_id: `0.20mm Standard @BBL ${code}`, filament_settings_id: [`Bambu PLA Basic @BBL ${code}`],
    inherits_group: ["", "", ""], different_settings_to_system: ["skirt_loops;brim_type", "", ""],
    printable_area: ["0x0", `${side}x0`, `${side}x${side}`, `0x${side}`], printable_height: String(side),
    curr_bed_type: "Textured PEI Plate", bed_exclude_area: [], print_sequence: "by layer", layer_height: "0.2",
    // A six-cell baseplate leaves just 2 mm per edge. Keep auxiliary paths off
    // those edges even when a CLI falls back to a generic print profile.
    skirt_loops: "0", brim_type: "no_brim",
    nozzle_diameter: ["0.4"], extruder_type: ["Direct Drive"], nozzle_volume_type: ["Standard"],
    extruder_variant_list: [model === "P2S" ? "Direct Drive Standard,Direct Drive High Flow,Direct Drive E3D High Flow" : "Direct Drive Standard"],
    filament_extruder_variant: ["Direct Drive Standard"], filament_self_index: ["1"],
    filament_colour: ["#00AE42"], filament_diameter: ["1.75"], filament_type: ["PLA"],
    filament_ids: ["GFA00"], filament_density: ["1.26"],
  }));
}

// Keep uploaded settings verbatim. Studio sets its grid stride from *this* bed,
// even when the drawer was designed for a different printer.
export function readSettings(text) {
  let config;
  try { config = JSON.parse(text); } catch { /* not a settings file */ }
  const first = (v) => String((Array.isArray(v) ? v[0] : v) ?? "");
  const printer = first(config?.printer_settings_id), process = first(config?.print_settings_id), filament = first(config?.filament_settings_id);
  const version = first(config?.version);
  if (!printer || !process || !filament || !/^\d+(\.\d+){2,3}$/.test(version)) throw new Error("That project has no printer settings in it.");
  const points = (v) => (Array.isArray(v) ? v : []).map((p) => String(p).split(/x/i).map(Number));
  const area = points(config.printable_area);
  const bed = area.length ? [0, 1].map((i) => Math.max(...area.map((p) => p[i]))) : null;
  if (bed && (area.length !== 4 || !bed.every((d) => Number.isFinite(d) && d > 0) ||
      ![0, bed[0]].every((x) => [0, bed[1]].every((y) => area.some(([a, b]) => x === a && y === b))))) {
    throw new Error("Use a project with a rectangular print bed starting at zero.");
  }
  const exclude = [];
  const corners = points(config.bed_exclude_area);
  if (corners.length % 4 || corners.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) {
    throw new Error("Can't read the printer's excluded areas. Choose another project.");
  }
  for (let i = 0; i < corners.length; i += 4) {
    const block = corners.slice(i, i + 4);
    const xs = block.map(([x]) => x), ys = block.map(([, y]) => y);
    exclude.push({ x: Math.min(...xs), y: Math.min(...ys), right: Math.max(...xs), top: Math.max(...ys) });
  }
  return { text, version, bed, exclude, height: Number(config.printable_height), names: [printer, process, filament, first(config.curr_bed_type)].filter(Boolean) };
}

export function planPlates(objects, printer, profile, base) {
  profile ??= stockSettings(printer);
  const [width, depth] = profile.bed ?? [printer.bed_x_mm, printer.bed_y_mm];
  const height = Math.min(profile.height || Infinity, printer.bed_z_mm ?? Infinity);
  if (base && height < 5) throw new Error(`Baseplate exceeds the ${height} mm print height.`);
  for (const o of objects) {
    for (let i = 2; i < o.mesh.vertices.length; i += 3) {
      if (o.mesh.vertices[i] > height + 1e-5) throw new Error(`${o.name} exceeds the ${height} mm print height.`);
    }
  }
  const { spots, copies, plates, baseline, spans, tiles } = optimize(objects, width, depth, profile.exclude,
    base && { ...base, bedX: printer.bed_x_mm, bedY: printer.bed_y_mm });
  const used = new Set();
  const items = copies.map((o, i) => {
    let name = o.name;
    for (let k = 2; used.has(name); k++) name = `${o.name} (${k})`;
    used.add(name);
    return { object: o, name, ...spots[i] };
  });
  return { items, plates, width, depth, profile, baseline, spans, tiles };
}

function meshXml({ vertices, triangles }) {
  const out = ["<mesh><vertices>"];
  for (let i = 0; i < vertices.length; i += 3) out.push(`<vertex x="${n(vertices[i])}" y="${n(vertices[i + 1])}" z="${n(vertices[i + 2])}"/>`);
  out.push("</vertices><triangles>");
  for (let i = 0; i < triangles.length; i += 3) out.push(`<triangle v1="${triangles[i]}" v2="${triangles[i + 1]}" v3="${triangles[i + 2]}"/>`);
  out.push("</triangles></mesh>");
  return out.join("");
}

/** Each printable object has one normal part. Wall counts and infill follow the selected profile. */
export function bambuFiles(objects, printer, own) {
  return projectFiles(planPlates(objects, printer, own));
}

export function projectFiles({ items, plates, width, depth, profile }) {
  const cols = Math.ceil(Math.sqrt(plates));
  const meta = (key, value) => `<metadata key="${key}" value="${esc(value)}"/>`;
  let id = 0;
  const resources = [], settings = [], build = [], instances = Array.from({ length: plates }, () => []);
  const meshes = new Map();
  for (const { object, name, plate, turn, x, y } of items) {
    const part = ++id;
    if (!meshes.has(object.mesh)) meshes.set(object.mesh, meshXml(object.mesh));
    resources.push(`<object id="${part}" type="model">${meshes.get(object.mesh)}</object>`);
    id++;
    resources.push(`<object id="${id}" name="${esc(name)}" type="model"><components><component objectid="${part}"/></components></object>`);
    // 12C's verified support setup is only for the flat-down wall key. Do not
    // alter any other object settings or the user's selected process profile.
    const support = object.rightEndSupports ? Object.entries({ enable_support: 1, support_type: "normal(auto)",
      support_on_build_plate_only: 1, support_threshold_angle: 30, support_top_z_distance: 0.2,
      elefant_foot_compensation: 0.015 }).map(([key, value]) => meta(key, value)).join("") : "";
    settings.push(`<object id="${id}">${meta("name", name)}${meta("extruder", 1)}<part id="${part}" subtype="normal_part">${meta("name", name)}${meta("matrix", "1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1")}</part>${support}</object>`);
    const basis = ["1 0 0 0 1 0 0 0 1", "0 1 0 -1 0 0 0 0 1", "-1 0 0 0 -1 0 0 0 1", "0 -1 0 1 0 0 0 0 1"][turn];
    const tx = n(x + (plate % cols) * width * PLATE_GAP), ty = n(y - Math.floor(plate / cols) * depth * PLATE_GAP);
    build.push(`<item objectid="${id}" transform="${basis} ${tx} ${ty} 0" printable="1"/>`);
    instances[plate].push(`<model_instance>${meta("object_id", id)}${meta("instance_id", 0)}${meta("identify_id", id)}</model_instance>`);
  }
  const plateXml = instances.map((list, p) =>
    `<plate>${meta("plater_id", p + 1)}${meta("plater_name", `Plate ${p + 1}`)}${meta("locked", "false")}${list.join("")}</plate>`);
  const head = '<?xml version="1.0" encoding="UTF-8"?>\n';
  return [
    { name: "[Content_Types].xml", text: `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>` },
    { name: "_rels/.rels", text: `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>` },
    { name: "3D/3dmodel.model", text: `${head}<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021"><metadata name="Application">BambuStudio-${profile.version}</metadata><metadata name="BambuStudio:3mfVersion">1</metadata><resources>${resources.join("")}</resources><build>${build.join("")}</build></model>` },
    { name: "Metadata/model_settings.config", text: `${head}<config>${settings.join("")}${plateXml.join("")}</config>` },
    { name: "Metadata/project_settings.config", text: profile.text },
  ];
}
