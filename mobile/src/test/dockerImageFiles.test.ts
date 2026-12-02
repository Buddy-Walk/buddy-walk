import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import test from "node:test";
import ts from "typescript";

const mobile = resolve(__dirname, "../..");

/** Paths the Dockerfile copies to the same place, so relative imports still find them. */
function copiedPaths(): string[] {
  const dockerfile = readFileSync(join(mobile, "Dockerfile"), "utf8");
  return [...dockerfile.matchAll(/^COPY (\S+) (\S+)$/gm)]
    .filter(([, from, to]) => posix.normalize(from) === posix.normalize(to))
    .map(([, from]) => posix.normalize(from));
}

function resolveImport(importer: string, specifier: string): string {
  const path = resolve(dirname(importer), specifier);
  const file = [path, `${path}.ts`, join(path, "index.ts")]
    .find(candidate => existsSync(candidate) && statSync(candidate).isFile());
  assert.ok(file, `${importer} imports ${specifier}, which was not found`);
  return file;
}

/** Every local file the server loads, including the app files it shares. */
function serverFiles(): string[] {
  const files = new Set([join(mobile, "server/index.ts")]);
  for (const file of files) { // Also visits files added during the loop.
    // Compiling removes type-only imports, which the running server never loads.
    const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
    });
    for (const { fileName } of ts.preProcessFile(outputText, true, true).importedFiles) {
      if (fileName.startsWith(".")) files.add(resolveImport(file, fileName));
    }
  }
  return [...files].map(file => relative(mobile, file).split(sep).join("/"));
}

// The image holds only what the Dockerfile copies. If a file is missing, the new
// server cannot start and Render keeps running the previous version.
test("the Dockerfile copies every file the server loads", () => {
  const copied = copiedPaths();
  const files = serverFiles();
  assert.ok(files.some(file => file.startsWith("src/")), "expected the server to load shared app files");

  const missing = files.filter(file =>
    !copied.some(path => file === path || file.startsWith(`${path}/`)));
  assert.deepEqual(missing, [], `Add a COPY line to mobile/Dockerfile for: ${missing.join(", ")}`);
});
