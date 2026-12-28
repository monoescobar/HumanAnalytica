import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../cloudflare/worker.mjs";
const bytes=new Uint8Array([1,2,3,4,5,6,7,8]);
const objects=new Map([["mobile/A.mp4",bytes],["desktop/B.MP4",bytes],["mobile/private.txt",bytes],["other/ignored.mp4",bytes]]);
function meta(key,range){
 if(!objects.has(key))return null;
 const data=objects.get(key);const h={size:data.length,etag:"testetag",httpEtag:'"testetag"',writeHttpMetadata(headers){headers.set("Content-Type","video/mp4");}};
 if(range){const m=/^bytes=(\d+)-(\d*)$/.exec(range);if(m){let start=+m[1],end=m[2]?Math.min(+m[2],data.length-1):data.length-1;if(start>=data.length)throw new Error("10039");return {...h,range:{offset:start,length:end-start+1},body:new Response(data.slice(start,end+1)).body};}}
 return {...h,body:new Response(data).body};
}
const env={VIDEOS:{async list({prefix}){return{objects:[...objects.keys()].filter(k=>k.startsWith(prefix)).map(key=>({key,size:bytes.length,etag:"testetag"})),truncated:false};},async get(k,opts){return meta(k,opts.range?.get("Range"));},async head(k){return meta(k);}}};
const req=(path,headers={},method="GET")=>worker.fetch(new Request("https://example.workers.dev"+path,{method,headers}),env,{waitUntil(){}});
const origin={Origin:"https://humananalytica.art"};
let r=await req("/catalog/mobile",origin);assert.equal(r.status,200);assert.equal((await r.json()).videos.length,1);
r=await req("/catalog/desktop",origin);assert.equal((await r.json()).videos[0].id,"desktop/B.MP4");
r=await req("/video/mobile/A.mp4",{...origin,Range:"bytes=0-1"});assert.equal(r.status,206);assert.equal(r.headers.get("Content-Range"),"bytes 0-1/8");assert.equal(r.headers.get("Content-Length"),"2");assert.equal(r.headers.get("Access-Control-Allow-Origin"),origin.Origin);assert.deepEqual(new Uint8Array(await r.arrayBuffer()),new Uint8Array([1,2]));
r=await req("/video/mobile/A.mp4",{...origin,Range:"bytes=99-"});assert.equal(r.status,416);assert.equal(r.headers.get("Content-Range"),"bytes */8");
r=await req("/video/mobile/A.mp4",origin,"HEAD");assert.equal(r.status,200);assert.equal(r.headers.get("Content-Length"),"8");
r=await req("/video/mobile/A.mp4",{"If-None-Match":'"testetag"'});assert.equal(r.status,304);
r=await req("/video/other/ignored.mp4");assert.equal(r.status,404);
r=await req("/video/mobile/private.txt");assert.equal(r.status,404);
r=await req("/video/mobile/A.mp4",{},"PUT");assert.equal(r.status,405);
r=await req("/video/mobile/A.mp4",{Origin:"https://untrusted.example"});assert.equal(r.headers.get("Access-Control-Allow-Origin"),null);
console.log("PASS: mobile and desktop dynamic lists, MP4-only read endpoints, CORS, 206 range, 416, HEAD, conditional GET, no writes.");

// Exercise the actual published paths without requiring live R2 access.
for (const format of ["mobile", "desktop"]) {
  const file = new URL("../catalog/" + format + ".json", import.meta.url);
  const release = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(release.format, format);
  assert(release.videos.length > 0);
  const original = await (await req("/catalog/" + format, origin)).json();
  for (const video of release.videos) {
    const key = video.url.slice("/video/".length);
    objects.set(key, bytes);
    const partial = await req(video.url, {...origin, Range: "bytes=2-5"});
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get("Content-Range"), "bytes 2-5/8");
    assert.equal(partial.headers.get("Access-Control-Allow-Origin"), origin.Origin);
    assert.deepEqual(new Uint8Array(await partial.arrayBuffer()), bytes.slice(2, 6));
    const head = await req(video.url, origin, "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("Content-Length"), String(bytes.length));
  }
  const after = await (await req("/catalog/" + format, origin)).json();
  assert.deepEqual(after, original, "Published files must stay outside the original catalog");
}
for (const key of ["v2/mobile/draft.mp4","v2/private/film-0123456789abcdef.mp4","v2/desktop/temp/film-0123456789abcdef.mp4"]) {
  objects.set(key,bytes);
  assert.equal((await req("/video/"+key)).status,404);
}
console.log("PASS: Version 2 delivery, MP4 ranges and original catalog isolation.");
