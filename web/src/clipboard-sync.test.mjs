import test from 'node:test';import assert from 'node:assert/strict';
import {LocalClipboardSync,SYNC_MIN_INTERVAL_MS,SYNC_MAX_BYTES} from './clipboard-sync.mjs';

function fixture({read,send=async()=>{}}={}) {
  const focusTarget=new EventTarget(),visibilityTarget=new EventTarget(),statuses=[],sent=[];let time=0;
  const sync=new LocalClipboardSync({read,send:async text=>{sent.push(text);return send(text);},focusTarget,visibilityTarget,clock:()=>time,onStatus:(...status)=>statuses.push(status)});
  return {sync,focusTarget,visibilityTarget,statuses,sent,advance:ms=>{time+=ms;},settle:()=>new Promise(resolve=>setImmediate(resolve))};
}
test('Start reads once and sends new text; the same text is not sent again on the next focus',async()=>{
  const f=fixture({read:async()=>'copied on windows 你好'});
  f.sync.start();await f.settle();assert.deepEqual(f.sent,['copied on windows 你好']);assert.deepEqual(f.statuses,[['sent']]);
  f.advance(SYNC_MIN_INTERVAL_MS+1);f.focusTarget.dispatchEvent(new Event('focus'));await f.settle();assert.equal(f.sent.length,1);
});
test('Returning to the window sends text copied meanwhile, but not text that came from the Mac',async()=>{
  let clipboard='first';const f=fixture({read:async()=>clipboard});
  f.sync.start();await f.settle();
  clipboard='second';f.advance(1000);f.focusTarget.dispatchEvent(new Event('focus'));await f.settle();assert.deepEqual(f.sent,['first','second']);
  f.sync.noteKnown('from the mac');clipboard='from the mac';f.advance(1000);f.focusTarget.dispatchEvent(new Event('focus'));await f.settle();assert.deepEqual(f.sent,['first','second'],'Mac text is not echoed back');
});
test('Mac text whose local copy was refused never overwrites the Mac clipboard with an older local text',async()=>{
  const f=fixture({read:async()=>'older local text'});
  f.sync.start();await f.settle();assert.deepEqual(f.sent,['older local text']);
  f.sync.noteKnown('newer text copied on the mac');f.advance(1000);f.focusTarget.dispatchEvent(new Event('focus'));await f.settle();
  assert.deepEqual(f.sent,['older local text'],'the local clipboard did not change, so nothing is sent');
});
test('Focus bursts are rate limited, an empty clipboard sends nothing, and stop forgets everything',async()=>{
  let reads=0;const f=fixture({read:async()=>{reads++;return '';}});
  f.sync.start();await f.settle();f.focusTarget.dispatchEvent(new Event('focus'));f.focusTarget.dispatchEvent(new Event('focus'));await f.settle();
  assert.equal(reads,1,'inside the minimum interval');assert.deepEqual(f.sent,[]);
  f.sync.stop();f.advance(5000);f.focusTarget.dispatchEvent(new Event('focus'));f.visibilityTarget.dispatchEvent(new Event('visibilitychange'));await f.settle();
  assert.equal(reads,1,'no listener stays after stop');assert.equal(f.sync.known,null);
});
test('A refused read is reported once, without text; a failed send is reported and retried on the next focus',async()=>{
  const denied=fixture({read:async()=>{throw Object.assign(new Error('x'),{name:'NotAllowedError'});}});
  denied.sync.start();await denied.settle();denied.advance(1000);denied.focusTarget.dispatchEvent(new Event('focus'));await denied.settle();
  assert.deepEqual(denied.statuses,[['denied','NotAllowedError']]);
  let fail=true;const f=fixture({read:async()=>'text',send:async()=>{if(fail)throw new Error('CLIPBOARD_TIMEOUT');}});
  f.sync.start();await f.settle();assert.deepEqual(f.statuses,[['failed','CLIPBOARD_TIMEOUT']]);
  fail=false;f.advance(1000);f.focusTarget.dispatchEvent(new Event('focus'));await f.settle();assert.deepEqual(f.sent,['text','text']);assert.deepEqual(f.statuses.at(-1),['sent']);
});
test('Oversized text is skipped, and a read that finishes after stop is ignored',async()=>{
  const big=fixture({read:async()=>'x'.repeat(SYNC_MAX_BYTES+1)});big.sync.start();await big.settle();assert.deepEqual(big.sent,[]);
  let finish;const slow=fixture({read:()=>new Promise(resolve=>{finish=resolve;})});slow.sync.start();slow.sync.stop();finish('late');await slow.settle();
  assert.deepEqual(slow.sent,[]);assert.deepEqual(slow.statuses,[]);
});
