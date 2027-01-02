'use client';

import { Component, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls, OrthographicCamera, PerspectiveCamera, useAnimations, useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { AgentSpriteState } from '@/components/agent-sprite/AgentSprite';
import {
  BUILDER_MODEL_URL,
  builderDetailManifest,
  builderDetailState,
  type BuilderDetailMode,
  type BuilderLightDir,
} from './builderDetail';
import { RELIT_FRAGMENT_SHADER, RELIT_VERTEX_SHADER } from './relitShader';

const CORE_GOLD = '#E6C76E';
const CORE_FRACTURE = '#D97736';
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

function RelitScene({
  state,
  frozen,
  grayscale,
  lightDir,
  onError,
}: {
  state: AgentSpriteState;
  frozen: boolean;
  grayscale: boolean;
  lightDir: BuilderLightDir;
  onError: () => void;
}) {
  const sprite = builderDetailState(state);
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
      uAtlasSize: { value: new THREE.Vector2(builderDetailManifest.columns * builderDetailManifest.cellWidth, builderDetailManifest.rows * builderDetailManifest.cellHeight) },
      uGrid: { value: new THREE.Vector2(builderDetailManifest.columns, builderDetailManifest.rows) },
      uFrame: { value: sprite.reducedMotionFrame },
      uLightDir: { value: light.clone() },
      uLightColor: { value: new THREE.Color('#F0D7A2') },
      uCoreColor: { value: new THREE.Color(state === 'fracture' ? CORE_FRACTURE : sprite.coreEmissionHex || CORE_GOLD) },
      uRimColor: { value: new THREE.Color('#E6C76E') },
      uBackground: { value: new THREE.Color(BACKGROUND) },
      uParallax: { value: 0.035 },
      uGrayscale: { value: grayscale ? 1 : 0 },
    }),
    [grayscale, light, maps, sprite.coreEmissionHex, sprite.reducedMotionFrame, state],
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

function tintCore(root: THREE.Object3D, state: AgentSpriteState) {
  const color = new THREE.Color(state === 'fracture' ? CORE_FRACTURE : CORE_GOLD);
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      if (material && material.name === 'Core' && 'emissive' in material) {
        (material as THREE.MeshStandardMaterial).emissive.copy(color);
        (material as THREE.MeshStandardMaterial).emissiveIntensity = 1.35;
        material.needsUpdate = true;
      }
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
  state,
  frozen,
}: {
  state: AgentSpriteState;
  frozen: boolean;
}) {
  const group = useRef<THREE.Group>(null);
  const { scene, animations } = useGLTF(BUILDER_MODEL_URL);
  const cloned = useMemo(() => cloneModel(scene), [scene]);
  const { actions, mixer } = useAnimations(animations, group);
  const previous = useRef<THREE.AnimationAction | null>(null);
  const { invalidate } = useThree();
  const clip = builderDetailState(state).clip;

  useLayoutEffect(() => {
    fitModel(cloned);
    tintCore(cloned, state);
  }, [cloned, state]);

  useEffect(() => {
    tintCore(cloned, state);
    invalidate();
  }, [cloned, invalidate, state]);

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
  mode,
  state,
  frozen,
  grayscale,
  lightDir,
  onError,
}: {
  mode: CanvasMode;
  state: AgentSpriteState;
  frozen: boolean;
  grayscale: boolean;
  lightDir: BuilderLightDir;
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
            <RelitScene state={state} frozen={frozen} grayscale={grayscale} lightDir={lightDir} onError={onError} />
          ) : (
            <ModelScene state={state} frozen={frozen} />
          )}
        </Suspense>
      </Canvas>
    </CanvasErrorBoundary>
  );
}
