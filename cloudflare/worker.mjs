export const SITE_ORIGINS = new Set(["https://humananalytica.art", "https://www.humananalytica.art"]);
const FORMATS = new Set(["mobile", "desktop"]);
function headersFor(request) {
  const h = new Headers({
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Range, If-Range, If-None-Match",
    "Access-Control-Expose-Headers": "Accept-Ranges, Content-Length, Content-Range, ETag",
    "X-Content-Type-Options": "nosniff", "Vary": "Origin"
  });
  const origin = request.headers.get("Origin");
  if (SITE_ORIGINS.has(origin)) h.set("Access-Control-Allow-Origin", origin);
  return h;
}
const isVideo = (key, prefix) => key.startsWith(prefix) &&
    /\.mp4$/i.test(key) && !key.includes("//") && !key.split("/").some(v=>v==="."||v==="..");
function json(h, value, status=200) {
  h.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(value), {status, headers: h});
}
async function catalog(request, env, format, ctx) {
  const h = headersFor(request);
  h.set("Cache-Control", "public, max-age=30, s-maxage=30");
  const url = new URL(request.url);
  // Origin is included in cache identity because only the artwork site gets CORS.
  const origin = request.headers.get("Origin");
  const cacheURL = new URL("/catalog/" + format, url.origin);
  if (SITE_ORIGINS.has(origin)) cacheURL.searchParams.set("origin", origin);
  const key = new Request(cacheURL.toString());
  const cache = globalThis.caches?.default;
  const hit = cache && await cache.match(key);
  if (hit) return hit;
  const prefix = format + "/";
  let cursor, objects = [];
  do {
    const page = await env.VIDEOS.list({prefix, limit: 1000, cursor});
    for (const o of page.objects) if (isVideo(o.key,prefix)) {
      objects.push({id:o.key, bytes:o.size, etag:o.etag,
        url:"/video/" + o.key.split("/").map(encodeURIComponent).join("/") + "?v=" + encodeURIComponent(o.etag)});
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  objects.sort((a,b)=>a.id.localeCompare(b.id));
  const response=json(h,{format,videos:objects});
  if (cache && ctx) ctx.waitUntil(cache.put(key,response.clone()).catch(()=>{}));
  return response;
}
async function video(request, env, key) {
  const h = headersFor(request);h.set("Accept-Ranges","bytes");
  h.set("Cache-Control","public,max-age=600");
  h.set("Content-Type","video/mp4");
  let range = request.headers.get("Range");
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) {
    const meta = await env.VIDEOS.head(key);
    if (!meta) return new Response("Not found",{status:404,headers:headersFor(request)});
    h.set("Content-Range","bytes */"+meta.size);
    return new Response(null,{status:416,headers:h});
  }
  let object;
  if (request.method === "HEAD") object = await env.VIDEOS.head(key);
  else {
    const ifRange = request.headers.get("If-Range");
    if (range && ifRange) {
      const meta = await env.VIDEOS.head(key);
      if (!meta) return new Response("Not found",{status:404,headers:headersFor(request)});
      if (ifRange !== meta.httpEtag) range=null;
    }
    try { object=await env.VIDEOS.get(key,range?{range:request.headers}:{}); }
    catch(e) {
      if (!range) throw e;
      const meta=await env.VIDEOS.head(key);
      if (!meta) return new Response("Not found",{status:404,headers:headersFor(request)});
      h.set("Content-Range","bytes */"+meta.size);
      return new Response(null,{status:416,headers:h});
    }
  }
  if (!object) return new Response("Not found",{status:404,headers:headersFor(request)});
  object.writeHttpMetadata(h);
  h.set("Content-Type","video/mp4");
  h.set("Cache-Control","public,max-age=600");
  h.set("ETag",object.httpEtag);
  if (!range && request.headers.get("If-None-Match")===object.httpEtag) {
    object.body?.cancel?.().catch(()=>{});
    return new Response(null,{status:304,headers:h});
  }
  if (request.method==="HEAD") {h.set("Content-Length",String(object.size));return new Response(null,{headers:h});}
  const r=object.range;
  if (range && r && Number.isFinite(r.offset) && Number.isFinite(r.length)) {
    h.set("Content-Range",`bytes ${r.offset}-${r.offset+r.length-1}/${object.size}`);
    h.set("Content-Length",String(r.length));
    return new Response(object.body,{status:206,headers:h});
  }
  h.set("Content-Length",String(object.size));
  return new Response(object.body,{headers:h});
}
export default {
  async fetch(request, env, ctx) {
    const h=headersFor(request);
    if (request.method==="OPTIONS") return new Response(null,{status:204,headers:h});
    if (!["GET","HEAD"].includes(request.method)) return new Response("Method not allowed",{status:405,headers:h});
    try {
      const path=new URL(request.url).pathname;
      if (path==="/health") return json(h,{ok:true});
      if (path.startsWith("/catalog/") && FORMATS.has(path.slice(9)) && request.method==="GET")
        return await catalog(request,env,path.slice(9),ctx);
      if (path.startsWith("/video/")) {
        let key;try{key=decodeURIComponent(path.slice(7));}catch{return new Response("Invalid path",{status:400,headers:h});}
        // Version 2 serves published, content-versioned files. The original catalogs stay frozen.
        if (/^v2\/(mobile|desktop)\/[a-z0-9-]+-[a-f0-9]{16}\.mp4$/.test(key)) {
          return await video(request,env,key);
        }
        const format=key.split("/")[0];
        if (FORMATS.has(format) && isVideo(key,format+"/")) return await video(request,env,key);
      }
      return new Response("Not found",{status:404,headers:h});
    } catch(e) {
      console.error("Media response failed",e?.message);
      h.set("Cache-Control","no-store");
      return json(h,{error:"Media temporarily unavailable"},503);
    }
  }
};
