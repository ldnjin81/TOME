/**
 * A source 3D model (glb, fbx, obj) turning on a turntable in the details, like Anchorpoint's
 * preview. Loaded on demand (import('./ModelViewer')), so three.js is not in the app's first
 * bundle. The file comes as a data URL from asset_media and is parsed in memory: no fetch, so
 * the page's CSP stays as it is. External textures are not looked for.
 */
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { t } from './i18n';

function bytes(dataUrl: string) {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out.buffer;
}

async function parse(kind: string, data: ArrayBuffer): Promise<THREE.Object3D> {
  if (kind === 'glb') return new Promise((resolve, reject) => new GLTFLoader().parse(data, '', (gltf) => resolve(gltf.scene), reject));
  if (kind === 'fbx') return new FBXLoader().parse(data, '');
  if (kind === 'obj') return new OBJLoader().parse(new TextDecoder().decode(data));
  throw new Error(`unsupported model: ${kind}`);
}

export interface ModelStats {
  meshes: number;
  triangles: number;
}

export default function ModelViewer({ src, kind, onStats }: { src: string; kind: string; onStats?: (stats: ModelStats) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const statsTo = useRef(onStats);
  statsTo.current = onStats;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let stopped = false;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x3a4458, 1.1));
    const sun = new THREE.DirectionalLight(0xffffff, 1.5);
    sun.position.set(3, 5, 4);
    scene.add(sun);
    const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    controls.autoRotate = !still;
    controls.autoRotateSpeed = 1.2;

    const resize = () => {
      const { width } = el.getBoundingClientRect();
      renderer.setSize(width, width, false);
      camera.aspect = 1;
      camera.updateProjectionMatrix();
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);

    let frame = 0;
    const loop = () => {
      if (stopped) return;
      controls.update();
      renderer.render(scene, camera);
      frame = requestAnimationFrame(loop);
    };

    parse(kind, bytes(src)).then((model) => {
      if (stopped) return;
      // Fit: centre the model and back the camera off to see all of it.
      const box = new THREE.Box3().setFromObject(model);
      const size = box.getSize(new THREE.Vector3());
      const centre = box.getCenter(new THREE.Vector3());
      model.position.sub(centre);
      const radius = Math.max(size.length() / 2, 1e-3);
      camera.near = radius / 100;
      camera.far = radius * 100;
      camera.position.set(radius * 1.6, radius * 1.0, radius * 1.9);
      camera.updateProjectionMatrix();
      controls.target.set(0, 0, 0);
      scene.add(model);
      let meshes = 0;
      let triangles = 0;
      model.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        meshes++;
        const g = mesh.geometry;
        // Source files often come without normals or with faces turned inward: show them anyway.
        if (!g.attributes.normal) g.computeVertexNormals();
        for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) m.side = THREE.DoubleSide;
        triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
      });
      statsTo.current?.({ meshes, triangles: Math.round(triangles) });
      loop();
    }, (e) => setError(String(e)));

    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      controls.dispose();
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) m.dispose();
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [src, kind]);

  return (
    <div className="model-viewer" ref={host} aria-label={t("3D 미리보기 — 끌어서 돌리고, 휠로 확대")}>
      {error && <p className="error-line">{t("모델을 읽지 못했습니다: {p0}", { p0: error })}</p>}
    </div>
  );
}
