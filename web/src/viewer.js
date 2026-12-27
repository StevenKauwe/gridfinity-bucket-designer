// A 3D stage that draws only when something changes, to spare phone batteries.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { ASSEMBLY } from "./geometry.js";

export class Viewer {
  constructor(host, { onPick } = {}) {
    this.host = host;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, 1, 10, 8000);
    this.camera.up.set(0, 0, 1);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    host.append(this.renderer.domElement);
    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(-0.5, -0.9, 1.6);
    const side = new THREE.DirectionalLight(0xffffff, 0.8);
    side.position.set(1, 0.3, 0.6);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a969b, 1.5), key, side);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.addEventListener("start", () => { this.moved = true; });
    this.controls.addEventListener("change", () => this.draw());
    this.meshes = [];
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();

    let down;
    const canvas = this.renderer.domElement;
    canvas.addEventListener("pointerdown", (e) => { down = [e.clientX, e.clientY]; });
    canvas.addEventListener("pointerup", (e) => {
      if (!onPick || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
      const r = canvas.getBoundingClientRect();
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2), this.camera);
      onPick(ray.intersectObjects(this.meshes)[0]?.object.userData.id ?? null);
    });
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.subject && !this.moved) this.frame();
    this.draw();
  }

  /**
   * items: [{ id, positions, color, moves }]. The camera only moves when `subject` changes.
   * `built` runs from 0, all apart, to 1. With `spread` the camera leaves room for both.
   */
  show(items, subject, { built = 1, spread = false } = {}) {
    this.steps = ASSEMBLY.filter((s) => items.some((i) => i.moves?.some((m) => m[0] === s)));
    this.spread = spread;
    for (const m of this.meshes) { this.scene.remove(m); m.geometry.dispose(); m.material.dispose(); }
    this.meshes = items.map(({ id, positions, color, moves = [] }) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      geometry.computeVertexNormals(); // unshared corners, so faces stay flat
      const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: 0.75 }));
      Object.assign(mesh.userData, { id, moves });
      this.scene.add(mesh);
      return mesh;
    });
    this.build(built);
    if (subject !== this.subject) {
      this.subject = subject;
      this.moved = false;
      this.frame();
    }
  }

  /** Put every part where it is when `built` of the assembly is done. */
  build(built) {
    this.built = built;
    for (const m of this.meshes) {
      m.position.set(0, 0, 0);
      for (const [step, x, y, z] of m.userData.moves) {
        const left = 1 - THREE.MathUtils.smoothstep(built * this.steps.length - this.steps.indexOf(step), 0.1, 0.9);
        m.position.x += x * left; m.position.y += y * left; m.position.z += z * left;
      }
    }
    this.draw();
  }

  frame() {
    const box = new THREE.Box3(), { built } = this;
    for (const at of this.spread ? [0, 1] : [built]) {
      this.build(at);
      for (const m of this.meshes) box.expandByObject(m);
    }
    this.build(built);
    if (box.isEmpty()) return;
    const ball = box.getBoundingSphere(new THREE.Sphere());
    const half = THREE.MathUtils.degToRad(this.camera.fov / 2);
    const fit = Math.min(half, Math.atan(Math.tan(half) * this.camera.aspect));
    const away = new THREE.Vector3(-0.55, -1, 1.05).normalize().multiplyScalar((ball.radius * 0.95) / Math.sin(fit));
    this.controls.target.copy(ball.center);
    this.camera.position.copy(ball.center).add(away);
    this.controls.update();
  }

  draw() {
    if (this.pending) return;
    this.pending = requestAnimationFrame(() => {
      this.pending = 0;
      this.renderer.render(this.scene, this.camera);
    });
  }
}
