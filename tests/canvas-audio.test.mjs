import assert from 'node:assert/strict';
import {CanvasMotionPlayer} from '../canvas-engine.mjs';
globalThis.document={hidden:false};
function audio(){let resolve;return{promise:new Promise(r=>resolve=r),resolve};}
function fake(){const p=Object.create(CanvasMotionPlayer.prototype);p.sound=true;p.audioEpoch=0;p.stopped=false;p.audioNodes=new Map();p.element={dataset:{}};p.audioContext={destination:{},createBufferSource(){return{connect(){},start(){},stop(){},disconnect(){}};},createGain(){return{gain:{value:0},connect(){},disconnect(){}};}};return p;}
const p=fake(),a=audio(),clip={time:2000,audioBuffer:()=>a.promise};p.next=clip;p.current={};p.fade={time:20};const pending=p.startAudio(clip);p.current=clip;p.next=null;p.fade=null;a.resolve({duration:15});await pending;assert.equal(p.audioNodes.get(clip).g.gain.value,1,'late next decode after fade must start at full volume');
const q=fake(),b=audio(),cc={time:0,audioBuffer:()=>b.promise};q.current=cc;const pending2=q.startAudio(cc);q.setVisible(false);document.hidden=true;b.resolve({duration:15});await pending2;assert.equal(q.audioNodes.size,0,'audio must not restart when page is hidden');document.hidden=false;
const x=fake(),c=audio(),dd={time:0,audioBuffer:()=>c.promise};x.current=dd;const pending3=x.startAudio(dd);x.setSound(false);c.resolve({duration:15});await pending3;assert.equal(x.audioNodes.size,0,'late decode must not restart muted audio');console.log('PASS: delayed audio across fade, hidden tab, and mute.');
