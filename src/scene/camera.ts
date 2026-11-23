/**
 * The camera: an orbit the viewer can grab, four composed shots, and a director that
 * moves between them slowly for as long as nobody is touching the mouse.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RIG } from '../core/constants.ts';
import type { CameraRig, CameraShot } from '../core/types.ts';

interface Shot {
  radius: number;
  polar: number;
  azimuth: number;
  /** How far above the orbit target (or the follow point) the shot aims, in scene units. */
  lift: number;
}

const DEG = Math.PI / 180;

/** Where each shot puts the camera around what it looks at. The lens is 34 degrees. */
const SHOTS: Record<CameraShot, Shot> = {
  // The whole machine from the front right, spool included.
  hero: { radius: 138, polar: 70 * DEG, azimuth: 34 * DEG, lift: 11 },
  // The bed from the front left: close enough to read the layers, wide enough to see the
  // head travel. The print is what people came for, so it is aimed at the bed, not at the
  // machine, and the director lingers here.
  front: { radius: 58, polar: 64 * DEG, azimuth: -36 * DEG, lift: 3.4 },
  // Tilted from straight down, because the spool arm hangs over the bed and would fill the view.
  top: { radius: 46, polar: 34 * DEG, azimuth: 0, lift: 0 },
  // Above the hotend and a little in front of it, aimed just above the tip: the fans flank
  // the nozzle instead of hiding it, and the tip with the layer under it stays in frame.
  nozzle: { radius: 15.5, polar: 58 * DEG, azimuth: -26 * DEG, lift: 0.6 },
};

/** The director's running order: shot, then how long it holds it. */
const DIRECTOR: ReadonlyArray<{ shot: CameraShot; seconds: number }> = [
  // The whole machine while it homes and heats, the bed once there is a print to watch.
  { shot: 'hero', seconds: 12 },
  { shot: 'front', seconds: 22 },
  { shot: 'nozzle', seconds: 12 },
  { shot: 'front', seconds: 16 },
  { shot: 'top', seconds: 7 },
  { shot: 'hero', seconds: 9 },
];

/** Below this width the interface stacks: a toolbar on top and a card along the bottom. */
const NARROW_WIDTH = 761;
/** How much closer each shot goes on a narrow screen, where the lens opens and the printer shrinks. */
const NARROW_RADIUS: Record<CameraShot, number> = { hero: 0.74, front: 0.8, top: 0.75, nozzle: 0.9 };
/** The card along the bottom of a narrow screen hides this share of the picture, which is raised by as much. */
const NARROW_RAISE = 0.079;

/** Seconds a glide from one shot to the next takes. */
const GLIDE_SECONDS = 1.5;
/** Seconds after the viewer lets go before the director takes over again. */
const RESUME_SECONDS = 9;
/** One revolution in about 100 seconds (2.0 would be 30). */
const ORBIT_SPEED = 0.6;
/** How quickly the close-up catches up with the nozzle. */
const FOLLOW_RATE = 6;

const lerp = (from: number, to: number, t: number): number => from + (to - from) * t;
const easeInOut = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
/** The short way round a circle. */
const wrap = (angle: number): number => Math.atan2(Math.sin(angle), Math.cos(angle));

export function createCameraRig(camera: THREE.PerspectiveCamera, domElement: HTMLElement, orbitTarget: THREE.Vector3): CameraRig {
  const controls = new OrbitControls(camera, domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minDistance = 8;
  controls.maxDistance = 220;
  controls.minPolarAngle = 0.05;
  controls.maxPolarAngle = 1.52;
  controls.rotateSpeed = 0.7;
  controls.zoomSpeed = 0.8;
  controls.autoRotateSpeed = ORBIT_SPEED;
  controls.target.copy(orbitTarget);

  let auto = false;
  let current: CameraShot = 'hero';
  let directorAt = 0;
  let glide = 0;
  let held = 0;
  let resume = 0;
  let dragging = false;
  let following = false;

  // Scratch objects: nothing in the frame loop allocates.
  const followInput = new THREE.Vector3();
  const follow = new THREE.Vector3();
  const fromTarget = new THREE.Vector3();
  const goalPosition = new THREE.Vector3();
  const goalTarget = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const fromSphere = new THREE.Spherical();
  const goalSphere = new THREE.Spherical();
  const nowSphere = new THREE.Spherical();

  const isNarrow = (): boolean => (domElement.clientWidth || window.innerWidth) < NARROW_WIDTH;
  let narrow = isNarrow();
  // A fraction of the frame, not pixels, so it holds at any window size.
  const raisePicture = (raised: boolean): void => {
    if (!raised) {
      camera.clearViewOffset();
      return;
    }
    // setViewOffset writes the camera's aspect from its first two arguments, so they carry
    // the real one: passing 1 and 1 here squared the picture on every phone.
    camera.setViewOffset(camera.aspect, 1, 0, NARROW_RAISE, camera.aspect, 1);
  };
  raisePicture(narrow);

  const goalFor = (shot: CameraShot, position: THREE.Vector3, target: THREE.Vector3): void => {
    const settings = SHOTS[shot];
    // From above and from the bed shot, the bed is the subject; up close, the nozzle;
    // otherwise the whole machine.
    if (shot === 'top') target.set(orbitTarget.x, RIG.bedSurfaceY + 2, orbitTarget.z);
    else if (shot === 'front') target.set(orbitTarget.x, RIG.bedSurfaceY, orbitTarget.z);
    else if (shot === 'nozzle' && following) target.copy(follow);
    else target.copy(orbitTarget);
    target.y += settings.lift;
    const radius = settings.radius * (narrow ? NARROW_RADIUS[shot] : 1);
    position.setFromSphericalCoords(radius, settings.polar, settings.azimuth).add(target);
  };

  const setShot = (shot: CameraShot, immediate = false): void => {
    current = shot;
    directorAt = DIRECTOR.findIndex((entry) => entry.shot === shot);
    held = 0;
    goalFor(shot, goalPosition, goalTarget);
    if (immediate) {
      glide = 0;
      controls.target.copy(goalTarget);
      camera.position.copy(goalPosition);
      controls.update();
      return;
    }
    fromTarget.copy(controls.target);
    fromSphere.setFromVector3(offset.copy(camera.position).sub(fromTarget));
    goalSphere.setFromVector3(offset.copy(goalPosition).sub(goalTarget));
    glide = 1;
  };

  controls.addEventListener('start', () => {
    dragging = true;
    glide = 0; // the viewer is flying now
  });
  controls.addEventListener('end', () => {
    dragging = false;
    resume = RESUME_SECONDS;
  });

  /** Keeps the picture clear of the interface when the window changes shape. */
  const fitFrame = (): void => {
    const next = isNarrow();
    if (next === narrow) return;
    narrow = next;
    raisePicture(narrow);
    setShot(current);
  };
  // Only when the window changes shape: reading the layout every frame would not be free.
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fitFrame);
  observer?.observe(domElement);
  window.addEventListener('resize', fitFrame);

  return {
    controls,
    get shot() {
      return current;
    },
    get auto() {
      return auto;
    },
    setShot,
    setAuto: (enabled: boolean) => {
      auto = enabled;
      if (!enabled) controls.autoRotate = false;
    },
    setFollowPoint: (point: THREE.Vector3 | null) => {
      if (point) {
        if (!following) follow.copy(point);
        followInput.copy(point);
        following = true;
      } else {
        following = false;
      }
    },
    update: (dt: number) => {
      const step = Math.min(Math.max(dt, 0), 0.1);
      if (following) follow.lerp(followInput, 1 - Math.exp(-FOLLOW_RATE * step));

      // The director waits while the viewer is in charge, and for a while after.
      const viewerDrives = dragging || resume > 0;
      const gliding = glide > 0;
      controls.autoRotate = auto && !viewerDrives && !gliding;
      if (auto && !viewerDrives && !gliding) {
        held += step;
        const entry = DIRECTOR[directorAt];
        if (entry && held >= entry.seconds) {
          directorAt = (directorAt + 1) % DIRECTOR.length;
          setShot(DIRECTOR[directorAt].shot);
        }
      }

      if (glide > 0) {
        glide = Math.max(0, glide - step / GLIDE_SECONDS);
        const t = easeInOut(1 - glide);
        if (current === 'nozzle') goalFor('nozzle', goalPosition, goalTarget);
        nowSphere.radius = lerp(fromSphere.radius, goalSphere.radius, t);
        nowSphere.phi = lerp(fromSphere.phi, goalSphere.phi, t);
        nowSphere.theta = fromSphere.theta + wrap(goalSphere.theta - fromSphere.theta) * t;
        controls.target.lerpVectors(fromTarget, goalTarget, t);
        camera.position.setFromSpherical(nowSphere).add(controls.target);
      }
      controls.update();
      if (resume > 0) resume = Math.max(0, resume - step);
    },
    dispose: () => {
      observer?.disconnect();
      window.removeEventListener('resize', fitFrame);
      controls.dispose();
    },
  };
}
