const assert=require("node:assert/strict");const {VideoPlaylist}=require("../playlist.js");
function store(){const m=new Map();return{getItem:k=>m.get(k),setItem:(k,v)=>m.set(k,v)}}
const entries=n=>Array.from({length:n},(_,i)=>({id:"mobile/"+i+".mp4",url:"/video/"+i}));
const m=store();let p=new VideoPlaylist("mobile",m);p.refresh(entries(61));const seen=new Set();let last;
for(let i=0;i<61;i++){const o=p.reserve();assert(!seen.has(o.id));seen.add(o.id);last=o.id;p.played(o.id);if(i===28){p=new VideoPlaylist("mobile",m);p.refresh(entries(61));}}
assert.equal(seen.size,61);assert.notEqual(p.reserve().id,last);
p.played(p.pending);p.refresh(entries(62).filter(x=>!x.id.endsWith("/9.mp4")));assert(!p.entries.has("mobile/9.mp4"));assert(p.entries.has("mobile/61.mp4"));
const d=new VideoPlaylist("desktop",m);d.refresh(entries(51));const a=[];for(let i=0;i<51;i++){let o=d.reserve();a.push(o.id);d.played(o.id);}assert.equal(new Set(a).size,51);
const blocked=new VideoPlaylist("test",store());blocked.refresh(entries(3));let o=blocked.reserve();blocked.fail(o.id);const a1=blocked.reserve();assert.notEqual(a1.id,o.id);blocked.played(a1.id);const a2=blocked.reserve();assert.notEqual(a2.id,o.id);assert.notEqual(a2.id,a1.id);
console.log("PASS: no repeats for 61 mobile and 51 desktop, persistence, cycle boundary, additions/removals, failed media.");
