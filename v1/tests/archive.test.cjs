const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {VideoPlaylist}=require('../playlist.js');
const base=path.join(__dirname,'..');
const all=[];
for(const [format,count] of [['mobile',61],['desktop',51]]) {
  const catalog=JSON.parse(fs.readFileSync(path.join(base,'catalog',format+'.json'),'utf8'));
  assert.equal(catalog.format,format);assert.equal(catalog.videos.length,count);
  for(const video of catalog.videos){
    assert(video.id.startsWith(format+'/') && video.id.endsWith('.mp4'));
    assert.match(video.etag,/^[a-f0-9]{32}$/);assert(video.bytes>0);
    assert.equal(video.url,'/video/'+video.id.split('/').map(encodeURIComponent).join('/')+'?v='+encodeURIComponent(video.etag));
  }
  all.push(...catalog.videos);
  const state=new Map([['HA_playlist_v1_'+format,'root sentinel']]);
  let playlist=new VideoPlaylist(format,{getItem:k=>state.get(k),setItem:(k,v)=>state.set(k,v)});
  playlist.refresh(catalog.videos);const seen=new Set();
  for(let i=0;i<count;i++){
    const x=playlist.reserve();assert(!seen.has(x.id));seen.add(x.id);playlist.played(x.id,x.etag);
  }
  assert.equal(seen.size,count);assert.equal(state.get('HA_playlist_v1_'+format),'root sentinel');
  assert.notEqual(playlist.reserve().id,playlist.last);
}
assert.equal(new Set(all.map(x=>x.id)).size,112);
assert.equal(all.reduce((s,x)=>s+x.bytes,0),1104936072);
const main=fs.readFileSync(path.join(base,'main.js'),'utf8');assert(main.includes('new URL("catalog/"+format+".json",document.baseURI)'));assert(!main.includes('new URL("/catalog/"'));
assert(fs.readFileSync(path.join(base,'index.html'),'utf8').includes('<base href="/v1/">'));
console.log('PASS archive: exact frozen counts and bytes, ETags and paths, independent shuffled cycles and local static catalog.');
