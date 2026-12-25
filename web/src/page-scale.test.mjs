import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {keepPageScale} from './page-scale.mjs';

const page=()=>{const listeners=[];return {listeners,addEventListener:(...args)=>listeners.push(args)};};
test('A page pinch is refused on touch devices only; nothing else is listened to',()=>{
  const phone=page(),computer=page();
  assert.equal(keepPageScale({document:phone,navigator:{maxTouchPoints:5}}),true);
  assert.deepEqual(phone.listeners.map(([type,,options])=>[type,options]),[['gesturestart',{passive:false}]]);
  let refused=0;const [,handler]=phone.listeners[0];
  handler({cancelable:true,preventDefault:()=>refused++});handler({cancelable:false,preventDefault:()=>refused++});assert.equal(refused,1);
  assert.equal(keepPageScale({document:computer,navigator:{maxTouchPoints:0}}),false);assert.equal(computer.listeners.length,0);
  assert.equal(keepPageScale({document:null,navigator:{maxTouchPoints:5}}),false);
});
test('Every page shell uses the same phone viewport',()=>{
  const expected='<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">';
  for(const file of ['index.html','offline.html'])assert.equal(readFileSync(new URL('../public/'+file,import.meta.url),'utf8').split(expected).length,2,file);
  // The gateway writes its own sign-in and sign-in error pages.
  const login=readFileSync(new URL('../../gateway/src/main/java/com/rdg/LoginServlet.java',import.meta.url),'utf8').replaceAll('\\"','"');
  assert.equal(login.split(expected).length,3);assert.equal(login.split('name="viewport"').length,3);
});
