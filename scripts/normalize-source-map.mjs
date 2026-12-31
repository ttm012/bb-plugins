import { readFile, writeFile } from "node:fs/promises";

const filename = new URL("../dist/server.js.map", import.meta.url);
const map = JSON.parse(await readFile(filename, "utf8"));

map.sources = map.sources.map((source) => {
  const path = source.replaceAll("\\", "/");
  const dependency = path.lastIndexOf("/node_modules/");
  if (dependency !== -1) return ".." + path.slice(dependency);
  if (/^(?:[a-z]:\/|\/|file:)|\/(?:Users|home)\//i.test(path)) {
    throw new Error("The release source map contains an unexpected local path");
  }
  return source;
});

await writeFile(filename, JSON.stringify(map) + "\n");
