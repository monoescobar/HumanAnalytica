(() => {
 "use strict";
 const VERSION="V0.039-R2 / Archive V1", mobile=/Android|iPhone|iPad|iPod|webOS|IEMobile|Opera Mini/i.test(navigator.userAgent) ||
  (navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1) || (matchMedia("(pointer:coarse)").matches&&Math.min(screen.width,screen.height)<=1024);
 const format=mobile?"mobile":"desktop";document.documentElement.dataset.platform=format;
 const reducedMotion=matchMedia("(prefers-reduced-motion: reduce)");let motionPaused=false;
 const $=id=>document.getElementById(id), videos=[$("video"),$("video2")], stage=$("video-container"), notification=$("sound-notification"), loading=$("loading"), info=$("info-area"), debug=$("device-info"), infoButton=$("next-button"), artistButton=$("human-analytica-button");
 let storage;try{storage=localStorage;storage.getItem("HA_test");}catch{const m=new Map();storage={getItem:k=>m.get(k),setItem:(k,v)=>m.set(k,v)};}
 const playlist=new HAVideoPlaylist(format,storage);
 const mediaBase=window.HA_MEDIA_BASE;let endpoint;try{endpoint=mediaBase?new URL(mediaBase):null;}catch{}
 if(endpoint && endpoint.protocol!=="https:" && !["localhost","127.0.0.1"].includes(endpoint.hostname))endpoint=null;
 let active=videos[0],inactive=videos[1],current=null,pending=null,ready=false,loadingNext=false,transition=null,mode="flow",sound=false,context=null,audioGraph=new Map(),audioAvailable=true,refreshAt=0,listPromise=null,playing=false,timer=null,clock=null,initialTimer=null,preloadTimer=null,initialId=0,debugShown=false,infoShown=false,lastTap=0,beforeTap=false,desktopClicks=0,desktopTimer=null,mutedFallback=false;
 const CATALOG_CACHE="HA_ARCHIVE_20261228_catalog_"+format;
 videos.forEach((v,i)=>{v.crossOrigin="anonymous";v.playsInline=true;v.setAttribute("playsinline","");v.setAttribute("webkit-playsinline","");v.setAttribute("muted","");v.defaultMuted=true;v.muted=true;v.autoplay=i===0;v.loop=true;v.style.opacity=i===0?"1":"0";v.style.zIndex=i===0?"1":"0";});
 const startButton=$("start-artwork"),motionButton=$("motion-toggle");
 motionButton.hidden=true;
 function status(text){loading.querySelector(".text").textContent=text;loading.classList.add("show");loading.setAttribute("aria-hidden","false");startButton.hidden=true;loading.classList.remove("manual-start");}
 function offerStart(){status("Your browser requires a gesture before video playback.");startButton.hidden=false;loading.classList.add("manual-start");}
 function hideStatus(){loading.classList.remove("show","manual-start");loading.setAttribute("aria-hidden","true");startButton.hidden=true;}
 function controls(on){[infoButton,artistButton].forEach(x=>x.classList.toggle("show",on));}
 function notice(text){
   notification.querySelector(".text").innerHTML=text;
   notification.classList.add("show");notification.setAttribute("aria-hidden","false");controls(true);
   clearTimeout(timer);timer=setTimeout(()=>{notification.classList.remove("show");notification.setAttribute("aria-hidden","true");if(!debugShown&&!infoShown)controls(false);},2100);
   updateDebug();
 }
 function updateDebug(){
   $("device-type").textContent=mobile?"Mobile":"Desktop";
   $("video-count").textContent=playlist.count+" videos";
   $("current-video").textContent=current?current.id.split("/").pop():"Loading";
   $("sound-status").textContent="Sound: "+(sound?"On":"Off");
   $("last-modified").textContent="Mode: "+mode;
   $("device-count").textContent="Played this cycle: "+playlist.seen.size+"/"+playlist.count;
   $("storage-key").textContent=initialDiagnostic;$("app-version").textContent=VERSION+(canvasPlayer?" · Canvas":"");
 }
 function toggleDebug(){debugShown=!debugShown;debug.classList.toggle("show",debugShown);controls(debugShown);updateDebug();}
 function toggleInfo(on=!infoShown){
   infoShown=on;motionButton.hidden=!on;info.classList.toggle("show",on);info.setAttribute("aria-hidden",String(!on));infoButton.setAttribute("aria-expanded",String(on));controls(on||debugShown);
 }
 function selectCatalog(payload){
   if(!payload||payload.format!==format||!Array.isArray(payload.videos))throw Error("Invalid catalog");
   const itemMap=new Map();
   for(const o of payload.videos){
     if(!o||typeof o.id!=="string"||!o.id.startsWith(format+"/")||!o.id.toLowerCase().endsWith(".mp4"))continue;
     const u=new URL(o.url,endpoint);
     if(u.origin!==endpoint.origin||!u.pathname.startsWith("/video/"))continue;
     itemMap.set(o.id,{id:o.id,url:u.href,etag:o.etag||""});
   }
   playlist.refresh([...itemMap.values()]);
   if(pending&&(!itemMap.has(pending.id)||itemMap.get(pending.id).etag!==pending.etag)&&!transition){stopNext();inactive.pause();inactive.removeAttribute("src");inactive.load();pending=null;ready=false;loadingNext=false;}
   updateDebug();
   return playlist.count;
 }
 async function refresh(force=false){
   if(!endpoint)return 0;
   if(listPromise)return listPromise;
   if(!force&&Date.now()-refreshAt<60000)return playlist.count;
   listPromise=(async()=>{
    const controller=new AbortController(),deadline=setTimeout(()=>controller.abort(),6000);
    try{
      const res=await fetch(new URL("catalog/"+format+".json",document.baseURI),{cache:"no-cache",signal:controller.signal});
      if(!res.ok)throw Error("Catalog unavailable");
      const payload=await res.json();const n=selectCatalog(payload);refreshAt=Date.now();
      try{storage.setItem(CATALOG_CACHE,JSON.stringify({at:refreshAt,payload}));}catch{}
      return n;
    }catch(e){console.warn("Catalog refresh",e.message);return playlist.count;}
    finally{clearTimeout(deadline);listPromise=null;}
   })();return listPromise;
 }
 function setGain(v,value){
   const gain=audioGraph.get(v);
   if(gain&&context?.state==="running"){gain.gain.value=sound?value:0;return;}
   // Never run two full-volume embedded tracks on iOS when Web Audio is unavailable.
   if(!mobile){v.volume=sound?value:0;v.muted=!sound;}
   else v.muted=!sound||value<.707;
 }
 function applyMix(x=1){
   if(transition){setGain(transition.from,Math.cos(x*Math.PI/2));setGain(transition.to,Math.sin(x*Math.PI/2));}
   else{setGain(active,1);setGain(inactive,0);}
 }
 function unlockAudio(){
   if(!audioAvailable)return;
   if(!context){
     const C=window.AudioContext||window.webkitAudioContext;
     if(!C){audioAvailable=false;return;}
     try{
       context=new C();
       for(const v of videos){
         const source=context.createMediaElementSource(v),gain=context.createGain();gain.gain.value=0;
         source.connect(gain);gain.connect(context.destination);audioGraph.set(v,gain);
       }
     }catch(e){audioAvailable=false;console.warn("Embedded audio graph unavailable",e.message);return;}
   }
   // Invoked directly by a touch/click/key event. Never tries to bypass autoplay policy.
   context.resume().then(()=>{if(sound&&!mutedFallback){for(const v of videos)v.muted=false;applyMix();if(active.paused)active.play().catch(()=>{});}}).catch(()=>{});
 }
 function setSound(on,show=true){
   sound=on;
   if(canvasPlayer){canvasPlayer.setSound(on);if(show)notice(sound?"Sound On":"Sound Off");return;}
   if(on){
     mutedFallback=false;
     unlockAudio();
     if(!audioGraph.size){active.muted=false;inactive.muted=true;}
     else if(context?.state==="running"&&!mutedFallback){active.muted=false;inactive.muted=false;}
     if(active.src)active.play().catch(()=>{sound=false;active.muted=true;active.play().catch(()=>{});notice("Sound Off");});
   }
   else{for(const v of videos)v.muted=true;}
   applyMix(transition?Math.min(1,(performance.now()-transition.start)/500):1);
   if(show)notice(sound?"Sound On":"Sound Off");
 }
 function toggleSound(){setSound(!sound);}
 function toggleMode(){mode=mode==="flow"?"hold":"flow";if(canvasPlayer)canvasPlayer.setMode(mode);notice(mode==="hold"?"Hold<br><br>This image remains":"Flow<br><br>The sequence continues");}
 function stopNext(){
   clearTimeout(preloadTimer);inactive.onloadeddata=inactive.oncanplay=inactive.onerror=null;
   loadingNext=false;ready=false;
 }
 async function loadNext(){
   if(loadingNext||pending||transition||!playing||document.hidden)return;
   if(Date.now()-refreshAt>=60000)await refresh();
   if(loadingNext||pending||transition)return;
   pending=playlist.reserve();if(!pending)return;
   if(current&&pending.id===current.id){pending=null;return;}
   loadingNext=true;inactive.pause();inactive.style.opacity="0";inactive.style.transition="none";
   inactive.style.zIndex="2";inactive.autoplay=false;inactive.loop=true;inactive.preload="auto";
   inactive.muted=!(sound&&audioGraph.has(inactive)&&context?.state==="running"&&!mutedFallback);
   if(audioGraph.has(inactive))audioGraph.get(inactive).gain.value=0;
   const selected=pending;
   const failed=()=>{
     if(pending!==selected)return;stopNext();playlist.fail(selected.id);inactive.removeAttribute("src");inactive.load();pending=null;
     setTimeout(loadNext,250);
   };
   const loaded=()=>{
     if(pending!==selected)return;stopNext();ready=true;
   };
   inactive.onloadeddata=loaded;inactive.oncanplay=loaded;inactive.onerror=failed;
   preloadTimer=setTimeout(failed,15000);inactive.src=selected.url;inactive.load();
 }
 function onFirst(item){
   clearTimeout(initialTimer);initialTimer=null;clearTimeout(initialRetry);initialRetry=null;
   active.onplaying=active.onerror=active.onloadedmetadata=active.onloadeddata=active.oncanplay=null;
   initialItem=null;initialBlocked=false;initialDiagnostic="";
   if(playing||!item)return;
   playing=true;current=item;pending=null;loadingNext=false;playlist.played(item.id,item.etag);
   active.style.opacity="1";active.style.zIndex="1";hideStatus();applyMix();
   updateDebug(); if(motionPaused)active.pause();else if(clock===null)clock=requestAnimationFrame(tick);
   setTimeout(loadNext,mobile?1200:250);
 }
 let canvasPlayer=null, canvasAttempted=false, canvasBooting=false;
 let catalogAttempts=0, startupBusy=false, initialItem=null, initialRetry=null, initialTries=0, initialBlocked=false, initialPlayPending=false, initialDiagnostic="";
 async function startup(){
   if(playing||startupBusy)return;startupBusy=true;
   if(!endpoint){status("Media setup pending");startupBusy=false;return;}
   try{
     const saved=JSON.parse(storage.getItem(CATALOG_CACHE)||"null");
     if(saved&&Date.now()-saved.at<300000)selectCatalog(saved.payload);
   }catch{}
   const live=refresh(true);
   if(!playlist.count)await live;
   if(!playlist.count){
     startupBusy=false;
     if(catalogAttempts++<1){status("Connecting to video libraryâ€¦");setTimeout(startup,750);}
     else status("Video library unavailable; reload to retry");
     return;
   }
   catalogAttempts=0;startupBusy=false;beginFirst();
 }
 // Let the native, visible, muted inline element start first. A transient
 // NotAllowedError is not a bad file: keep the same asset and retry on readiness.
 function tryFirst(id,trigger){
   if(playing||canvasBooting||canvasPlayer||id!==initialId||!initialItem||document.hidden||initialPlayPending)return;
   if(!active.paused)return;
   active.setAttribute("muted","");active.defaultMuted=true;active.muted=true;
   active.setAttribute("playsinline","");active.setAttribute("webkit-playsinline","");active.autoplay=true;
   initialPlayPending=true;initialTries++;
   let promise;try{promise=active.play();}catch(e){promise=Promise.reject(e);}
   Promise.resolve(promise).then(()=>{if(id===initialId)initialPlayPending=false;}).catch(err=>{
     if(id!==initialId||playing)return;initialPlayPending=false;
     initialDiagnostic=String(err?.name||"Playback interrupted")+" / "+trigger;updateDebug();
     if(err?.name==="NotAllowedError"){
       initialBlocked=true;console.warn("Muted inline playback was blocked",trigger);
       clearTimeout(initialRetry);
       if(initialTries>=2&&!canvasAttempted&&!canvasBooting&&window.VideoDecoder){startCanvas(initialItem);}
       else if(initialTries<5){initialRetry=setTimeout(()=>tryFirst(id,"retry"),Math.min(1500,250*initialTries));}
       else {clearTimeout(initialTimer);initialTimer=null;offerStart();}
     }else if(initialTries<5){clearTimeout(initialRetry);initialRetry=setTimeout(()=>tryFirst(id,"readiness retry"),350);}
   });
 }
 startButton.addEventListener("click",e=>{e.stopPropagation();if(playing||canvasBooting)return;initialTries=0;initialPlayPending=false;tryFirst(initialId,"start button");});
 function beginFirst(){
   const item=playlist.reserve();
   if(!item){status("Video unavailable; reload to retry");return;}
   const id=++initialId;clearTimeout(initialTimer);clearTimeout(initialRetry);
   initialItem=item;
   // The moving artwork is the site's essential content. Reduce nonessential UI
   // animations and provide an explicit pause, while allowing the artwork itself.
   if((reducedMotion.matches||new URLSearchParams(location.search).get("canvas")==="1")&&!canvasAttempted&&window.VideoDecoder){startCanvas(item);return;}initialTries=0;initialBlocked=false;initialPlayPending=false;initialDiagnostic="";
   active.style.opacity="1";active.style.zIndex="1";active.preload="auto";active.autoplay=true;active.setAttribute("muted","");active.defaultMuted=true;active.muted=true;active.playsInline=true;
   active.onplaying=()=>{if(id===initialId)onFirst(item);};
   const failed=()=>{if(id===initialId&&!playing){clearTimeout(initialTimer);clearTimeout(initialRetry);active.onplaying=active.onerror=active.onloadedmetadata=active.onloadeddata=active.oncanplay=null;playlist.fail(item.id);beginFirst();}};
   active.onerror=failed;
   for(const event of ["loadedmetadata","loadeddata","canplay"])active["on"+event]=()=>{if(initialTries<5)tryFirst(id,event);};
   initialTimer=setTimeout(()=>{if(id===initialId&&!playing){if(initialBlocked){offerStart();}else if(document.hidden){initialDiagnostic="waiting for visible page";updateDebug();}else failed();}},15000);
   active.src=item.url; active.load();
   // Give layout/visibility and Safari's own autoplay event a chance to settle.
   requestAnimationFrame(()=>tryFirst(id,"visible frame"));
 }
 async function startCanvas(item){
   if(!item||canvasAttempted||playing)return;canvasAttempted=true;canvasBooting=true;
   clearTimeout(initialTimer);clearTimeout(initialRetry);initialTimer=null;initialRetry=null;initialId++;
   active.onplaying=active.onerror=active.onloadedmetadata=active.onloadeddata=active.oncanplay=null;
   active.pause();active.removeAttribute("src");active.load();active.autoplay=false;
   status("Loading artwork");
   try{
     const {CanvasMotionPlayer}=await import("./canvas-engine.mjs?v=0.039");
     canvasPlayer=new CanvasMotionPlayer({mobile,stage,reserve:async()=>{if(Date.now()-refreshAt>=60000)await refresh();return playlist.reserve();},onFirst:o=>{canvasBooting=false;playing=true;current=o;initialItem=null;playlist.played(o.id,o.etag);if(motionPaused)canvasPlayer.setPaused(true);hideStatus();updateDebug();},onChanged:o=>{current=o;playlist.played(o.id,o.etag);updateDebug();},onSkip:o=>{playlist.fail(o.id);},onError:e=>{console.warn("Canvas playback",e.message);canvasPlayer=null;playing=false;canvasBooting=false;beginFirst();offerStart();}});
     await canvasPlayer.start(item);
   }catch(e){console.warn("Canvas startup",e.message);canvasPlayer?.stop();canvasPlayer=null;canvasBooting=false;playing=false;initialItem=null;beginFirst();offerStart();}
 }
 let switching=false;
 async function change(){
   if(switching||!ready||!pending||mode!=="flow"||document.hidden)return;
   switching=true;const selected=pending,from=active,to=inactive;
   if(sound&&audioGraph.has(to)&&context?.state==="running"&&!mutedFallback){to.muted=false;audioGraph.get(to).gain.value=0;}
   else to.muted=true;
   try{await Promise.race([to.play(),new Promise((_,reject)=>setTimeout(()=>reject(Error("Next play timeout")),3000))]);}
   catch(e){
     // Keep the picture moving even when iOS rejects audible autoplay.
     try{to.muted=true;mutedFallback=true;await to.play();}
     catch(_){switching=false;ready=false;playlist.fail(selected.id);pending=null;to.pause();loadNext();return;}
   }
   if(mode!=="flow"||document.hidden){to.pause();to.currentTime=0;switching=false;return;}
   transition={from,to,item:selected,start:performance.now()};to.style.opacity="0";to.style.zIndex="2";from.style.zIndex="1";from.style.opacity="1";to.getBoundingClientRect();to.style.transition="opacity 500ms linear";to.style.opacity="1";
 }
 function finish(){
   const f=transition;if(!f)return;
   f.from.pause();f.from.muted=true;f.from.style.opacity="0";f.from.style.zIndex="0";f.to.style.opacity="1";f.to.style.zIndex="1";
   active=f.to;inactive=f.from;current=f.item;playlist.played(current.id,current.etag);transition=null;switching=false;pending=null;ready=false;loadingNext=false;
   applyMix(1);updateDebug();setTimeout(loadNext,250);
 }
 function tick(){
   clock=null;if(document.hidden||motionPaused)return;
   if(transition){const x=Math.min(1,(performance.now()-transition.start)/500);applyMix(x);if(x>=1)finish();}
   else if(mode==="flow"&&ready&&!switching&&active.duration-active.currentTime<=.55&&Number.isFinite(active.duration))change();
   clock=requestAnimationFrame(tick);
 }
 document.addEventListener("visibilitychange",()=>{
   if(canvasPlayer){canvasPlayer.setVisible(!document.hidden);return;}
   if(document.hidden){if(clock!==null)cancelAnimationFrame(clock);clock=null;if(transition)finish();active.pause();}
   else if(!playing&&initialItem){initialTries=0;initialBlocked=false;initialPlayPending=false;tryFirst(initialId,"page visible");}
   else if(playing&&!motionPaused){active.play().catch(()=>{active.muted=true;active.play().catch(()=>{});});refresh();if(clock===null)clock=requestAnimationFrame(tick);loadNext();}
 });
 window.addEventListener("pageshow",()=>{if(!playing&&initialItem){initialTries=0;initialBlocked=false;tryFirst(initialId,"page shown");}});
 function toggleMotion(){motionPaused=!motionPaused;motionButton.textContent=motionPaused?"Resume motion":"Pause motion";motionButton.setAttribute("aria-pressed",String(motionPaused));
   if(canvasPlayer){canvasPlayer.setPaused(motionPaused);return;}
   if(!playing)return;
   if(motionPaused){if(clock!==null)cancelAnimationFrame(clock);clock=null;if(transition)finish();active.pause();inactive.pause();}
   else{active.play().catch(()=>{active.muted=true;active.play().catch(()=>{});});if(clock===null)clock=requestAnimationFrame(tick);}
 }
 motionButton.addEventListener("click",e=>{e.stopPropagation();toggleMotion();});
 // Single tap acts immediately inside the user activation. Double tap restores
 // the previous sound setting and changes only Flow/Hold; three fingers opens info.
 if(mobile){
   let multi=false,moved=false,three=false,x=0,y=0,start=0;
   const button=e=>e.target.closest("button");
   const count=e=>{if(e.touches.length>1)multi=true;if(e.touches.length>=3&&!three){three=true;lastTap=0;toggleDebug();}};
   stage.addEventListener("touchstart",e=>{if(button(e))return;if(e.cancelable)e.preventDefault();if(e.touches.length===1){multi=moved=three=false;x=e.touches[0].clientX;y=e.touches[0].clientY;start=performance.now();}count(e);},{passive:false});
   stage.addEventListener("touchmove",e=>{if(button(e))return;if(e.cancelable)e.preventDefault();count(e);if(e.touches.length===1&&Math.hypot(e.touches[0].clientX-x,e.touches[0].clientY-y)>12)moved=true;},{passive:false});
   stage.addEventListener("touchend",e=>{
     if(button(e))return;if(e.cancelable)e.preventDefault();if(multi||moved||e.touches.length||performance.now()-start>350)return;
     if(!playing){if(canvasBooting)return;initialTries=0;initialPlayPending=false;tryFirst(initialId,"touch");return;}
     const now=performance.now();
     if(lastTap&&now-lastTap<=300){setSound(beforeTap,false);toggleMode();lastTap=0;}
     else{beforeTap=sound;toggleSound();lastTap=now;}
   },{passive:false});
   stage.addEventListener("touchcancel",()=>{multi=true;lastTap=0;},{passive:true});
 }else{
   stage.addEventListener("click",e=>{
     if(e.target.closest("button"))return;
     if(!playing){if(canvasBooting)return;initialTries=0;initialPlayPending=false;tryFirst(initialId,"click");return;}
     if(!canvasPlayer)unlockAudio();desktopClicks++;clearTimeout(desktopTimer);
     if(desktopClicks===3){desktopClicks=0;document.fullscreenElement?document.exitFullscreen?.():document.documentElement.requestFullscreen?.();return;}
     desktopTimer=setTimeout(()=>{if(desktopClicks===1)toggleSound();if(desktopClicks===2)toggleMode();desktopClicks=0;},240);
   });
 }
 infoButton.addEventListener("click",e=>{e.stopPropagation();toggleInfo(true);});
 artistButton.addEventListener("click",()=>window.location.href="https://escobarte.com");
 info.addEventListener("click",()=>toggleInfo(false));
 document.addEventListener("keydown",e=>{if(e.key===" "){if(e.target instanceof Element&&e.target.closest("button,input,textarea,a"))return;e.preventDefault();toggleSound();}else if(e.key.toLowerCase()==="f")toggleMode();else if(e.key.toLowerCase()==="p")toggleMotion();else if(e.key.toLowerCase()==="i")toggleDebug();else if(e.key==="Escape")toggleInfo(false);});
 setTimeout(()=>{if(!timer)notice(mobile?"One Tap<br>Sound On / Off<br><br>Two Taps<br>Flow / Hold":"One Click<br>Sound On / Off<br><br>Two Clicks<br>Flow / Hold<br><br>Three Clicks<br>Full Screen");},1000);
 setInterval(()=>{if(!document.hidden&&playing){refresh().then(()=>{if(!canvasPlayer&&!pending&&!transition)loadNext();});}},60000);
 startup();
})();
