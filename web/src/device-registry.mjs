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
export const MAX_DEVICES=32,MAX_LABEL=60,POLL_MS=10000,PAIRING_POLL_MS=3000,METRICS_STALE_MS=30000,METRICS_HIGH=90;

const label=value=>typeof value==='string'&&value.trim().length>0&&value.length<=120;

const percent=value=>Number.isInteger(value)&&value>=0&&value<=100?value:null;
const size=value=>Number.isSafeInteger(value?.used)&&Number.isSafeInteger(value?.total)&&value.used>=0&&value.total>0&&value.used<=value.total?{used:value.used,total:value.total}:null;
/** Load numbers of an ONLINE device, or null. `at` is the arrival time on this browser's clock, worked out from the gateway's age. */
export function deviceMetrics(value,status,now=Date.now()){
  const age=value?.ageSeconds;
  if(status!=='ONLINE'||!Number.isInteger(age)||age<0||age*1000>METRICS_STALE_MS)return null;
  return {at:now-age*1000,cpu:percent(value.cpu),gpu:percent(value.gpu),memory:size(value.memory),disk:size(value.disk)};
}
/** The local device has a load panel only when the gateway reports its host; a gateway that answered is the device's own proof of life. */
export const reportsLoad=item=>item?.kind==='local'&&'metrics' in item;
export const localLoad=(devices,now=Date.now())=>devices.map(item=>reportsLoad(item)?{...item,metrics:deviceMetrics(item.metrics,'ONLINE',now)}:item);
/** Takes only the load from a newer listing (null when it could not be read); every other fact stays as last shown. */
export const withNewLoad=(devices,next)=>devices.map(item=>reportsLoad(item)?{...item,metrics:next?.find(other=>other.id===item.id)?.metrics??null}:item);
/** Numbers are shown for a bounded time only, also when polling was paused by a session or a hidden page. */
export const freshMetrics=(metrics,now=Date.now())=>metrics&&now-metrics.at<=METRICS_STALE_MS&&now>=metrics.at-1000?metrics:null;
/** The registry could not be read: nothing earlier is kept as if it were current, and nothing is claimed about the agents. */
export const unknownDevices=devices=>devices.map(device=>({...device,status:'UNKNOWN',metrics:null,unchecked:true}));
const GB=1e9,GIB=2**30;
const amount=(value,unit)=>{const number=value/unit;return number>=100?String(Math.round(number)):String(Math.round(number*10)/10);};
/** Four rows in a fixed order. `percent` null means unknown, never 0. Memory is counted in GiB and storage in GB, as macOS shows them. */
export function metricRows(metrics){
  const share=(value,unit)=>value?{percent:Math.round(value.used/value.total*100),detail:`${amount(value.used,unit)} / ${amount(value.total,unit)} GB`}:{percent:null,detail:''};
  return [{id:'cpu',percent:metrics?.cpu??null,detail:''},{id:'gpu',percent:metrics?.gpu??null,detail:''},{id:'memory',...share(metrics?.memory,GIB)},{id:'disk',...share(metrics?.disk,GB)}];
}

/** Keeps only well-formed entries; an unknown or missing status becomes UNKNOWN, never ONLINE. */
export function registeredDevices(list,now=Date.now()){
  if(!Array.isArray(list))return [];
  const seen=new Set(),devices=[];
  for(const entry of list.slice(0,MAX_DEVICES)){
    if(!entry||typeof entry.id!=='string'||!DEVICE_ID.test(entry.id)||seen.has(entry.id)||!label(entry.label))continue;
    seen.add(entry.id);const status=STATUSES.includes(entry.status)?entry.status:'UNKNOWN';
    devices.push({id:entry.id,label:entry.label,kind:'registered',targetOs:TARGETS.includes(entry.targetOs)?entry.targetOs:'unknown',
      status,metrics:deviceMetrics(entry.metrics,status,now)});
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

/** Order-independent change check so an unchanged poll does not rebuild the cards (and close an open menu). Load numbers are left out on purpose: they are updated in place. */
export function sameDevices(a,b){
  if(a.length!==b.length)return false;
  return a.every((device,index)=>{const other=b[index];return device.id===other.id&&device.label===other.label&&device.status===other.status&&device.unchecked===other.unchecked&&device.targetOs===other.targetOs;});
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
