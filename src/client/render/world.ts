/**
 * Scene, sky, sun/moon lighting, fog, stars, water and weather particles. Driven each frame by
 * simulation time and site weather.
 */
import * as THREE from 'three';
import { clamp, lerp } from '../../core/math';

export class WorldScene {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly sun = new THREE.DirectionalLight(0xfff2dd, 2.2);
  readonly hemi = new THREE.HemisphereLight(0xbfd8ff, 0x4b3a26, 0.8);
  readonly ambient = new THREE.AmbientLight(0xffffff, 0.08);
  private stars: THREE.Points;
  private water: THREE.Mesh;
  private rain: THREE.Points;
  private rainVel: Float32Array;
  private skyDay = new THREE.Color(0x87b8e8);
  private skyNight = new THREE.Color(0x070b18);
  private skyDusk = new THREE.Color(0xe8875a);
  readonly fog = new THREE.Fog(0x87b8e8, 60, 260);

  constructor(container: HTMLElement, opts: { shadows: boolean; quality: 'low' | 'medium' | 'high' }) {
    this.renderer = new THREE.WebGLRenderer({ antialias: opts.quality !== 'low', powerPreference: 'high-performance', preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, opts.quality === 'high' ? 2 : 1.25));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.shadowMap.enabled = opts.shadows;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    container.appendChild(this.renderer.domElement);
    this.camera = new THREE.PerspectiveCamera(65, container.clientWidth / container.clientHeight, 0.1, 2500);
    this.scene.fog = this.fog;
    this.scene.background = this.skyDay.clone();
    this.sun.castShadow = opts.shadows;
    this.sun.shadow.mapSize.set(opts.quality === 'high' ? 2048 : 1024, opts.quality === 'high' ? 2048 : 1024);
    const sc = this.sun.shadow.camera;
    sc.left = -60; sc.right = 60; sc.top = 60; sc.bottom = -60; sc.near = 1; sc.far = 400;
    this.sun.shadow.bias = -0.0008;
    this.scene.add(this.sun, this.sun.target, this.hemi, this.ambient);
    // Stars
    const sg = new THREE.BufferGeometry();
    const sp = new Float32Array(1500 * 3);
    for (let i = 0; i < 1500; i++) {
      const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, r = Math.sqrt(1 - u * u);
      sp[i * 3] = Math.cos(a) * r * 1800; sp[i * 3 + 1] = Math.abs(u) * 1800; sp[i * 3 + 2] = Math.sin(a) * r * 1800;
    }
    sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false }));
    this.scene.add(this.stars);
    // Water: a large plane following the camera at sea level.
    const wg = new THREE.PlaneGeometry(1, 1);
    wg.rotateX(-Math.PI / 2);
    this.water = new THREE.Mesh(wg, new THREE.MeshStandardMaterial({ color: 0x2a6f97, transparent: true, opacity: 0.78, roughness: 0.15, metalness: 0.1 }));
    this.water.scale.set(3000, 1, 3000);
    this.water.position.y = 0.0;
    this.water.renderOrder = 1;
    this.scene.add(this.water);
    // Rain
    const n = opts.quality === 'low' ? 1200 : 3500;
    const rg = new THREE.BufferGeometry();
    const rp = new Float32Array(n * 3);
    this.rainVel = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      rp[i * 3] = (Math.random() - 0.5) * 80; rp[i * 3 + 1] = Math.random() * 40; rp[i * 3 + 2] = (Math.random() - 0.5) * 80;
      this.rainVel[i] = 18 + Math.random() * 8;
    }
    rg.setAttribute('position', new THREE.BufferAttribute(rp, 3));
    this.rain = new THREE.Points(rg, new THREE.PointsMaterial({ color: 0xaaccff, size: 0.08, transparent: true, opacity: 0.6, depthWrite: false }));
    this.rain.visible = false;
    this.rain.frustumCulled = false;
    this.scene.add(this.rain);
    window.addEventListener('resize', () => this.resize(container));
  }

  resize(container: HTMLElement): void {
    this.camera.aspect = container.clientWidth / Math.max(1, container.clientHeight);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(container.clientWidth, container.clientHeight);
  }

  /**
   * @param sunElev -1..1 from the simulation clock
   * @param dayFrac 0..1
   */
  updateSky(sunElev: number, dayFrac: number, focus: THREE.Vector3, weather: { cloud: number; visibility: number; precip: number; snow: boolean; wind: { x: number; z: number } }, viewDistance: number, dt: number): void {
    const az = (dayFrac - 0.25) * Math.PI * 2;
    const dir = new THREE.Vector3(Math.cos(az) * 0.9, Math.sin(az), 0.35).normalize();
    const day = clamp(sunElev * 3 + 0.2, 0, 1);
    const dusk = clamp(1 - Math.abs(sunElev) * 5, 0, 1) * (sunElev > -0.2 ? 1 : 0);
    const sky = this.skyNight.clone().lerp(this.skyDay, day).lerp(this.skyDusk, dusk * 0.45);
    const grey = new THREE.Color(0x8a9099).multiplyScalar(0.3 + day * 0.7);
    sky.lerp(grey, weather.cloud * 0.6);
    (this.scene.background as THREE.Color).copy(sky);
    this.fog.color.copy(sky);
    const vis = clamp(weather.visibility, 0.15, 1);
    this.fog.near = lerp(10, viewDistance * 0.45, vis);
    this.fog.far = lerp(45, viewDistance * 1.05, vis);
    const sunUp = sunElev > -0.05;
    // Moonlight when the sun is down.
    const lightDir = sunUp ? dir : dir.clone().negate();
    this.sun.position.copy(focus).addScaledVector(lightDir, 150);
    this.sun.target.position.copy(focus);
    this.sun.intensity = sunUp ? 2.6 * clamp(sunElev * 4, 0, 1) * (1 - weather.cloud * 0.6) : 0.25;
    this.sun.color.setHex(sunUp ? (dusk > 0.5 ? 0xffb37a : 0xfff2dd) : 0x9db4ff);
    this.hemi.intensity = 0.25 + day * 0.75;
    (this.stars.material as THREE.PointsMaterial).opacity = clamp(-sunElev * 3, 0, 1) * (1 - weather.cloud);
    this.stars.position.copy(focus);
    this.water.position.x = focus.x;
    this.water.position.z = focus.z;
    (this.water.material as THREE.MeshStandardMaterial).color.setHex(day > 0.3 ? 0x2a6f97 : 0x10283a);
    // Precipitation
    this.rain.visible = weather.precip > 0;
    if (this.rain.visible) {
      const mat = this.rain.material as THREE.PointsMaterial;
      mat.color.setHex(weather.snow ? 0xffffff : 0xaaccff);
      mat.size = weather.snow ? 0.18 : 0.08;
      const pos = this.rain.geometry.getAttribute('position') as THREE.BufferAttribute;
      const arr = pos.array as Float32Array;
      const fall = weather.snow ? 0.15 : 1;
      const active = Math.floor((arr.length / 3) * clamp(weather.precip, 0.2, 1));
      for (let i = 0; i < arr.length / 3; i++) {
        if (i >= active) { arr[i * 3 + 1] = -999; continue; }
        arr[i * 3] += weather.wind.x * dt * 0.3;
        arr[i * 3 + 2] += weather.wind.z * dt * 0.3;
        arr[i * 3 + 1] -= this.rainVel[i]! * fall * dt;
        if (arr[i * 3 + 1] < -2 || Math.abs(arr[i * 3]!) > 40 || Math.abs(arr[i * 3 + 2]!) > 40) {
          arr[i * 3] = (Math.random() - 0.5) * 80; arr[i * 3 + 1] = 30 + Math.random() * 10; arr[i * 3 + 2] = (Math.random() - 0.5) * 80;
        }
      }
      pos.needsUpdate = true;
      this.rain.position.set(focus.x, focus.y - 5, focus.z);
    }
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }
}
