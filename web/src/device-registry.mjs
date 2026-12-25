/**
 * Registered devices (docs/20): pure helpers for the launcher. A device is only what the gateway lists; the browser never
 * supplies a host, port or protocol, and a status the gateway did not report as ONLINE is never shown as online.
 */
export const DEVICE_ID=/^dev_[0-9a-f]{24}$/;
export const PAIRING_CODE=/^[A-Z2-9]{10}$/;
export const STATUSES=Object.freeze(['ONLINE','OFFLINE','UNKNOWN']);
export const TARGETS=Object.freeze(['macos','windows','linux']);
/** Targets with an agent that exists today; the others stay out of the Add device form until their agent does. */
export const PAIRABLE_TARGETS=Object.freeze(['macos']);
export const MAX_DEVICES=32,MAX_LABEL=60,POLL_MS=10000,PAIRING_POLL_MS=3000;

const label=value=>typeof value==='string'&&value.trim().length>0&&value.length<=120;

/** Keeps only well-formed entries; an unknown or missing status becomes UNKNOWN, never ONLINE. */
export function registeredDevices(list){
  if(!Array.isArray(list))return [];
  const seen=new Set(),devices=[];
  for(const entry of list.slice(0,MAX_DEVICES)){
    if(!entry||typeof entry.id!=='string'||!DEVICE_ID.test(entry.id)||seen.has(entry.id)||!label(entry.label))continue;
    seen.add(entry.id);
    devices.push({id:entry.id,label:entry.label,kind:'registered',targetOs:TARGETS.includes(entry.targetOs)?entry.targetOs:'unknown',
      status:STATUSES.includes(entry.status)?entry.status:'UNKNOWN'});
  }
  return devices;
}

/** Only a device the gateway reports ONLINE can be chosen for a connection. */
export const connectable=device=>device?.kind==='registered'&&device.status==='ONLINE';
export const statusTone=status=>status==='ONLINE'?'ok':status==='OFFLINE'?'warn':'unknown';

/**
 * Which device the launcher offers. Without a choice this is the first usable registered device, whose state is known,
 * then the usable local one, whose desktop is untested. A listed choice stays, also when its device goes offline: the page
 * never moves to another machine by itself. The one exception is its own pick of the local device, which gives way to a
 * registered device that comes online while the owner has neither chosen a device nor agreed to connect.
 */
export function offeredDevice(devices,{current=null,manual=false,consented=false,usable=connectable}={}){
  const online=devices.find(device=>device.kind==='registered'&&usable(device))??null;
  const listed=current?devices.find(device=>device.id===current.id)??null:null;
  if(!listed)return online??devices.find(usable)??null;
  return listed.kind==='local'&&online&&!manual&&!consented?online:listed;
}

/** Order-independent change check so an unchanged poll does not rebuild the cards (and close an open menu). */
export function sameDevices(a,b){
  if(a.length!==b.length)return false;
  return a.every((device,index)=>{const other=b[index];return device.id===other.id&&device.label===other.label&&device.status===other.status&&device.targetOs===other.targetOs;});
}

/** A pairing answer is usable only with a well-formed code and an expiry in the future. */
export function pairingOffer(answer,now=Date.now()){
  const expiresAt=Date.parse(answer?.expiresAt??'');
  if(typeof answer?.code!=='string'||!PAIRING_CODE.test(answer.code)||!Number.isFinite(expiresAt)||expiresAt<=now)return null;
  return {code:answer.code,expiresAt};
}
export const secondsLeft=(expiresAt,now=Date.now())=>Math.max(0,Math.ceil((expiresAt-now)/1000));
export function countdown(seconds){const minutes=Math.floor(seconds/60);return `${minutes}:${String(seconds%60).padStart(2,'0')}`;}
/** Shown in groups of five so it is easy to read aloud or retype; the agent accepts it without the space. */
export const displayCode=code=>`${code.slice(0,5)} ${code.slice(5)}`;

/** The command the owner runs on the device. The code is typed at the agent's prompt, never placed on a command line. */
export function pairingCommand(origin){
  if(typeof origin!=='string'||!/^https:\/\/[a-z0-9.-]+(?::\d{1,5})?$/.test(origin))return '';
  return `rdg-agent --pair --gateway ${origin}`;
}

/** Device label typed by the owner: trimmed, bounded, no control characters. Empty means invalid. */
export function cleanLabel(value){
  const text=String(value??'').replace(/[\u0000-\u001f\u007f]/g,'').trim();
  return text.length>0&&text.length<=MAX_LABEL?text:'';
}
