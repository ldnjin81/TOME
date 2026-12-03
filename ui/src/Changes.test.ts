import { describe, expect, it } from 'vitest';
import { savedLayout, splitPath } from './Changes';
import { fileExt, fileKind } from './fileKind';

describe('changed files layout', () => {
  it('falls back to the list for anything not saved', () => {
    expect(savedLayout(null)).toBe('list');
    expect(savedLayout('tiles')).toBe('list');
    expect(savedLayout('grid')).toBe('grid');
    expect(savedLayout('compact')).toBe('compact');
  });
  it('splits a path into its name and folder', () => {
    expect(splitPath('Content/Maps/Main.umap')).toEqual({ name: 'Main.umap', folder: 'Content/Maps' });
    expect(splitPath('README.md')).toEqual({ name: 'README.md', folder: '' });
  });
  it('names the kind and extension of a file', () => {
    expect(fileKind('a/T_Rock.PNG')).toBe('image');
    expect(fileKind('Main.umap')).toBe('unreal');
    expect(fileExt('a.b/Makefile')).toBe('');
    expect(fileExt('x/model.gltf')).toBe('gltf');
  });
});
