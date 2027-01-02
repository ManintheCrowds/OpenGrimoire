'use client';

import { Component, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls, OrthographicCamera, PerspectiveCamera, useAnimations, useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { AgentSpriteState } from '@/components/agent-sprite/AgentSprite';
import {
  detailState,
  type BuilderDetailManifest,
  type BuilderDetailMode,
  type BuilderLightDir,
} from './builderDetail';
import type { BotDesignFinish, BotDesignPalette } from '@/lib/bots/design-schema';
import type { FolioDetailResolution } from './folioDetailRegistry';
import { RELIT_FRAGMENT_SHADER, RELIT_VERTEX_SHADER } from './relitShader';

const BACKGROUND = '#070606';
const CROSSFADE_SECONDS = 0.12;

type CanvasMode = Exclude<BuilderDetailMode, 'pixel'>;

type LoadedMaps = {
  albedo: THREE.Texture;
  normal: THREE.Texture;
  orm: THREE.Texture;
  height: THREE.Texture;
};

function configureMap(texture: THREE.Texture, colorSpace: THREE.ColorSpace) {
  texture.colorSpace = colorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

function disposeMaps(maps: LoadedMaps | null) {
  if (!maps) return;
  maps.albedo.dispose();
  maps.normal.dispose();
  maps.orm.dispose();
  maps.height.dispose();
}

function emissionHex(manifest: BuilderDetailManifest, state: AgentSpriteState, accentHex: string): string {
  return detailState(manifest, state).coreEmissionHex || accentHex;
}

const FINISH_PRESET: Record<BotDesignFinish, { roughness: number; metalness: number }> = {
  matte: { roughness: 0.86, metalness: 0.06 },
  satin: { roughness: 0.48, metalness: 0.18 },
  metallic: { roughness: 0.24, metalness: 0.82 },
  arcane: { roughness: 0.34, metalness: 0.42 },
};

function RelitScene({
  manifest,
  accentHex,
  state,
  frozen,
  grayscale,
  lightDir,
  tintStrength,
  palette,
  onError,
}: {
  manifest: BuilderDetailManifest;
  accentHex: string;
  state: AgentSpriteState;
  frozen: boolean;
  grayscale: boolean;
  lightDir: BuilderLightDir;
  tintStrength: number;
  palette: BotDesignPalette | null;
  onError: () => void;
}) {
  const sprite = detailState(manifest, state);
  const materialRef = useRef<THREE.ShaderMaterial>(null);
  const elapsed = useRef(0);
  const frameRef = useRef(sprite.reducedMotionFrame);
  const onErrorRef = useRef(onError);
  const [maps, setMaps] = useState<LoadedMaps | null>(null);
  const { invalidate } = useThree();
  onErrorRef.current = onError;
  const light = useMemo(
    () => new THREE.Vector3(lightDir.x, lightDir.y, lightDir.z).normalize(),
    [lightDir.x, lightDir.y, lightDir.z],
  );
  const stateCore = emissionHex(manifest, state, accentHex);
  const coreHex =
    state === 'threshold' || state === 'fracture' || tintStrength <= 0 || !palette
      ? stateCore
      : palette.emissive;

  useEffect(() => {
    elapsed.current = 0;
    frameRef.current = sprite.reducedMotionFrame;
  }, [state, sprite.reducedMotionFrame]);

  useEffect(() => {
    let cancelled = false;
    const loader = new THREE.TextureLoader();
    const load = (url: string, colorSpace: THREE.ColorSpace) =>
      loader.loadAsync(url).then((texture) => configureMap(texture, colorSpace));

    Promise.all([
      load(sprite.maps.albedo, THREE.SRGBColorSpace),
      load(sprite.maps.normal, THREE.NoColorSpace),
      load(sprite.maps.orm, THREE.NoColorSpace),
      load(sprite.maps.height, THREE.NoColorSpace),
    ])
      .then(([albedo, normal, orm, height]) => {
        if (cancelled) {
          albedo.dispose();
          normal.dispose();
          orm.dispose();
          height.dispose();
          return;
        }
        setMaps({ albedo, normal, orm, height });
        invalidate();
      })
      .catch(() => {
        if (!cancelled) onErrorRef.current();
      });

    return () => {
      cancelled = true;
    };
  }, [invalidate, sprite.maps.albedo, sprite.maps.height, sprite.maps.normal, sprite.maps.orm]);

  useEffect(() => () => disposeMaps(maps), [maps]);

  const uniforms = useMemo(
    () => ({
      uAlbedo: { value: maps?.albedo ?? null },
      uNormal: { value: maps?.normal ?? null },
      uOrm: { value: maps?.orm ?? null },
      uHeight: { value: maps?.height ?? null },
      uAtlasSize: { value: new THREE.Vector2(manifest.columns * manifest.cellWidth, manifest.rows * manifest.cellHeight) },
      uGrid: { value: new THREE.Vector2(manifest.columns, manifest.rows) },
      uFrame: { value: sprite.reducedMotionFrame },
      uLightDir: { value: light.clone() },
      uLightColor: { value: new THREE.Color('#F0D7A2') },
      uCoreColor: { value: new THREE.Color(coreHex) },
      uRimColor: { value: new THREE.Color(accentHex) },
      uBackground: { value: new THREE.Color(BACKGROUND) },
      uParallax: { value: 0.035 },
      uGrayscale: { value: grayscale ? 1 : 0 },
      uTintStrength: { value: tintStrength },
      uTintPrimary: { value: new THREE.Color(palette?.primary ?? '#FFFFFF') },
      uTintAccent: { value: new THREE.Color(palette?.accent ?? accentHex) },
    }),
    [accentHex, coreHex, grayscale, light, manifest.cellHeight, manifest.cellWidth, manifest.columns, manifest.rows, maps, palette, sprite.reducedMotionFrame, tintStrength],
  );

  useFrame((_, delta) => {
    const material = materialRef.current;
    if (!material || !maps) return;
    if (frozen) {
      frameRef.current = sprite.reducedMotionFrame;
    } else {
      elapsed.current += delta;
      frameRef.current = Math.floor(elapsed.current * sprite.fps) % sprite.frames;
    }
    material.uniforms.uFrame.value = frameRef.current;
    material.uniforms.uLightDir.value.copy(light);
    material.uniforms.uGrayscale.value = grayscale ? 1 : 0;
    material.uniforms.uAlbedo.value = maps.albedo;
    material.uniforms.uNormal.value = maps.normal;
    material.uniforms.uOrm.value = maps.orm;
    material.uniforms.uHeight.value = maps.height;
    material.uniforms.uCoreColor.value = new THREE.Color(coreHex);
    material.uniforms.uRimColor.value = new THREE.Color(accentHex);
    material.uniforms.uTintStrength.value = tintStrength;
    material.uniforms.uTintPrimary.value = new THREE.Color(palette?.primary ?? '#FFFFFF');
    material.uniforms.uTintAccent.value = new THREE.Color(palette?.accent ?? accentHex);
  });

  useEffect(() => {
    invalidate();
  }, [frozen, grayscale, invalidate, light, maps, state]);

  return (
    <>
      <OrthographicCamera makeDefault position={[0, 0, 2]} zoom={1} left={-1} right={1} top={1} bottom={-1} near={0.1} far={10} />
      <mesh>
        <planeGeometry args={[2, 2]} />
        {maps ? (
          <shaderMaterial
            ref={materialRef}
            uniforms={uniforms}
            vertexShader={RELIT_VERTEX_SHADER}
            fragmentShader={RELIT_FRAGMENT_SHADER}
            toneMapped
          />
        ) : (
          <meshBasicMaterial color={BACKGROUND} />
        )}
      </mesh>
    </>
  );
}

function cloneModel(scene: THREE.Object3D) {
  const cloned = scene.clone(true);
  cloned.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map((material) => material.clone());
    } else if (mesh.material) {
      mesh.material = mesh.material.clone();
    }
  });
  return cloned;
}

function materialHasEmission(material: THREE.Material): boolean {
  if (!('emissive' in material)) return false;
  const emissive = (material as THREE.MeshStandardMaterial).emissive;
  if (!emissive) return false;
  return material.name === 'Core' || emissive.r + emissive.g + emissive.b > 0.01;
}

function tintEmission(root: THREE.Object3D, hex: string) {
  const color = new THREE.Color(hex);
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      if (!material || !materialHasEmission(material)) continue;
      const standard = material as THREE.MeshStandardMaterial;
      standard.emissive.copy(color);
      if (!standard.emissiveIntensity) standard.emissiveIntensity = 1.35;
      material.needsUpdate = true;
    }
  });
}

function materialRole(name: string): 'primary' | 'secondary' | 'accent' | 'emissive' {
  const key = name.toLowerCase();
  if (/(glow|core|led|lamp|visor|molten|ember|screen|emiss)/.test(key)) return 'emissive';
  if (/(gold|brass|copper|accent|plume|patch|bright)/.test(key)) return 'accent';
  if (/(chrome|silver|steel|alum|trim|fin)/.test(key)) return 'secondary';
  return 'primary';
}

function applyDesignTint(
  root: THREE.Object3D,
  palette: BotDesignPalette | null,
  finish: BotDesignFinish | null,
  tintStrength: number,
) {
  if (!palette || tintStrength <= 0) return;
  const finishPreset = finish ? FINISH_PRESET[finish] : null;
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      if (!material || !('color' in material)) continue;
      const standard = material as THREE.MeshStandardMaterial;
      const role = materialRole(material.name || '');
      const hex =
        role === 'emissive' ? palette.emissive
        : role === 'accent' ? palette.accent
        : role === 'secondary' ? palette.secondary
        : palette.primary;
      standard.color.set(hex);
      if (role === 'emissive' && standard.emissive) standard.emissive.set(palette.emissive);
      if (finishPreset) {
        if ('roughness' in standard) standard.roughness = finishPreset.roughness;
        if ('metalness' in standard) standard.metalness = finishPreset.metalness;
      }
      material.needsUpdate = true;
    }
  });
}

function fitModel(root: THREE.Object3D) {
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 0.001);
  root.position.sub(center);
  root.scale.setScalar(1.55 / maxDim);
}

function ModelEnvironment() {
  const { gl, scene, invalidate } = useThree();
  useLayoutEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const env = pmrem.fromScene(room, 0.04);
    const previous = scene.environment;
    scene.environment = env.texture;
    invalidate();
    return () => {
      scene.environment = previous;
      env.texture.dispose();
      pmrem.dispose();
    };
  }, [gl, invalidate, scene]);
  return null;
}

function LookAtOrigin() {
  const { camera } = useThree();
  useLayoutEffect(() => {
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
  }, [camera]);
  return null;
}

function ModelScene({
  modelUrl,
  manifest,
  accentHex,
  state,
  frozen,
  tintStrength,
  palette,
  finish,
}: {
  modelUrl: string;
  manifest: BuilderDetailManifest;
  accentHex: string;
  state: AgentSpriteState;
  frozen: boolean;
  tintStrength: number;
  palette: BotDesignPalette | null;
  finish: BotDesignFinish | null;
}) {
  const group = useRef<THREE.Group>(null);
  const { scene, animations } = useGLTF(modelUrl);
  const cloned = useMemo(() => cloneModel(scene), [scene]);
  const { actions, mixer } = useAnimations(animations, group);
  const previous = useRef<THREE.AnimationAction | null>(null);
  const { invalidate } = useThree();
  const clip = detailState(manifest, state).clip;
  const coreHex = emissionHex(manifest, state, accentHex);

  useLayoutEffect(() => {
    fitModel(cloned);
    applyDesignTint(cloned, palette, finish, tintStrength);
    tintEmission(cloned, state === 'threshold' || state === 'fracture' ? coreHex : (tintStrength > 0 && palette ? palette.emissive : coreHex));
  }, [cloned, coreHex, finish, palette, state, tintStrength]);

  useEffect(() => {
    applyDesignTint(cloned, palette, finish, tintStrength);
    tintEmission(cloned, state === 'threshold' || state === 'fracture' ? coreHex : (tintStrength > 0 && palette ? palette.emissive : coreHex));
    invalidate();
  }, [cloned, coreHex, finish, invalidate, palette, state, tintStrength]);

  useEffect(() => {
    const next = actions[clip];
    if (!next) return;
    next.enabled = true;
    next.setLoop(THREE.LoopRepeat, Infinity);
    next.clampWhenFinished = false;
    if (frozen) {
      mixer.stopAllAction();
      next.reset();
      next.play();
      next.paused = true;
      next.time = 0;
      mixer.update(0);
      previous.current = next;
      invalidate();
      return;
    }
    next.paused = false;
    if (previous.current && previous.current !== next) {
      next.reset().play();
      previous.current.crossFadeTo(next, CROSSFADE_SECONDS, false);
    } else {
      next.reset().fadeIn(CROSSFADE_SECONDS).play();
    }
    previous.current = next;
    return () => {
      next.fadeOut(CROSSFADE_SECONDS);
    };
  }, [actions, clip, frozen, invalidate, mixer]);

  return (
    <>
      <PerspectiveCamera makeDefault fov={35} position={[1.55, 1.05, 2.15]} near={0.1} far={20} />
      <LookAtOrigin />
      <ambientLight intensity={0.28} />
      <directionalLight position={[-2.4, 2.8, 2.2]} intensity={1.35} color="#F0D7A2" />
      <ModelEnvironment />
      <group ref={group}>
        <primitive object={cloned} />
      </group>
      <OrbitControls
        enableZoom={false}
        enablePan={false}
        autoRotate={false}
        enableDamping={!frozen}
        minPolarAngle={Math.PI / 3.4}
        maxPolarAngle={Math.PI / 1.85}
      />
    </>
  );
}

class CanvasErrorBoundary extends Component<
  { onError: () => void; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function BuilderDetailCanvas({
  detail,
  mode,
  state,
  frozen,
  grayscale,
  lightDir,
  tintStrength = 0,
  palette = null,
  finish = null,
  onError,
}: {
  detail: FolioDetailResolution;
  mode: CanvasMode;
  state: AgentSpriteState;
  frozen: boolean;
  grayscale: boolean;
  lightDir: BuilderLightDir;
  tintStrength?: number;
  palette?: BotDesignPalette | null;
  finish?: BotDesignFinish | null;
  onError: () => void;
}) {
  return (
    <CanvasErrorBoundary onError={onError}>
      <Canvas
        frameloop={frozen ? 'demand' : 'always'}
        dpr={[1, 2]}
        gl={{ antialias: true, alpha: false, powerPreference: 'high-performance' }}
        onCreated={({ gl }) => {
          gl.setClearColor(BACKGROUND, 1);
          gl.toneMapping = THREE.ACESFilmicToneMapping;
          gl.outputColorSpace = THREE.SRGBColorSpace;
        }}
        style={{ width: '100%', height: '100%', display: 'block' }}
      >
        <Suspense fallback={null}>
          {mode === 'relit' ? (
            <RelitScene
              manifest={detail.manifest}
              accentHex={detail.accentHex}
              state={state}
              frozen={frozen}
              grayscale={grayscale}
              lightDir={lightDir}
              tintStrength={tintStrength}
              palette={palette}
              onError={onError}
            />
          ) : (
            <ModelScene
              modelUrl={detail.modelUrl}
              manifest={detail.manifest}
              accentHex={detail.accentHex}
              state={state}
              frozen={frozen}
              tintStrength={tintStrength}
              palette={palette}
              finish={finish}
            />
          )}
        </Suspense>
      </Canvas>
    </CanvasErrorBoundary>
  );
}
