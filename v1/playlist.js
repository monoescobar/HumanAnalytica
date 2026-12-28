(function(root){
 "use strict";
 function shuffle(list, random) {
   let a=list.slice();for(let i=a.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}
   return a;
 }
 class VideoPlaylist {
   constructor(format,storage,random=Math.random,now=Date.now){
     this.key="HA_ARCHIVE_20261228_playlist_"+format;this.storage=storage;this.random=random;this.now=now;
     this.entries=new Map();this.failed=new Map();this.pending=null;
     let d={};try{d=JSON.parse(storage.getItem(this.key)||"{}")||{};}catch{}
     this.seen=new Set(Array.isArray(d.seen)?d.seen:[]);this.seenVersions=new Map(Array.isArray(d.seenVersions)?d.seenVersions:[]);this.remaining=Array.isArray(d.remaining)?d.remaining:[];this.last=typeof d.last==="string"?d.last:null;
   }
   persist(){try{this.storage.setItem(this.key,JSON.stringify({seen:[...this.seen],seenVersions:[...this.seenVersions],remaining:this.remaining,last:this.last}));}catch{}}
   refresh(items){
     const next=new Map(items.filter(x=>x&&typeof x.id==="string"&&typeof x.url==="string").map(x=>[x.id,x]));
     this.entries=next; this.seen=new Set([...this.seen].filter(x=>next.has(x)&&(!this.seenVersions.has(x)||this.seenVersions.get(x)===(next.get(x).etag||""))));
     this.seenVersions=new Map([...this.seen].map(id=>[id,next.get(id).etag||""]));
     // A replaced object (new ETag) is eligible immediately. A transient error
     // retries after a bounded cooldown on the next catalog refresh, never in a tight loop.
     this.failed=new Map([...this.failed].filter(([id,failed])=>
       next.has(id)&&next.get(id).etag===failed.etag&&this.now()-failed.at<60000));
     const okay=id=>next.has(id)&&!this.seen.has(id)&&!this.failed.has(id);
     this.remaining=[...new Set(this.remaining.filter(okay))];
     if(this.pending&&!okay(this.pending))this.pending=null;
     let known=new Set(this.remaining);
     const added=[...next.keys()].filter(x=>okay(x)&&!known.has(x)&&x!==this.pending);
     this.remaining.push(...shuffle(added,this.random));this.persist();
   }
   reserve(){
     if(this.pending&&this.entries.has(this.pending)&&!this.failed.has(this.pending))return this.entries.get(this.pending);
     this.pending=null;
     this.remaining=this.remaining.filter(id=>this.entries.has(id)&&!this.seen.has(id)&&!this.failed.has(id));
     if(!this.remaining.length){
       const available=[...this.entries.keys()].filter(id=>!this.failed.has(id));
       if(!available.length)return null;
       this.seen.clear();this.seenVersions.clear();this.remaining=shuffle(available,this.random);
       if(this.remaining.length>1&&this.remaining[0]===this.last){
         const i=this.remaining.findIndex(x=>x!==this.last);
         [this.remaining[0],this.remaining[i]]=[this.remaining[i],this.remaining[0]];
       }
     }
     this.pending=this.remaining.shift();
     // Save a reservation as still unplayed so a reload won't lose this movie.
     this.persist();return this.entries.get(this.pending);
   }
   played(id,etag){
     const entry=this.entries.get(id);
     if(entry&&(etag===undefined||etag===(entry.etag||""))){this.seen.add(id);this.seenVersions.set(id,entry.etag||"");this.last=id;}
     if(this.pending===id)this.pending=null;
     this.remaining=this.remaining.filter(x=>x!==id);this.persist();
   }
   fail(id){this.failed.set(id,{etag:this.entries.get(id)?.etag,at:this.now()});if(this.pending===id)this.pending=null;this.remaining=this.remaining.filter(x=>x!==id);this.persist();}
   get count(){return this.entries.size;}
 }
 if(typeof module!=="undefined"&&module.exports)module.exports={VideoPlaylist,shuffle};
 else root.HAVideoPlaylist=VideoPlaylist;
})(typeof globalThis!=="undefined"?globalThis:window);
