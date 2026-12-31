// Serves the debug view's files, the libraries and the sample avatars to the pages of this folder.
// It listens on 127.0.0.1 only, and only while a comparison runs (see compare.mjs).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const roots = [
  ["/vendor/three/", `${repo}/node_modules/three/`],
  ["/vendor/three-vrm/", `${repo}/node_modules/@pixiv/three-vrm/lib/`],
  ["/samples/", `${repo}/avatar/samples/`],
  ["/compare/", `${here}/`],
  ["/", `${repo}/web/debug/`],
];
const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".html": "text/html", ".json": "application/json", ".png": "image/png", ".vrm": "model/gltf-binary" };

/** Starts the server on a free port and returns it with its address. */
export function serve() {
  const server = http.createServer((request, response) => {
    const url = decodeURIComponent((request.url ?? "/").split("?")[0]);
    for (const [prefix, folder] of roots) {
      if (!url.startsWith(prefix)) continue;
      const file = path.normalize(folder + url.slice(prefix.length));
      if (!file.startsWith(folder) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) break;
      response.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
      fs.createReadStream(file).pipe(response);
      return;
    }
    response.writeHead(404);
    response.end("not found");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` }));
  });
}
