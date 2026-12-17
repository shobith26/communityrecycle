const functionBase = "/functions/v1/community-recycle";
const assetBase = `${functionBase}/assets`;

const mimeTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
};

function responseHeaders(contentType: string, extra: Record<string, string> = {}) {
  return {
    "content-type": contentType,
    "cache-control": contentType.includes("text/html") ? "no-cache" : "public, max-age=36060",
    "access-control-allow-origin": "*",
    ...extra,
  };
}

async function readAsset(path: string) {
  return await Deno.readFile(new URL(`./_assets/${path}`, import.meta.url));
}

async function readTextAsset(path: string) {
  return new TextDecoder().decode(await readAsset(path));
}

function extension(path: string) {
  const index = path.lastIndexOf(".");
  return index === -1 ? "" : path.slice(index);
}

Deno.serve(async (request) => {
  const url = new URL(request.url);

  if (url.pathname !== `${functionBase}/` && url.pathname === functionBase) {
    return Response.redirect(`${url.origin}${functionBase}/`, 302);
  }

  const prefix = `${functionBase}/`;
  if (!url.pathname.startsWith(prefix)) {
    return new Response("Not Found", { status: 404 });
  }

  let relativePath = url.pathname.slice(prefix.length);
  if (!relativePath || relativePath === "index.html") relativePath = "index.html";

  try {
    if (relativePath === "index.html" || relativePath === "") {
      let html = await readTextAsset("index.html");
      html = html.replaceAll("./assets/", `${assetBase}/`);
      return new Response(html, {
        headers: responseHeaders(mimeTypes[".html"]),
      });
    }

    if (relativePath === "sw.js") {
      const source = await readTextAsset("sw.js");
      return new Response(source, {
        headers: responseHeaders("text/javascript; charset=utf-8"),
      });
    }

    if (relativePath.startsWith("assets/")) {
      const assetPath = relativePath.slice("assets/".length);
      if (assetPath.endsWith(".webmanifest")) {
        const manifest = JSON.parse(await readTextAsset(`assets/${assetPath}`));
        manifest.start_url = `${functionBase}/`;
        manifest.scope = `${functionBase}/`;
        manifest.icons = [{
          src: `${assetBase}/icon-Bl7gylGb.svg`,
          sizes: "any",
          type: "image/svg+xml",
          purpose: "any maskable",
        }];
        return new Response(JSON.stringify(manifest), {
          headers: responseHeaders(mimeTypes[".webmanifest"]),
        });
      }

      const data = await readAsset(`assets/${assetPath}`);
      const contentType = mimeTypes[extension(assetPath)] ?? "application/octet-stream";
      return new Response(data, { headers: responseHeaders(contentType) });
    }

    return new Response("Not Found", { status: 404 });
  } catch (error) {
    console.error(error);
    return new Response("Not Found", { status: 404 });
  }
});
