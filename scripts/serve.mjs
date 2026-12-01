import http from "node:http";
import {readFile} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

const root = fileURLToPath(new URL("../docs/", import.meta.url));
const mime = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml"};

// 本地预览仅公开 docs/，与 GitHub Pages 的仓库子路径保持一致。
export async function serve(port = 4173) {
  const prefix = "/money-quest/";
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://localhost");
      if (request.method !== "GET" && request.method !== "HEAD") {
        response.writeHead(405, {Allow: "GET, HEAD"}).end(); return;
      }
      if (url.pathname === "/" || url.pathname === prefix.slice(0, -1)) {
        response.writeHead(302, {Location: prefix}).end(); return;
      }
      if (!url.pathname.startsWith(prefix)) { response.writeHead(404).end(); return; }
      const relative = decodeURIComponent(url.pathname.slice(prefix.length)) || "index.html";
      if (relative.includes("\\") || relative.split("/").some(part => part.startsWith(".") || part.includes(":"))) {
        response.writeHead(404).end(); return;
      }
      const file = path.resolve(root, relative);
      if (path.relative(root, file).startsWith("..") || path.isAbsolute(path.relative(root, file))) {
        response.writeHead(404).end(); return;
      }
      const body = await readFile(file);
      response.writeHead(200, {"Content-Type": mime[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache"});
      response.end(request.method === "HEAD" ? undefined : body);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", resolve); });
  return {server, url: "http://127.0.0.1:" + server.address().port + prefix};
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const {url} = await serve(Number(process.env.PORT || 4173));
  console.log("Money Quest  " + url);
}
