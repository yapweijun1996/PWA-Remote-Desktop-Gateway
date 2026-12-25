import test from 'node:test';import assert from 'node:assert/strict';
import {registeredDevices,connectable,statusTone,offeredDevice,sameDevices,pairingOffer,secondsLeft,countdown,displayCode,pairingCommand,cleanLabel,MAX_DEVICES,PAIRABLE_TARGETS} from './device-registry.mjs';

const id=n=>'dev_'+String(n).padStart(24,'0');
const entry=(n,extra={})=>({id:id(n),label:'Mac '+n,targetOs:'macos',status:'ONLINE',createdAt:'2026-12-02T00:00:00Z',...extra});

test('Listed devices keep only server-owned display facts and never a target',()=>{
  const [device]=registeredDevices([entry(1,{host:'10.0.0.5',port:5900,protocol:'vnc',password:'x',launchUrl:'https://evil.example/'})]);
  assert.deepEqual(device,{id:id(1),label:'Mac 1',kind:'registered',targetOs:'macos',status:'ONLINE'});
});
test('A missing or unknown status is UNKNOWN, never ONLINE; malformed entries are dropped',()=>{
  const devices=registeredDevices([entry(1,{status:'online'}),entry(2,{status:undefined}),entry(3,{status:'OFFLINE'}),{id:'dev_x',label:'bad'},{id:id(4),label:''},{id:id(5)},null,entry(3),entry(6,{targetOs:'amiga'})]);
  assert.deepEqual(devices.map(d=>[d.id,d.status,d.targetOs]),[[id(1),'UNKNOWN','macos'],[id(2),'UNKNOWN','macos'],[id(3),'OFFLINE','macos'],[id(6),'ONLINE','unknown']]);
  assert.deepEqual(registeredDevices('nope'),[]);assert.deepEqual(registeredDevices(null),[]);
  assert.equal(registeredDevices(Array.from({length:MAX_DEVICES+5},(_,n)=>entry(n))).length,MAX_DEVICES);
});
test('Only an ONLINE registered device can be chosen',()=>{
  const [online,offline,unknown]=registeredDevices([entry(1),entry(2,{status:'OFFLINE'}),entry(3,{status:'whatever'})]);
  assert.equal(connectable(online),true);assert.equal(connectable(offline),false);assert.equal(connectable(unknown),false);
  assert.equal(connectable({kind:'local',status:'ONLINE'}),false);assert.equal(connectable(null),false);
  assert.deepEqual(['ONLINE','OFFLINE','UNKNOWN','x'].map(statusTone),['ok','warn','unknown','unknown']);
});
const local={id:'mac-mini',label:'Gateway Mac',kind:'local'},usable=device=>device.kind==='local'?!device.blocked:connectable(device);
const listing=(...statuses)=>registeredDevices(statuses.map((status,n)=>entry(n+1,{status})));
test('An ONLINE registered device is offered before the untested local one; an unusable device is never offered',()=>{
  const devices=[...listing('OFFLINE','ONLINE','ONLINE'),local];
  assert.equal(offeredDevice(devices,{usable}).id,id(2));
  assert.equal(offeredDevice([...listing('OFFLINE','UNKNOWN'),local],{usable}).id,'mac-mini');
  assert.equal(offeredDevice([local],{usable}).id,'mac-mini');
  assert.equal(offeredDevice([...listing('OFFLINE'),{...local,blocked:true}],{usable}),null);
  assert.equal(offeredDevice([...listing('ONLINE'),{...local,blocked:true}],{usable}).id,id(1));
  assert.equal(offeredDevice([],{usable}),null);
});
test('The page never moves away from a chosen device, except from its own pick of the local one',()=>{
  const later=[...listing('ONLINE'),local];
  assert.equal(offeredDevice(later,{current:local,usable}).id,id(1),'automatic local pick gives way to a device that came online');
  assert.equal(offeredDevice(later,{current:local,manual:true,usable}).id,'mac-mini','a local device the owner chose stays');
  assert.equal(offeredDevice(later,{current:local,consented:true,usable}).id,'mac-mini','nothing moves after the owner agreed to connect');
  const [first,second]=listing('OFFLINE','ONLINE');
  assert.equal(offeredDevice([first,second,local],{current:{...first,status:'ONLINE'},usable}),first,'an offline choice stays and carries its newest state');
  assert.equal(offeredDevice([second,local],{current:first,usable}).id,id(2),'a device that is no longer listed is replaced');
  assert.equal(offeredDevice([local],{current:first,manual:true,consented:true,usable}).id,'mac-mini');
});
test('An unchanged poll is detected so the cards are not rebuilt',()=>{
  const a=registeredDevices([entry(1),entry(2)]);
  assert.equal(sameDevices(a,registeredDevices([entry(1),entry(2)])),true);
  assert.equal(sameDevices(a,registeredDevices([entry(1),entry(2,{status:'OFFLINE'})])),false);
  assert.equal(sameDevices(a,registeredDevices([entry(1)])),false);
  assert.equal(sameDevices(a,registeredDevices([entry(1),entry(2,{label:'Renamed'})])),false);
});
test('A pairing answer needs a well-formed code and a future expiry',()=>{
  const now=Date.parse('2026-12-02T10:00:00Z');
  assert.deepEqual(pairingOffer({code:'ABCDE23456',expiresAt:'2026-12-02T10:10:00Z'},now),{code:'ABCDE23456',expiresAt:now+600000});
  for(const bad of [{code:'abcde23456',expiresAt:'2026-12-02T10:10:00Z'},{code:'ABCDE2345',expiresAt:'2026-12-02T10:10:00Z'},{code:'ABCDE23456',expiresAt:'2026-12-02T09:59:59Z'},{code:'ABCDE23456',expiresAt:'soon'},{code:'ABCDE23410',expiresAt:'2026-12-02T10:10:00Z'},null,{}])
    assert.equal(pairingOffer(bad,now),null);
  assert.equal(secondsLeft(now+600000,now),600);assert.equal(secondsLeft(now+1,now),1);assert.equal(secondsLeft(now-5,now),0);
  assert.equal(countdown(600),'10:00');assert.equal(countdown(65),'1:05');assert.equal(countdown(0),'0:00');
  assert.equal(displayCode('ABCDE23456'),'ABCDE 23456');
});
test('The pairing command names only an https origin and never carries the code',()=>{
  assert.equal(pairingCommand('https://remote-mini.example.com'),'rdg-agent --pair --gateway https://remote-mini.example.com');
  for(const bad of ['http://remote.example.com','https://remote.example.com/path','https://remote.example.com; rm -rf ~','https://a b','',null])assert.equal(pairingCommand(bad),'');
  assert.equal(pairingCommand('https://remote-mini.example.com').includes('ABCDE23456'),false);
});
test('Labels are trimmed and bounded; only targets with a real agent can be paired',()=>{
  assert.equal(cleanLabel('  Office Mac \n'),'Office Mac');assert.equal(cleanLabel('a\u0000b'),'ab');
  assert.equal(cleanLabel(''),'');assert.equal(cleanLabel('   '),'');assert.equal(cleanLabel('x'.repeat(61)),'');assert.equal(cleanLabel(null),'');
  assert.deepEqual([...PAIRABLE_TARGETS],['macos']);
});
