import test from 'node:test';import assert from 'node:assert/strict';
import {ClipboardMirror,MIRROR_MAX_RETRIES} from './clipboard-mirror.mjs';

function fixture(write) {
  const gestureTarget=new EventTarget(),focusTarget=new EventTarget(),statuses=[];
  const mirror=new ClipboardMirror({write,gestureTarget,focusTarget,onStatus:(...status)=>statuses.push(status)});
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  return {mirror,gestureTarget,focusTarget,statuses,settle};
}
const refusal=()=>Object.assign(new Error('Document is not focused.'),{name:'NotAllowedError'});

test('An accepted write is reported once and leaves nothing pending',async()=>{
  const written=[];const f=fixture(async text=>{written.push(text);});
  f.mirror.offer('from mac 你好');await f.settle();
  assert.deepEqual(written,['from mac 你好']);assert.deepEqual(f.statuses,[['copied']]);assert.equal(f.mirror.pending,null);
  f.gestureTarget.dispatchEvent(new Event('keydown'));await f.settle();assert.equal(written.length,1,'no listener stays armed');
});
test('A refused write waits for the next gesture or window focus and then succeeds',async()=>{
  for(const [target,type] of [['gestureTarget','pointerdown'],['gestureTarget','keydown'],['focusTarget','focus']]) {
    let allow=false;const written=[];const f=fixture(async text=>{if(!allow)throw refusal();written.push(text);});
    f.mirror.offer('x');await f.settle();
    assert.deepEqual(f.statuses,[['pending','NotAllowedError']],'only the fixed error name is reported, never the text');
    allow=true;f[target].dispatchEvent(new Event(type));await f.settle();
    assert.deepEqual(written,['x'],type);assert.deepEqual(f.statuses.at(-1),['copied']);assert.equal(f.mirror.armed,false);
  }
});
test('Only the newest text is kept, and a stale write result is ignored',async()=>{
  let allow=false;const written=[];const f=fixture(async text=>{if(!allow)throw refusal();written.push(text);});
  f.mirror.offer('old');await f.settle();f.mirror.offer('new');await f.settle();
  allow=true;f.gestureTarget.dispatchEvent(new Event('keydown'));await f.settle();
  assert.deepEqual(written,['new']);assert.equal(f.statuses.filter(([status])=>status==='copied').length,1);
});
test('Clear forgets the text and stops listening; retries are bounded',async()=>{
  const written=[];let allow=false;const f=fixture(async text=>{if(!allow)throw refusal();written.push(text);});
  f.mirror.offer('secret');await f.settle();f.mirror.clear();allow=true;
  f.gestureTarget.dispatchEvent(new Event('keydown'));f.focusTarget.dispatchEvent(new Event('focus'));await f.settle();
  assert.deepEqual(written,[]);assert.equal(f.mirror.pending,null);
  const g=fixture(async()=>{throw refusal();});g.mirror.offer('x');await g.settle();
  for(let i=0;i<=MIRROR_MAX_RETRIES;i++){g.gestureTarget.dispatchEvent(new Event('keydown'));await g.settle();}
  assert.deepEqual(g.statuses.at(-1),['refused','RETRY_LIMIT']);assert.equal(g.mirror.armed,false);assert.equal(g.mirror.pending,null);
});
test('Empty or non-text offers and a synchronous throw are handled',async()=>{
  const f=fixture(()=>{throw refusal();});f.mirror.offer('');f.mirror.offer(null);assert.deepEqual(f.statuses,[]);
  f.mirror.offer('x');await f.settle();assert.deepEqual(f.statuses,[['pending','NotAllowedError']]);f.mirror.clear();
});
