/**
 * Every material of the set and of the printer. All textures are painted on canvases
 * in code, so there are no image files; outside a browser the textures are simply skipped.
 */
import * as THREE from 'three';
import type { MaterialLibrary } from '../core/types.ts';

type Painter = (context: CanvasRenderingContext2D, size: number) => void;

/** Deterministic hash noise in [0, 1): the same texture every time. */
function noise(x: number, y: number): number {
  const value = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return value - Math.floor(value);
}

function paintBrushed(context: CanvasRenderingContext2D, size: number): void {
  for (let y = 0; y < size; y++) {
    const level = 150 + Math.floor(noise(1, y) * 70);
    context.fillStyle = `rgb(${level}, ${level}, ${level})`;
    context.fillRect(0, y, size, 1);
  }
  context.globalAlpha = 0.14;
  for (let i = 0; i < 300; i++) {
    const level = noise(i, 11) > 0.5 ? 255 : 50;
    context.fillStyle = `rgb(${level}, ${level}, ${level})`;
    context.fillRect(Math.floor(noise(i, 3) * size), Math.floor(noise(i, 7) * size), 30 + Math.floor(noise(i, 5) * 220), 1);
  }
  context.globalAlpha = 1;
}

function paintPei(context: CanvasRenderingContext2D, size: number): void {
  context.fillStyle = '#0e0f12';
  context.fillRect(0, 0, size, size);
  for (let i = 0; i < 5200; i++) {
    const tone = 38 + Math.floor(noise(i, 41) * 70);
    context.fillStyle = `rgb(${tone}, ${tone + 3}, ${tone + 9})`;
    context.beginPath();
    context.arc(noise(i, 21) * size, noise(i, 33) * size, 0.5 + noise(i, 51) * 1.4, 0, Math.PI * 2);
    context.fill();
  }
}

function paintGrooves(context: CanvasRenderingContext2D, size: number): void {
  context.fillStyle = '#a0a0a0';
  context.fillRect(0, 0, size, size);
  context.strokeStyle = '#3c3c3c';
  context.lineWidth = 3;
  for (let i = -size; i < size * 2; i += 8) {
    context.beginPath();
    context.moveTo(i, 0);
    context.lineTo(i + size, size);
    context.stroke();
  }
}

function canvasTexture(size: number, paint: Painter, colorSpace: THREE.ColorSpace | null): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return null;
  paint(context, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 4;
  if (colorSpace !== null) texture.colorSpace = colorSpace;
  return texture;
}

export function createMaterials(): MaterialLibrary {
  const brushed = canvasTexture(512, paintBrushed, null);
  const pei = canvasTexture(512, paintPei, THREE.SRGBColorSpace);
  const grooves = canvasTexture(64, paintGrooves, null);
  if (brushed) brushed.repeat.set(2, 6);
  if (pei) pei.repeat.set(4, 4);
  if (grooves) grooves.repeat.set(1, 60);

  // Black anodised extrusion: dark enough to read as black, light enough that its faces
  // part from a dark floor. Half metal, so its shape comes from the lights and not only
  // from reflections.
  const aluBlack = new THREE.MeshStandardMaterial({ color: '#35373d', metalness: 0.45, roughness: 0.6 });
  // Steel is satin, not a mirror: mirrors catch the studio lights and flare.
  const steelDark = new THREE.MeshStandardMaterial({ color: '#8f939a', metalness: 1, roughness: 0.55, envMapIntensity: 0.35 });
  if (brushed) aluBlack.roughnessMap = brushed;
  if (grooves) steelDark.roughnessMap = grooves;
  const bedPlate = new THREE.MeshPhysicalMaterial({
    color: pei ? '#ffffff' : '#15171b',
    // A powder-coated sheet: dielectric, fairly matte, with a soft sheen rather than a mirror.
    metalness: 0.05,
    roughness: 0.62,
    clearcoat: 0.22,
    clearcoatRoughness: 0.42,
  });
  if (pei) bedPlate.map = pei;
  // A shader is built for the textures a material has when it is first used.
  for (const material of [aluBlack, steelDark, bedPlate]) material.needsUpdate = true;

  const materials = {
    aluBlack,
    // Satin rather than polished: polished metal turns the studio lights into flares.
    steel: new THREE.MeshStandardMaterial({ color: '#b9bcc2', metalness: 1, roughness: 0.6, envMapIntensity: 0.3 }),
    steelDark,
    plasticBlack: new THREE.MeshStandardMaterial({ color: '#1b1c20', metalness: 0.05, roughness: 0.6 }),
    accentOrange: new THREE.MeshStandardMaterial({ color: '#f2a23b', metalness: 0, roughness: 0.42 }),
    bedPlate,
    rubber: new THREE.MeshStandardMaterial({ color: '#0c0c0e', metalness: 0, roughness: 0.92 }),
    brass: new THREE.MeshStandardMaterial({ color: '#c9973f', metalness: 1, roughness: 0.4, envMapIntensity: 0.7 }),
  };
  const dispose = (): void => {
    for (const material of Object.values(materials)) material.dispose();
    for (const texture of [brushed, pei, grooves]) texture?.dispose();
  };
  return { ...materials, dispose };
}

/** Extruded plastic: the spool's winding, the filament strand and the printed part. */
export function createFilamentMaterial(color: string): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color,
    metalness: 0,
    roughness: 0.36,
    clearcoat: 0.55,
    clearcoatRoughness: 0.35,
    sheen: 0.25,
    sheenRoughness: 0.6,
    sheenColor: new THREE.Color('#ffffff'),
    envMapIntensity: 0.9,
  });
}
