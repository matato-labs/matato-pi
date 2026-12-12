import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

// Use tsarch's pinned compiler; root TypeScript 7 does not expose this parser.
import ts from 'tsarch/node_modules/typescript';

import { dependencies } from './dependencies.ts';

export type ModuleEdge = { source: string; target: string; runtime: boolean };

export type SourceGraph = { files: Array<string>; edges: Array<ModuleEdge> };

function matchesAlias(specifier: string, pattern: string): boolean {
  const star = pattern.indexOf('*');

  if (star < 0) return specifier === pattern;

  return (
    specifier.startsWith(pattern.slice(0, star)) && specifier.endsWith(pattern.slice(star + 1))
  );
}

function localModule(specifier: string, aliases: Array<string>): boolean {
  return (
    specifier.startsWith('.') ||
    isAbsolute(specifier) ||
    aliases.some((pattern) => matchesAlias(specifier, pattern)) ||
    specifier.startsWith('src/') ||
    specifier.startsWith('#')
  );
}

export function readGraph(configPath: string): SourceGraph {
  configPath = resolve(configPath);
  const root = dirname(configPath);
  const label = (path: string) => relative(root, path).split(sep).join('/');
  const project = ts.getParsedCommandLineOfConfigFile(
    configPath,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
      },
    },
  );

  if (!project) throw new Error(`Cannot read ${configPath}`);
  if (project.errors.length) {
    const messages = project.errors.map((error) =>
      ts.flattenDiagnosticMessageText(error.messageText, '\n'),
    );

    throw new Error(messages.join('\n'));
  }
  const isSource = (file: string) => label(file).startsWith('src/') && /\.tsx?$/.test(file);
  const files = project.fileNames.filter(isSource);

  if (!files.length) throw new Error(`No source TS/TSX files in ${configPath}`);
  const options = project.options;
  const cache = ts.createModuleResolutionCache(root, (path) => path, options);
  const aliases = Object.keys(options.paths ?? {});
  const edges: Array<ModuleEdge> = [];
  const seen = new Set(files);

  function addSource(file: string): void {
    if (!isSource(file) || seen.has(file)) return;
    seen.add(file);
    files.push(file);
  }

  function targetFor(specifier: string, file: string): string {
    // Vite emits a bundled URL for worker imports. Check the source dependency as well.
    const module = specifier.replace(/\?worker&url$/, '');
    const resolved = ts.resolveModuleName(module, file, options, ts.sys, cache).resolvedModule;

    if (resolved?.isExternalLibraryImport) return specifier;
    if (resolved) {
      addSource(resolved.resolvedFileName);

      return label(resolved.resolvedFileName);
    }
    const local = specifier.startsWith('.') || isAbsolute(specifier);
    const asset = resolve(dirname(file), specifier);

    // TypeScript does not resolve assets such as CSS; still require the local file to exist.
    if (local && ts.sys.fileExists(asset)) return label(asset);
    if (localModule(specifier, aliases)) {
      throw new Error(
        `module resolution: ${label(file)} -> ${specifier} (unresolved local module)`,
      );
    }

    return specifier;
  }

  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);

    const sourceEdges = dependencies(source).map(({ specifier, runtime }) => ({
      source: label(file),
      target: targetFor(specifier, file),
      runtime,
    }));

    edges.push(...sourceEdges);
  }

  return { files: files.map(label), edges };
}

export function runtimeCycles(graph: SourceGraph): Array<string> {
  const adjacent = new Map(graph.files.map((file) => [file, new Set<string>()]));

  for (const edge of graph.edges) {
    if (edge.runtime && adjacent.has(edge.target)) adjacent.get(edge.source)?.add(edge.target);
  }
  const visited = new Set<string>();
  const active = new Set<string>();
  const path: Array<string> = [];
  const cycles: Array<string> = [];

  function visit(file: string): void {
    if (active.has(file)) {
      cycles.push(`runtime file cycles: ${[...path.slice(path.indexOf(file)), file].join(' -> ')}`);

      return;
    }
    if (visited.has(file)) return;
    visited.add(file);
    active.add(file);
    path.push(file);
    for (const target of adjacent.get(file) ?? []) visit(target);
    path.pop();
    active.delete(file);
  }

  for (const file of graph.files) visit(file);

  return cycles;
}
