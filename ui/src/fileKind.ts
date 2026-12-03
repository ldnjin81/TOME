/** What kind of file a path is, for its badge colour: Unreal asset, image, sound, mesh or other. */
export function fileKind(path: string) {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  if (['uasset', 'umap'].includes(ext)) return 'unreal';
  if (['png', 'jpg', 'jpeg', 'tga', 'psd', 'webp', 'exr'].includes(ext)) return 'image';
  if (['wav', 'mp3', 'ogg', 'flac'].includes(ext)) return 'sound';
  if (['fbx', 'obj', 'glb', 'gltf', 'blend'].includes(ext)) return 'mesh';
  return 'code';
}

/** The extension shown on the badge (at most 4 letters). */
export function fileExt(path: string) {
  const name = path.split('/').pop() ?? path;
  return name.includes('.') ? (name.split('.').pop() ?? '').slice(0, 4) : '';
}
