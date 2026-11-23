/**
 * The set and the look: renderer, studio backdrop, floor, lights and post-processing.
 * The stage only applies what the shared quality state says; `QualityController` decides.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { Stage } from '../core/types.ts';
import { QualityController, TIERS } from './quality.ts';

/** An inverted sphere: the gradient lives in the scene, so bloom has no alpha to blur. */
const BACKDROP_VERTEX = /* glsl */ `
varying vec3 vDirection;
void main() {
  vDirection = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const BACKDROP_FRAGMENT = /* glsl */ `
uniform vec3 top;
uniform vec3 horizon;
uniform vec3 bottom;
varying vec3 vDirection;
void main() {
  float height = vDirection.y;
  vec3 color = height > 0.0
    ? mix(horizon, top, pow(clamp(height, 0.0, 1.0), 0.6))
    : mix(horizon, bottom, pow(clamp(-height, 0.0, 1.0), 0.45));
  gl_FragColor = vec4(color, 1.0);
}`;

/** A soft disc of lighter floor under the printer, brightest at the centre. */
function floorGlow(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const context = canvas.getContext('2d');
  if (!context) return null;
  const gradient = context.createRadialGradient(128, 128, 8, 128, 128, 128);
  gradient.addColorStop(0, '#333946');
  gradient.addColorStop(0.42, '#1b1e25');
  gradient.addColorStop(1, '#101217');
  context.fillStyle = gradient;
  context.fillRect(0, 0, 256, 256);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** The lens: 34 degrees on a wide screen. On a narrow one it opens, so the printer still fits. */
const LENS = 34;
const lensFor = (aspect: number): number =>
  aspect >= 1.2 ? LENS : Math.min(82, (2 * Math.atan(Math.tan((LENS * Math.PI) / 360) * (1.2 / aspect)) * 180) / Math.PI);

export function createStage(container: HTMLElement): Stage {
  /** Read every time: the ratio changes when the window moves to another screen. */
  const deviceRatio = (): number => window.devicePixelRatio || 1;
  let drawnRatio = 0;
  let width = Math.max(1, container.clientWidth || window.innerWidth);
  let height = Math.max(1, container.clientHeight || window.innerHeight);

  const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const canvas = renderer.domElement;
  // A canvas takes its pixel size as its CSS size unless told otherwise: on a screen with a
  // pixel ratio of 2 it would spill to twice the window. It has to fill its container instead.
  canvas.style.position = 'absolute';
  canvas.style.inset = '0';
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';
  container.appendChild(canvas);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0b0c0f');
  scene.fog = new THREE.Fog('#101217', 150, 460);
  // A longer lens from further away: product-shot perspective, no stretched corners.
  const camera = new THREE.PerspectiveCamera(lensFor(width / height), width / height, 0.5, 1000);
  camera.position.set(52, 48, 72);
  camera.lookAt(0, 22, 0);

  /* ---------- Set ---------- */
  const backdrop = new THREE.Mesh(
    new THREE.SphereGeometry(480, 32, 16),
    new THREE.ShaderMaterial({
      vertexShader: BACKDROP_VERTEX,
      fragmentShader: BACKDROP_FRAGMENT,
      // The horizon matches the fog, so the floor fades into the backdrop without a seam.
      uniforms: {
        top: { value: new THREE.Color('#0a0b0e') },
        horizon: { value: new THREE.Color('#101217') },
        bottom: { value: new THREE.Color('#060607') },
      },
      side: THREE.BackSide,
      depthWrite: false,
    }),
  );
  backdrop.name = "backdrop";
  scene.add(backdrop);

  const floorMaterial = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.92, metalness: 0 });
  // A pool of light on the floor under the printer: painted, not lit.
  const pool = floorGlow();
  if (pool) floorMaterial.map = pool;
  const floor = new THREE.Mesh(new THREE.CircleGeometry(280, 72), floorMaterial);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  floor.name = "floor";
  scene.add(floor);

  const grid = new THREE.GridHelper(400, 80, new THREE.Color('#262932'), new THREE.Color('#1a1c22'));
  grid.position.y = 0.02;
  const gridMaterial = grid.material as THREE.Material;
  gridMaterial.transparent = true;
  gridMaterial.opacity = 0.26;
  gridMaterial.depthWrite = false;
  grid.name = "grid";
  scene.add(grid);

  /* ---------- Light ---------- */
  const keyLight = new THREE.DirectionalLight('#ffe6cf', 2.8);
  keyLight.position.set(38, 62, 46);
  keyLight.target.position.set(0, 12, 0);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  const shadowCamera = keyLight.shadow.camera;
  shadowCamera.left = -44;
  shadowCamera.right = 44;
  shadowCamera.top = 50;
  shadowCamera.bottom = -34;
  shadowCamera.near = 1;
  shadowCamera.far = 230;
  keyLight.shadow.bias = -0.0004;
  keyLight.shadow.normalBias = 0.03;
  // The frustum was resized above; the projection only follows when told.
  shadowCamera.updateProjectionMatrix();
  scene.add(keyLight, keyLight.target);

  const rim = new THREE.DirectionalLight('#a9c6ff', 2.2);
  rim.position.set(-46, 44, -54);
  scene.add(rim);

  // A second, lower light from behind on the other side: it draws the right-hand edges of
  // the frame, which the front light leaves black. Low, so it mostly grazes the bed.
  const edge = new THREE.DirectionalLight('#b9ccff', 0.9);
  edge.position.set(30, 16, -64);
  scene.add(edge);

  scene.add(new THREE.HemisphereLight('#3a4150', '#0b0c0f', 0.45));

  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environment = pmrem.fromScene(room, 0.04);
  room.dispose();
  pmrem.dispose();
  scene.environment = environment.texture;
  scene.environmentIntensity = 0.45;

  /* ---------- Post-processing: once, at the end ---------- */
  // The target is multisampled, so the scene's edges are already smooth where it is drawn.
  // (No SMAAPass: it loads its lookup images asynchronously, so its first frames are unreliable.)
  const composer = new EffectComposer(
    renderer,
    new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType, samples: 4 }),
  );
  // Only things meant to glow may glow: the hot nozzle, the status strip, the display.
  const bloom = new UnrealBloomPass(new THREE.Vector2(width, height), 0.3, 0.2, 1.2);
  const output = new OutputPass();
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(bloom);
  composer.addPass(output);

  /* ---------- Quality ---------- */
  const quality: Stage['quality'] = {
    tier: 0,
    pixelRatio: Math.min(deviceRatio(), TIERS[0].pixelRatioCap),
    bloom: true,
    antialias: true,
    shadows: true,
    avgFrameMs: 0,
    changes: 0,
  };
  const controller = new QualityController(quality);
  let bloomOverride: boolean | null = null;

  const apply = (): void => {
    const ratio = Math.min(deviceRatio(), TIERS[quality.tier].pixelRatioCap);
    drawnRatio = deviceRatio();
    quality.pixelRatio = ratio;
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    composer.setPixelRatio(ratio);
    composer.setSize(width, height);
    bloom.enabled = bloomOverride ?? quality.bloom;
    if (renderer.shadowMap.enabled !== quality.shadows) {
      renderer.shadowMap.enabled = quality.shadows;
      // Shaders are built with or without shadow code, so they have to be rebuilt.
      scene.traverse((object) => {
        const material = (object as THREE.Mesh).material;
        if (!material) return;
        for (const each of Array.isArray(material) ? material : [material]) each.needsUpdate = true;
      });
      renderer.shadowMap.needsUpdate = true;
    }
  };
  apply();

  const resize = (): void => {
    const nextWidth = Math.max(1, container.clientWidth || window.innerWidth);
    const nextHeight = Math.max(1, container.clientHeight || window.innerHeight);
    if (nextWidth === width && nextHeight === height) return;
    width = nextWidth;
    height = nextHeight;
    camera.aspect = width / height;
    camera.fov = lensFor(camera.aspect);
    camera.updateProjectionMatrix();
    apply();
  };
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize);
  observer?.observe(container);
  window.addEventListener('resize', resize);

  return {
    renderer,
    scene,
    camera,
    keyLight,
    quality,
    render: (dt: number) => {
      composer.render(dt);
      if (deviceRatio() !== drawnRatio || controller.push(dt * 1000)) apply();
    },
    resize,
    setBloom: (enabled: boolean | null) => {
      bloomOverride = enabled;
      bloom.enabled = enabled ?? quality.bloom;
    },
    dispose: () => {
      observer?.disconnect();
      window.removeEventListener('resize', resize);
      for (const pass of [bloom, output]) pass.dispose();
      composer.dispose();
      environment.dispose();
      scene.traverse((object) => {
        const mesh = object as THREE.Mesh;
        mesh.geometry?.dispose();
        const material = mesh.material;
        if (!material) return;
        for (const each of Array.isArray(material) ? material : [material]) each.dispose();
      });
      renderer.dispose();
      canvas.remove();
    },
  };
}
