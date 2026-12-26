// Bambu Studio project files (3MF). Each printable object is a normal part plus
// optional modifier parts: zones that only change settings, such as the infill.
// Without the user's own settings, printer, filament and plate type are left out:
// Bambu Studio then keeps whatever is selected there. Its command line needs them.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const n = (v) => +v.toFixed(5);
const PLATE_GAP = 1.2; // Bambu Studio lays plates out on a grid, a fifth of a bed apart
const SPACING = 6;

/** Put boxes [w, d] on as few beds as a simple shelf fill needs, biggest first. */
export function layOut(sizes, bedX, bedY) {
  const order = sizes.map((s, i) => [i, ...s]).sort((a, b) => b[2] - a[2] || b[1] - a[1]);
  // Keep clear of the bed's edges where the biggest part allows it.
  const roomX = Math.max(bedX - 16, ...sizes.map(([w]) => w)), roomY = Math.max(bedY - 16, ...sizes.map(([, d]) => d));
  const plates = [];
  const out = [];
  for (const [i, w, d] of order) {
    let spot;
    for (let p = 0; p <= plates.length && !spot; p++) {
      const shelves = plates[p] ??= [];
      for (const shelf of shelves) {
        if (d <= shelf.d && shelf.x + SPACING + w <= roomX) { spot = { plate: p, x: shelf.x + SPACING, y: shelf.y }; shelf.x += SPACING + w; break; }
      }
      if (spot) break;
      const y = shelves.length ? shelves.at(-1).y + shelves.at(-1).d + SPACING : 0;
      if (y + d <= roomY || !shelves.length) { shelves.push({ y, d, x: w }); spot = { plate: p, x: 0, y }; }
    }
    out[i] = { ...spot, w, d };
  }
  // Centre what each plate holds.
  return out.map((s) => {
    const same = out.filter((o) => o.plate === s.plate);
    return { plate: s.plate, x: s.x + s.w / 2 + (bedX - Math.max(...same.map((o) => o.x + o.w))) / 2,
      y: s.y + s.d / 2 + (bedY - Math.max(...same.map((o) => o.y + o.d))) / 2 };
  });
}

/**
 * Read the settings out of a project the user saved in Bambu Studio. They are
 * kept whole, because Bambu Studio fills anything missing with its own defaults.
 */
export function readSettings(text) {
  let config;
  try { config = JSON.parse(text); } catch { /* not a settings file */ }
  const first = (v) => String((Array.isArray(v) ? v[0] : v) ?? "");
  const printer = first(config?.printer_settings_id), process = first(config?.print_settings_id), filament = first(config?.filament_settings_id);
  const version = first(config?.version);
  if (!printer || !process || !filament || !/^\d+(\.\d+){2,3}$/.test(version)) throw new Error("That project has no printer settings in it.");
  const area = (Array.isArray(config.printable_area) ? config.printable_area : []).map((p) => String(p).split("x").map(Number));
  const span = (i) => Math.max(...area.map((p) => p[i])) - Math.min(...area.map((p) => p[i]));
  const bed = area.length > 2 && span(0) > 0 && span(1) > 0 ? [span(0), span(1)] : null;
  return { text, version, bed, names: [printer, process, filament, first(config.curr_bed_type)].filter(Boolean) };
}

function meshXml({ vertices, triangles }) {
  const out = ["<mesh><vertices>"];
  for (let i = 0; i < vertices.length; i += 3) out.push(`<vertex x="${n(vertices[i])}" y="${n(vertices[i + 1])}" z="${n(vertices[i + 2])}"/>`);
  out.push("</vertices><triangles>");
  for (let i = 0; i < triangles.length; i += 3) out.push(`<triangle v1="${triangles[i]}" v2="${triangles[i + 1]}" v3="${triangles[i + 2]}"/>`);
  out.push("</triangles></mesh>");
  return out.join("");
}

/**
 * Files of a 3MF project. Objects sit on z = 0 with their footprint centred on
 * the origin: { name, size: [w, d], mesh, count, settings, zones: [{ mesh, settings }] }.
 * `settings` are Bambu Studio's own names, for the whole object or for one zone.
 * `own` is what `readSettings` returned, or nothing.
 */
export function bambuFiles(objects, { bed_x_mm: bedX, bed_y_mm: bedY }, own) {
  const copies = objects.flatMap((o, i) => Array.from({ length: o.count ?? 1 }, (_, copy) => ({ i, copy })));
  const spots = layOut(copies.map(({ i }) => objects[i].size), bedX, bedY);
  const plates = Math.max(...spots.map((s) => s.plate)) + 1;
  const cols = Math.ceil(Math.sqrt(plates));
  const meta = (key, value) => `<metadata key="${key}" value="${esc(value)}"/>`;
  const extra = (values = {}) => Object.entries(values).map(([k, v]) => meta(k, v)).join("");
  let id = 0;
  const resources = [], settings = [], ids = [];
  for (const o of objects) {
    const parts = [{ name: o.name, mesh: o.mesh }, ...(o.zones ?? []).map((z) => ({ name: "Join zone", zone: true, ...z }))];
    for (const p of parts) { p.id = ++id; resources.push(`<object id="${p.id}" type="model">${meshXml(p.mesh)}</object>`); }
    ids.push(++id);
    resources.push(`<object id="${id}" type="model"><components>${parts.map((p) => `<component objectid="${p.id}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>`).join("")}</components></object>`);
    settings.push(`<object id="${id}">${meta("name", o.name)}${meta("extruder", 1)}${extra(o.settings)}${parts.map((p) => (
      `<part id="${p.id}" subtype="${p.zone ? "modifier_part" : "normal_part"}">${meta("name", p.name)}${meta("matrix", "1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1")}${extra(p.settings)}</part>`)).join("")}</object>`);
  }
  const items = copies.map(({ i }, k) => {
    const { plate, x, y } = spots[k];
    return `<item objectid="${ids[i]}" transform="1 0 0 0 1 0 0 0 1 ${n(x + (plate % cols) * bedX * PLATE_GAP)} ${n(y - Math.floor(plate / cols) * bedY * PLATE_GAP)} 0" printable="1"/>`;
  });
  const plateXml = Array.from({ length: plates }, (_, p) => `<plate><metadata key="plater_id" value="${p + 1}"/><metadata key="plater_name" value=""/><metadata key="locked" value="false"/>${copies.map(({ i, copy }, k) => (spots[k].plate === p
    ? `<model_instance><metadata key="object_id" value="${ids[i]}"/><metadata key="instance_id" value="${copy}"/></model_instance>` : "")).join("")}</plate>`);
  const head = '<?xml version="1.0" encoding="UTF-8"?>\n';
  return [
    { name: "[Content_Types].xml", text: `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>` },
    { name: "_rels/.rels", text: `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>` },
    // Bambu Studio only applies a project's settings if the file names it as the
    // application. With no settings, version 0 makes it say the file comes from
    // elsewhere, instead of blaming an old Bambu Studio. It reads the zones either way.
    { name: "3D/3dmodel.model", text: `${head}<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021"><metadata name="Application">BambuStudio-${own?.version ?? "00.00.00.00"}</metadata><metadata name="BambuStudio:3mfVersion">1</metadata><resources>${resources.join("")}</resources><build>${items.join("")}</build></model>` },
    { name: "Metadata/model_settings.config", text: `${head}<config>${settings.join("")}${plateXml.join("")}</config>` },
    ...(own ? [{ name: "Metadata/project_settings.config", text: own.text }] : []),
  ];
}
