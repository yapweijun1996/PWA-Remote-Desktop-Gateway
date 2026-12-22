import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {readFileSync} from 'node:fs';
import {logicalKey,encodeKey,RemoteInput,SOFT_TEXT_MAX_PER_SECOND,COMMAND_KEY_CANDIDATES,SCROLL_MAX_CLICKS,SCROLL_WINDOW_MS,SCROLL_SPEEDS,DEFAULT_SCROLL_SPEED,WHEEL_BURST,WHEEL_BACKLOG_CLICKS,WHEEL_CLICKS_PER_SECOND} from './input.mjs';
const keysyms={CommandLeft:0xffe7,CommandRight:0xffe8,OptionLeft:0xffe9,OptionRight:0xffea,ControlLeft:0xffe3,ControlRight:0xffe4};
function fixture(profile='windows-alt-command',calibrated=keysyms){
  globalThis.window=new EventTarget();const surface=new EventTarget();globalThis.document=new EventTarget();document.hidden=false;document.activeElement=surface;surface.blur=()=>{};surface.focus=()=>{};
  let keyboard,transitions=[],failures=[];
  class Keyboard{constructor(){keyboard=this;}reset(){}}
  class State{constructor(x,y,left,middle,right,up,down){Object.assign(this,{x,y,left,middle,right,up,down});}}
  class Mouse{static State=State;onEach(){}}Mouse.Touchpad=Mouse;
  const input=new RemoteInput({surface,client:{sendKeyEvent:(down,key)=>transitions.push([key,down]),sendMouseState:()=>{}},Guacamole:{Keyboard,Mouse},profile,keysyms:calibrated,onPause:()=>{},onFailure:e=>failures.push(e)});
  input.start('control');input.enabled=true;return{input,keyboard,transitions,failures,surface};
}
test('Calibrated mapping preserves Control and distinguishes Meta/Super logical aliases',()=>{assert.equal(logicalKey(0xffe3),'ControlLeft');assert.equal(encodeKey(logicalKey(0xffe3),keysyms),0xffe3);assert.equal(logicalKey(0xffeb),'CommandLeft');assert.equal(logicalKey(0xffe7),'CommandLeft');assert.throws(()=>encodeKey('Unknown',keysyms));});
test('Only observed physical Left Alt maps to Command; Right Alt remains Option',()=>{const f=fixture();f.input.leftAltPhysical=true;f.keyboard.onkeydown(0xffe9);f.keyboard.onkeyup(0xffe9);f.keyboard.onkeydown(0xffea);f.keyboard.onkeyup(0xffea);assert.deepEqual(f.transitions,[[0xffe7,1],[0xffe7,0],[0xffea,1],[0xffea,0]]);f.input.dispose();});
test('Blur and profile changes release original owned mapping',()=>{const f=fixture();f.input.leftAltPhysical=true;f.keyboard.onkeydown(0xffe9);f.surface.dispatchEvent(new Event('blur'));assert.deepEqual(f.transitions,[[0xffe7,1],[0xffe7,0]]);assert.equal(f.input.enabled,false);f.input.setProfile('windows-native');assert.equal(f.input.keys.profile,'windows-native');f.input.dispose();});
test('Synthetic AltGr modifiers do not leak Control/Command',()=>{const f=fixture();f.input.altGraph=true;f.keyboard.onkeydown(0xffe3);f.keyboard.onkeydown(0xffea);f.keyboard.onkeydown(64);f.keyboard.onkeyup(64);assert.deepEqual(f.transitions,[[64,1],[64,0]]);f.input.dispose();});
test('View mode, unfocused surface and Unicode fallback emit no typing',()=>{const f=fixture();f.input.start('view');f.keyboard.onkeydown(99);f.input.start('control');document.activeElement=null;f.keyboard.onkeydown(99);document.activeElement=f.surface;f.input.enabled=true;f.keyboard.onkeydown(0x01004f60);assert.deepEqual(f.transitions,[]);f.input.dispose();});
test('View-only status survives resize-style pause and focus loss without enabling input',()=>{const f=fixture();const messages=[];f.input.onPause=message=>messages.push(message);f.input.start('view');f.input.pause();f.surface.dispatchEvent(new Event('blur'));assert.deepEqual(messages,['View only','View only','View only']);assert.equal(f.input.enabled,false);assert.deepEqual(f.transitions,[]);f.input.dispose();});
test('Latch releases after the next physical character',()=>{const f=fixture();f.input.toggle('CommandLeft');f.keyboard.onkeydown(99);f.keyboard.onkeyup(99);assert.deepEqual(f.transitions,[[0xffe7,1],[99,1],[99,0],[0xffe7,0]]);assert.equal(f.input.latches.size,0);f.input.dispose();});
test('Physical alias ownership is balanced and a virtual chord waits for a clean boundary',()=>{const f=fixture();f.input.leftAltPhysical=true;f.keyboard.onkeydown(0xffe9);f.keyboard.onkeydown(0xffeb);f.keyboard.onkeyup(0xffe9);assert.deepEqual(f.transitions,[[0xffe7,1]]);f.input.chord('copy');assert.deepEqual(f.failures,[]);f.keyboard.onkeyup(0xffeb);assert.deepEqual(f.transitions,[[0xffe7,1],[0xffe7,0]]);f.input.dispose();});

test('Protocol refcounts preserve two sides when the target collapses keysyms',()=>{const f=fixture('mac-native',{...keysyms,CommandRight:keysyms.CommandLeft});f.keyboard.onkeydown(0xffeb);f.keyboard.onkeydown(0xffec);f.keyboard.onkeyup(0xffeb);assert.deepEqual(f.transitions,[[0xffe7,1]]);f.keyboard.onkeyup(0xffec);assert.deepEqual(f.transitions,[[0xffe7,1],[0xffe7,0]]);f.input.dispose();});
test('Composition pauses ASCII commits and focus cleanup discards raw modifier metadata',()=>{const f=fixture();f.input.leftAltPhysical=true;f.input.altGraph=true;f.surface.dispatchEvent(new Event('compositionstart'));f.keyboard.onkeydown(99);assert.equal(f.input.enabled,false);assert.equal(f.input.leftAltPhysical,false);assert.equal(f.input.altGraph,false);assert.deepEqual(f.transitions,[]);f.input.dispose();});

function scrollFixture(){
  globalThis.window=new EventTarget();globalThis.document=new EventTarget();document.hidden=false;
  const surface=new EventTarget(),attributes={};document.activeElement=surface;surface.blur=()=>{};surface.focus=()=>{};surface.setAttribute=(name,value)=>{attributes[name]=value;};
  class Keyboard{reset(){}}
  class State{constructor(x,y,left,middle,right,up,down){Object.assign(this,{x,y,left,middle,right,up,down});}}
  class Mouse{static State=State;onEach(){}}Mouse.Touchpad=Mouse;
  let time=0,timerId=0;const sent=[],timers=new Map();
  const input=new RemoteInput({surface,client:{getDisplay:()=>({getScale:()=>1,getWidth:()=>1000,getHeight:()=>1000}),sendMouseState:state=>sent.push({...state}),sendKeyEvent(){}},
    Guacamole:{Keyboard,Mouse},profile:'mac-native',keysyms,onPause:()=>{},onFailure:error=>{throw new Error(error);},clock:()=>time,
    schedule:fn=>{timers.set(++timerId,fn);return timerId;},cancel:id=>timers.delete(id)});
  input.start('control');input.enabled=true;
  const defaultSpeed=input.pixelsPerClick;input.setScrollSpeed('normal');   // most cases below assume 30 px per click
  const wheelEvent=(deltaY,deltaMode=0,type='wheel')=>Object.assign(new Event(type,{cancelable:true}),{deltaY,deltaMode,clientX:7,clientY:9});
  const wheel=(deltaY,deltaMode)=>{const event=wheelEvent(deltaY,deltaMode);surface.dispatchEvent(event);return event;};
  const clicks=()=>sent.filter(state=>state.up||state.down);
  const runTimers=()=>{for(const [id,fn] of [...timers]){timers.delete(id);fn();}};
  return {input,surface,sent,attributes,wheel,wheelEvent,clicks,runTimers,timers,defaultSpeed,tick:ms=>{time+=ms;},State};
}
test('Touch scroll clicks are bounded per window in press/release pairs and resume in the next window',()=>{
  const f=scrollFixture(),touch=direction=>{f.input.sendPointer(new f.State(5,5,false,false,false,direction==='up',direction==='down'),true);f.input.sendPointer(new f.State(5,5,false,false,false,false,false),true);};
  for(let n=0;n<25;n++)touch(n%2?'up':'down');
  assert.equal(f.sent.length,SCROLL_MAX_CLICKS*2);
  f.sent.forEach((state,index)=>assert.equal(Boolean(state.up||state.down),index%2===0,'every press is followed by its release'));
  f.input.sendPointer(new f.State(9,9,false,false,false,false,false),true);assert.equal(f.sent.length,SCROLL_MAX_CLICKS*2+1,'pointer moves are never throttled');
  f.tick(SCROLL_WINDOW_MS-1);touch('up');assert.equal(f.sent.length,SCROLL_MAX_CLICKS*2+1);
  f.tick(1);touch('up');assert.equal(f.sent.length,SCROLL_MAX_CLICKS*2+3);
});
test('Wheel pixels convert to clicks keeping the remainder, with direction, position and units',()=>{
  const f=scrollFixture();
  let event=f.wheel(100);assert.equal(event.defaultPrevented,true);assert.equal(f.clicks().length,3,'100px at 30px/click, remainder 10 kept');
  f.wheel(100);f.wheel(100);assert.equal(f.clicks().length,10,'300px total = 10 clicks; Guacamole alone would send 5');
  assert.deepEqual([f.sent.at(-2).down,f.sent.at(-2).up,f.sent.at(-1).down,f.sent.at(-1).up],[true,false,false,false],'press then release, scrolling down');
  assert.deepEqual([f.sent.at(-2).x,f.sent.at(-2).y],[0,0],'position falls back to the last pointer when the surface has no geometry');
  const fresh=()=>{f.sent.length=0;f.input.wheelPixels=0;f.tick(1000);};
  fresh();f.wheel(-60);assert.equal(f.clicks().length,2);assert.equal(f.clicks()[0].up,true);
  fresh();f.wheel(3,1);assert.equal(f.clicks().length,1,'3 lines = 54px');
  fresh();f.wheel(1,2);assert.equal(f.clicks().length,9,'1 page = 288px');
  fresh();f.input.setScrollSpeed('fast');f.wheel(100);assert.equal(f.clicks().length,6);
  fresh();f.input.setScrollSpeed('faster');f.wheel(100);assert.equal(f.clicks().length,12);
  fresh();f.input.setScrollSpeed('max');f.wheel(100);assert.equal(f.clicks().length,25);
  fresh();f.input.setScrollSpeed('slow');f.wheel(100);assert.equal(f.clicks().length,1);
  f.input.setScrollSpeed('bogus');fresh();f.wheel(100);assert.equal(f.clicks().length,1,'unknown speed keeps the current one');
});
test('The default speed follows a Mac line click and a sustained flick is paced, not truncated',()=>{
  const f=scrollFixture();assert.equal(DEFAULT_SCROLL_SPEED,'fast');assert.equal(f.defaultSpeed,SCROLL_SPEEDS.fast);
  assert.ok(WHEEL_CLICKS_PER_SECOND*2<1000,'wheel traffic stays under the gateway limit of 1000 messages/s');
  // 1 s of 60 Hz events at 50 px each = 3000 px = 200 clicks at 15 px: all of it is delivered, none dropped
  f.input.setScrollSpeed('fast');let delivered=0;
  for(let n=0;n<60;n++){f.wheel(50);f.tick(1000/60);f.runTimers();}
  for(let n=0;n<400&&f.timers.size;n++){f.tick(4);f.runTimers();}
  assert.equal(f.clicks().length,Math.floor(3000/15),'a 3000 px scroll becomes 200 clicks');
  assert.ok(f.clicks().length<=WHEEL_BACKLOG_CLICKS);
});
test('A huge flick is delayed, not dropped, and the backlog is bounded',()=>{
  const f=scrollFixture();f.wheel(30*500);   // 500 clicks of travel; only 200 may wait
  assert.equal(f.clicks().length,WHEEL_BURST,'burst first');assert.equal(f.timers.size,1,'remainder is scheduled');
  for(let n=0;n<2000&&f.timers.size;n++){f.tick(4);f.runTimers();}
  assert.equal(f.clicks().length,WHEEL_BACKLOG_CLICKS,'backlog drains completely, capped at 200 clicks');
  assert.equal(f.timers.size,0);
  const before=f.sent.length;f.tick(1000);f.runTimers();assert.equal(f.sent.length,before,'nothing is replayed later');
  f.sent.length=0;f.tick(1000);f.wheel(30*100);assert.ok(f.clicks().length>0);f.input.pause();assert.equal(f.timers.size,0,'pause cancels the pending backlog');
  const after=f.sent.length;f.tick(1000);f.runTimers();assert.equal(f.sent.length,after,'a paused surface never replays scroll');
});
test('Wheel and touch reach Guacamole only from the active controller; otherwise the browser keeps its local scroll',()=>{
  const f=scrollFixture();
  const fires=(type,cancelable=true)=>{const event=f.wheelEvent(100,0,type);let stopped=false;event.stopPropagation=()=>{stopped=true;};f.surface.dispatchEvent(event);return {stopped,prevented:event.defaultPrevented};};
  for(const type of ['wheel','mousewheel','DOMMouseScroll']){
    assert.deepEqual(fires(type),{stopped:true,prevented:true},type+' active: handled here, Guacamole never sees it');
    f.input.enabled=false;assert.deepEqual(fires(type),{stopped:true,prevented:false},type+' paused: local scroll');f.input.enabled=true;
  }
  f.sent.length=0;f.input.enabled=false;f.wheel(500);f.input.enabled=true;f.tick(1000);f.runTimers();assert.equal(f.sent.length,0,'paused wheel sends nothing');
  document.activeElement=null;assert.equal(fires('wheel').prevented,false,'unfocused');document.activeElement=f.surface;
  const touch=type=>{const event=new Event(type,{cancelable:true});let stopped=false;event.stopPropagation=()=>{stopped=true;};f.surface.dispatchEvent(event);return stopped;};
  for(const type of ['touchstart','touchmove','touchend','touchcancel'])assert.equal(touch(type),false,type+' control');
  f.input.start('view');f.input.enabled=true;assert.equal(f.attributes['data-mode'],'view');
  for(const type of ['touchstart','touchmove','touchend','touchcancel'])assert.equal(touch(type),true,type+' view-only');
  assert.deepEqual(fires('wheel'),{stopped:true,prevented:false},'view-only wheel scrolls locally');
});

test('The Command key code can be trialed per page: chords use it, held keys release with the old code, server value restores',()=>{
  const f=fixture('windows-native');
  f.input.chord('paste');assert.deepEqual(f.transitions,[[0xffe7,1],[118,1],[118,0],[0xffe7,0]],'server setting by default');
  for(const [name,[left]] of Object.entries(COMMAND_KEY_CANDIDATES).filter(([,pair])=>pair)){
    f.transitions.length=0;f.input.setCommandKey(name);f.input.enabled=true;f.input.chord('paste');
    assert.deepEqual(f.transitions,[[left,1],[118,1],[118,0],[left,0]],name);
  }
  f.transitions.length=0;f.input.toggle('CommandLeft');   // latch held with the last candidate (Meta)
  f.input.setCommandKey('super');assert.deepEqual(f.transitions,[[0xffe7,1],[0xffe7,0]],'a held Command is released with the code it was pressed with');
  f.transitions.length=0;f.input.setCommandKey('bogus');f.input.setCommandKey('server');f.input.enabled=true;f.input.chord('paste');
  assert.deepEqual(f.transitions,[[0xffe7,1],[118,1],[118,0],[0xffe7,0]],'server setting restored; unknown names ignored');
});

// ---- automatic clipboard: Command+V sends the local text first (host agent) ------------------------------------------------
function pasteFixture(onPasteText,{keysyms:map=keysyms}={}) {
  globalThis.window=new EventTarget();const surface=new EventTarget();globalThis.document=new EventTarget();document.hidden=false;document.activeElement=surface;surface.blur=()=>{};surface.focus=()=>{};
  class Keyboard{reset(){}}
  class State{constructor(x,y,left,middle,right,up,down){Object.assign(this,{x,y,left,middle,right,up,down});}}
  class Mouse{static State=State;onEach(){}}Mouse.Touchpad=Mouse;
  const transitions=[],pauses=[],timers=new Map();let timerId=0;
  const input=new RemoteInput({surface,client:{sendKeyEvent:(down,key)=>transitions.push([key,down]),sendMouseState:()=>{}},Guacamole:{Keyboard,Mouse},profile:'mac-native',keysyms:map,
    onPause:message=>pauses.push(message),onFailure:error=>{throw new Error(error);},onPasteText,
    schedule:fn=>{timers.set(++timerId,fn);return timerId;},cancel:id=>timers.delete(id)});
  input.start('control');input.enabled=true;
  const reachedGuacamole=[];surface.addEventListener('keydown',e=>reachedGuacamole.push(e.code));
  const key=(type,code,keyName,extra={})=>{const e=Object.assign(new Event(type,{cancelable:true}),{code,key:keyName,metaKey:false,ctrlKey:false,altKey:false,shiftKey:false,repeat:false,getModifierState:()=>false},extra);surface.dispatchEvent(e);return e;};
  const paste=text=>{const e=Object.assign(new Event('paste',{cancelable:true}),{clipboardData:{getData:type=>type==='text/plain'?text:''}});document.dispatchEvent(e);return e;};
  const runTimers=()=>{for(const [id,fn] of [...timers]){timers.delete(id);fn();}};
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  return {input,surface,transitions,pauses,timers,reachedGuacamole,key,paste,runTimers,settle};
}
test('Command+V sends the pasted local text first, then types V while Command is still held',async()=>{
  const sent=[];const f=pasteFixture(async text=>{sent.push(text);});
  f.key('keydown','MetaLeft','Meta',{metaKey:true});
  const down=f.key('keydown','KeyV','v',{metaKey:true});
  assert.equal(down.defaultPrevented,false,'the browser keeps its paste default so the paste event fires');
  assert.deepEqual(f.reachedGuacamole,['MetaLeft'],'the held V never reaches the normal key path');
  assert.equal(f.timers.size,1,'a bounded wait for the paste event is armed');
  const event=f.paste('hello 你好');assert.equal(event.defaultPrevented,true);assert.deepEqual(sent,['hello 你好']);
  assert.deepEqual(f.transitions,[],'V waits for the Mac to confirm the text');
  await f.settle();assert.deepEqual(f.transitions,[[118,1],[118,0]]);assert.equal(f.timers.size,0);
  f.key('keyup','KeyV','v',{metaKey:true});
});
test('Without a paste event Command+V falls back to a plain V after the wait, and an empty clipboard pastes the Mac clipboard',async()=>{
  const sent=[];const f=pasteFixture(async text=>{sent.push(text);});
  f.key('keydown','MetaLeft','Meta',{metaKey:true});f.key('keydown','KeyV','v',{metaKey:true});f.runTimers();
  assert.deepEqual(f.transitions,[[118,1],[118,0]]);assert.deepEqual(sent,[]);
  f.transitions.length=0;f.key('keyup','KeyV','v',{metaKey:true});f.key('keydown','KeyV','v',{metaKey:true});f.paste('');
  assert.deepEqual(f.transitions,[[118,1],[118,0]]);assert.deepEqual(sent,[],'nothing textual: no transfer is attempted');
});
test('A failed transfer pastes nothing and says so; too-large text uses its own message',async()=>{
  for(const [code,expected] of [['CLIPBOARD_TIMEOUT','The text could not be sent'],['CLIPBOARD_TOO_LARGE','']]) {
    const f=pasteFixture(async()=>{throw new Error(code);});
    f.key('keydown','MetaLeft','Meta',{metaKey:true});f.key('keydown','KeyV','v',{metaKey:true});f.paste('x');await f.settle();
    assert.deepEqual(f.transitions,[],`${code}: no V is typed after a failed transfer`);
    assert.equal(f.pauses.length>0,true);if(expected)assert.match(f.pauses.at(-1),new RegExp(expected));
  }
});
test('Releasing Command while the text is in flight, losing focus, or pausing never types a stray V',async()=>{
  let finish;const f=pasteFixture(()=>new Promise(resolve=>{finish=resolve;}));
  f.key('keydown','MetaLeft','Meta',{metaKey:true});f.key('keydown','KeyV','v',{metaKey:true});f.paste('x');
  f.key('keyup','MetaLeft','Meta');finish();await f.settle();
  assert.deepEqual(f.transitions.filter(([key])=>key===118),[],'Command was released first: V would have been typed alone');
  const g=pasteFixture(async()=>{});g.key('keydown','MetaLeft','Meta',{metaKey:true});g.key('keydown','KeyV','v',{metaKey:true});
  g.surface.dispatchEvent(new Event('blur'));assert.equal(g.timers.size,0,'a pending wait is cancelled by blur');g.paste('x');await g.settle();
  assert.deepEqual(g.transitions.filter(([key])=>key===118),[],'a paste event after the pause is ignored');
});
test('Only a plain Command+V is intercepted, and only when automatic paste is enabled and the surface owns input',()=>{
  const f=pasteFixture(async()=>{});
  f.key('keydown','MetaLeft','Meta',{metaKey:true});
  f.key('keydown','KeyV','v',{metaKey:true,shiftKey:true});f.key('keydown','KeyC','c',{metaKey:true});f.key('keydown','KeyV','v',{metaKey:true,repeat:true});
  assert.equal(f.timers.size,0);assert.deepEqual(f.reachedGuacamole.slice(1),['KeyV','KeyC','KeyV']);
  document.activeElement=null;f.key('keydown','KeyV','v',{metaKey:true});assert.equal(f.timers.size,0,'an unfocused surface does not hold keys');
  const off=pasteFixture(null);off.key('keydown','MetaLeft','Meta',{metaKey:true});off.key('keydown','KeyV','v',{metaKey:true});
  assert.equal(off.timers.size,0);assert.deepEqual(off.reachedGuacamole,['MetaLeft','KeyV'],'the VNC path is unchanged');
});

function altPasteFixture(readClipboard,onPasteText=async()=>{},notes=[]) {
  const f=pasteFixture(onPasteText);f.input.dispose();
  globalThis.window=new EventTarget();const surface=new EventTarget();globalThis.document=new EventTarget();document.hidden=false;document.activeElement=surface;surface.blur=()=>{};surface.focus=()=>{};
  class Keyboard{reset(){}}
  class State{constructor(x,y,left,middle,right,up,down){Object.assign(this,{x,y,left,middle,right,up,down});}}
  class Mouse{static State=State;onEach(){}}Mouse.Touchpad=Mouse;
  const transitions=[],timers=new Map();let timerId=0;
  const input=new RemoteInput({surface,client:{sendKeyEvent:(down,key)=>transitions.push([key,down]),sendMouseState:()=>{}},Guacamole:{Keyboard,Mouse},profile:'windows-alt-command',keysyms,
    onPause:message=>notes.push(message),onFailure:error=>{throw new Error(error);},onPasteText,readClipboard,
    schedule:fn=>{timers.set(++timerId,fn);return timerId;},cancel:id=>timers.delete(id)});
  input.start('control');input.enabled=true;
  const reachedGuacamole=[];surface.addEventListener('keydown',e=>reachedGuacamole.push(e.code));
  const key=(type,code,keyName,extra={})=>{const e=Object.assign(new Event(type,{cancelable:true}),{code,key:keyName,metaKey:false,ctrlKey:false,altKey:false,shiftKey:false,repeat:false,getModifierState:()=>false},extra);surface.dispatchEvent(e);return e;};
  const runTimers=()=>{for(const [id,fn] of [...timers]){timers.delete(id);fn();}};
  return {input,surface,transitions,timers,reachedGuacamole,key,runTimers,settle:()=>new Promise(resolve=>setImmediate(resolve))};
}
test('Windows Left Alt → Command: Left Alt+V reads the local clipboard once, sends it first, then pastes',async()=>{
  const sent=[];let reads=0;const f=altPasteFixture(async()=>{reads++;return 'from windows 你好';},async text=>{sent.push(text);});
  f.key('keydown','AltLeft','Alt',{altKey:true});const down=f.key('keydown','KeyV','v',{altKey:true});
  assert.equal(down.defaultPrevented,true,'Alt+V has no browser paste default to keep');
  assert.deepEqual(f.reachedGuacamole,['AltLeft'],'the held V never reaches the normal key path');
  await f.settle();assert.equal(reads,1);assert.deepEqual(sent,['from windows 你好']);
  await f.settle();assert.deepEqual(f.transitions,[[118,1],[118,0]]);assert.equal(f.timers.size,0);
});
test('Left Alt+V pastes nothing and says why when the local clipboard cannot be read, and a late read is ignored',async()=>{
  const sent=[],notes=[];
  const refused=altPasteFixture(async()=>{throw Object.assign(new Error('denied'),{name:'NotAllowedError'});},async text=>{sent.push(text);},notes);
  refused.key('keydown','AltLeft','Alt',{altKey:true});refused.key('keydown','KeyV','v',{altKey:true});await refused.settle();
  assert.deepEqual(sent,[]);assert.deepEqual(refused.transitions.filter(([key])=>key===118),[],'the Mac is not pasted with its old clipboard');
  assert.match(notes.at(-1),/Allow/i,'the refusal is explained');
  let resolve;const late=altPasteFixture(()=>new Promise(r=>{resolve=r;}),async text=>{sent.push(text);},notes);
  late.key('keydown','AltLeft','Alt',{altKey:true});late.key('keydown','KeyV','v',{altKey:true});late.runTimers();
  assert.deepEqual(late.transitions.filter(([key])=>key===118),[]);assert.match(notes.at(-1),/clipboard/i);
  resolve('late');await late.settle();await late.settle();
  assert.deepEqual(late.transitions.filter(([key])=>key===118),[],'a late read never pastes');assert.deepEqual(sent,[]);
});
test('Alt+V is not intercepted for Right Alt, AltGr, or other profiles, so Control and Option semantics stay',()=>{
  const f=altPasteFixture(async()=>'x');
  f.key('keydown','AltRight','Alt',{altKey:true});f.key('keydown','KeyV','v',{altKey:true});
  assert.equal(f.timers.size,0,'Right Alt stays Option');
  const g=pasteFixture(async()=>{});g.key('keydown','AltLeft','Alt',{altKey:true});g.key('keydown','KeyV','v',{altKey:true});
  assert.equal(g.timers.size,0,'mac-native Left Alt stays Option');
  g.key('keydown','ControlLeft','Control',{ctrlKey:true});g.key('keydown','KeyV','v',{ctrlKey:true});assert.equal(g.timers.size,0,'Control+V stays Control');
});

test('A plain V (no Command) is typed normally and its key-up is never swallowed, so the key cannot stick',()=>{
  const f=pasteFixture(async()=>{});const up=[];f.surface.addEventListener('keyup',e=>up.push(e.code));
  f.key('keydown','KeyV','v');assert.equal(f.timers.size,0,'a plain V is not held back');assert.deepEqual(f.reachedGuacamole,['KeyV']);
  f.key('keyup','KeyV','v');assert.deepEqual(up,['KeyV'],'its key-up reaches the normal key path');
  // Command+V then plain V: only the held-back V's key-up is consumed.
  f.key('keydown','MetaLeft','Meta',{metaKey:true});f.key('keydown','KeyV','v',{metaKey:true});f.runTimers();up.length=0;
  f.key('keyup','KeyV','v',{metaKey:true});assert.deepEqual(up,[],'the held-back V key-up is consumed once');
  f.key('keyup','KeyV','v');assert.deepEqual(up,['KeyV'],'the next V key-up is not');
});

// macOS browsers send no key-up for V while Command is held, so the held-back V's key-up never arrives.
test('macOS: after Command+V with no V key-up, the next plain V is released on the Mac (vendored Guacamole.Keyboard)',()=>{
  globalThis.window=new EventTarget();globalThis.document=new EventTarget();document.hidden=false;
  // The vendored keyboard listens with capture on the same node as RemoteInput; one EventTarget keeps their registration order.
  const surface=new EventTarget();document.activeElement=surface;surface.blur=()=>{};surface.focus=()=>{};
  const context=vm.createContext({window,document,navigator:{platform:'MacIntel'},setTimeout:()=>0,clearTimeout(){},setInterval:()=>0,clearInterval(){}});context.window=context;
  vm.runInContext(readFileSync(new URL('../vendor/all.min.js',import.meta.url),'utf8'),context);
  class State{constructor(x,y,left,middle,right,up,down){Object.assign(this,{x,y,left,middle,right,up,down});}}
  class Mouse{static State=State;onEach(){}}Mouse.Touchpad=Mouse;
  const sent=[];
  const input=new RemoteInput({surface,client:{sendKeyEvent:(down,key)=>sent.push([key,down]),sendMouseState(){}},Guacamole:{Keyboard:context.Guacamole.Keyboard,Mouse},profile:'mac-native',keysyms,
    onPause(){},onFailure:error=>assert.fail(error),onPasteText:async()=>{},schedule:fn=>{fn.pending=true;return fn;},cancel(){}});
  input.start('control');input.enabled=true;
  const key=(type,code,keyName,keyCode,metaKey=false)=>surface.dispatchEvent(Object.assign(new Event(type,{cancelable:true}),{code,key:keyName,keyCode,which:keyCode,location:code==='MetaLeft'?1:0,metaKey,ctrlKey:false,altKey:false,shiftKey:false,repeat:false,getModifierState:()=>false}));
  key('keydown','MetaLeft','Meta',91,true);key('keydown','KeyV','v',86,true);input.settlePaste('');
  key('keyup','MetaLeft','Meta',91);          // no key-up for V: macOS does not send one
  sent.length=0;key('keydown','KeyV','v',86);
  surface.dispatchEvent(Object.assign(new Event('keypress',{cancelable:true}),{charCode:118,keyCode:118,which:118,getModifierState:()=>false}));   // browsers fire this for printable keys
  key('keyup','KeyV','v',86);
  assert.deepEqual(sent,[[118,1],[118,0]]);input.dispose();
});
test('A repeated V that reaches the normal key path after a held-back Left Alt+V is released by its key-up',async()=>{
  const f=altPasteFixture(async()=>'x');const up=[];f.surface.addEventListener('keyup',e=>up.push(e.code));
  f.key('keydown','AltLeft','Alt',{altKey:true});f.key('keydown','KeyV','v',{altKey:true});await f.settle();
  f.key('keydown','KeyV','v',{altKey:true,repeat:true});assert.deepEqual(f.reachedGuacamole,['AltLeft','KeyV']);
  f.key('keyup','KeyV','v',{altKey:true});assert.deepEqual(up,['KeyV']);
});

// ---- soft-keyboard text is bounded: the gateway ends a session above 1000 messages/s (two messages per character) -----------
function textFixture(){
  const f=fixture('mac-native'),notes=[],rejected=[];let time=0;
  f.input.onPause=message=>notes.push(message);f.input.clock=()=>time;
  const textarea=new EventTarget();textarea.addEventListener('rdg-text-rejected',()=>rejected.push(true));
  f.input.setKeyboardSurface(textarea);f.input.enabled=true;document.activeElement=textarea;notes.length=0;
  return {...f,notes,rejected,textarea,tick:ms=>{time+=ms;},turn:()=>new Promise(resolve=>setImmediate(resolve))};
}
test('A commit too long for the gateway rate is rejected whole, with a visible message and nothing queued',async()=>{
  const f=textFixture();assert.ok(SOFT_TEXT_MAX_PER_SECOND*2<1000);
  assert.equal(f.input.text('a'.repeat(600)),false);assert.deepEqual(f.transitions,[]);
  assert.match(f.notes.at(-1),new RegExp(String(SOFT_TEXT_MAX_PER_SECOND)));assert.equal(f.rejected.length,1);
  await f.turn();f.tick(5000);assert.deepEqual(f.transitions,[],'nothing is typed later');
  assert.equal(f.input.text('b'),true);assert.equal(f.transitions.length,2);f.input.dispose();
});
test('Commits and soft keys share one rolling per-second budget',async()=>{
  const f=textFixture(),max=SOFT_TEXT_MAX_PER_SECOND;
  assert.equal(f.input.text('a'.repeat(max-1)),true);f.tick(500);assert.equal(f.input.textKey('keysym:65293'),true);
  assert.equal(f.input.textKey('keysym:65293'),false);assert.equal(f.transitions.length,max*2);
  await f.turn();f.tick(499);assert.equal(f.input.text('b'),false);
  await f.turn();f.tick(1);assert.equal(f.input.text('b'),true,'the first commit has aged out');f.input.dispose();
});
test('After a rejection the rest of the same browser edit is dropped, so no later line or Enter runs',async()=>{
  const f=textFixture();
  assert.equal(f.input.text('a'.repeat(600)),false);
  assert.equal(f.input.textKey('keysym:65293'),false);assert.equal(f.input.text('rm x'),false);
  assert.deepEqual(f.transitions,[]);assert.equal(f.notes.length,1,'one message per rejected edit');
  await f.turn();assert.equal(f.input.textKey('keysym:65293'),true);f.input.dispose();
});
