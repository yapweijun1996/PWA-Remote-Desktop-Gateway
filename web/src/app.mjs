import {GatewayAPI,accessProblem} from './api.mjs';
import {DesktopAdapter} from './adapter.mjs';
import {AgentAdapter} from './agent-adapter.mjs';
import {setupUpdates} from './pwa.mjs';
import {release} from './release.mjs';
import {t,applyTranslations,onLocaleChange,getLocale,formatDate,TRANSLATIONS} from './i18n.mjs';
import {setupPreferences,loadTouchMode,saveTouchMode} from './preferences.mjs';
import {NetworkHealth,connectionAssessment} from './connection-health.mjs';
import {setupSoftKeyboard} from './soft-keyboard.mjs';
import {setupMobileControls} from './mobile-controls.mjs';
import {keepPageScale} from './page-scale.mjs';
import {ClipboardMirror} from './clipboard-mirror.mjs';
import {LocalClipboardSync} from './clipboard-sync.mjs';
import {registeredDevices,reportsLoad,localLoad,withNewLoad,unknownDevices,freshMetrics,metricRows,METRICS_HIGH,connectable,statusTone,offeredDevice,sameDevices,pairingOffer,secondsLeft,countdown,displayCode,pairingCommand,cleanLabel,PAIRABLE_TARGETS,POLL_MS,PAIRING_POLL_MS} from './device-registry.mjs';

const $=id=>document.getElementById(id),api=new GatewayAPI();
let adapter=null,desktopIntentId=null,recoveryIntentId=null,device=null,diag=null,nodeId='',epoch=0,busy=false,update=null,updateSetup=false;
// Registered devices (docs/20): what the gateway listed last, the local cards they are drawn next to, and the open pairing offer.
let registered=[],localDevices=[],pairing=null,pairingTimer=null,revokeTarget=null,registryPolling=false;
let deviceChosen=false;   // the owner picked the device; until then the launcher may still offer a better one
let gatewaySilent=false,signInExpired=false;   // the latest check got no answer; the sign-in in front of the gateway is over
let credentialSaving=false,trustedDevicesEnabled=false,trustedLoading=false,enrollmentRequired=false;
const desktopBlockedMessage='notice.desktopBlocked';
const platform=/Mac/.test(navigator.platform)?'mac':'windows';
const messages=new Map();
let diagnosticsRequest=0,clipboardActivity=0;
// Text copied on the Mac is mirrored to this computer's clipboard; a refused write is retried on the next key press, click or focus.
const clipboardMirror=new ClipboardMirror({write:text=>navigator.clipboard.writeText(text),gestureTarget:document,focusTarget:window,onStatus:(status,reason)=>{
  const key={copied:'clipboard.autoCopied',pending:'clipboard.autoCopyPending',refused:'clipboard.autoCopyRefused'}[status];
  setMessage('clipboardStatus',key,{reason:reason??''});if(status!=='copied'){$('inputStatus').textContent=t(key,{reason:reason??''});$('inputStatus').title=$('inputStatus').textContent;}
}});
let activeDisplayQuality=null,metricsTimer=null,latencyRequest=0;
const networkHealth=new NetworkHealth();let nextNetworkProbe=0;
const displayQualities=['low','balanced','clear'];
const backendNames=['agent','vnc'];
let touchMode=loadTouchMode();
const softKeyboard=setupSoftKeyboard({textarea:$('softKeyboard'),row:$('softKeys'),getInput:()=>adapter?.input,
  getProfile:()=>$('profile').value,onNotice:message=>{$('inputStatus').textContent=message;$('keyboardNotice').textContent=message;$('keyboardNotice').hidden=false;},
  onResize:()=>adapter?.resize?.()});
// The input layer refused over-long text: repeat its status line in the notice that stays visible above the soft keyboard.
$('softKeyboard').addEventListener('rdg-text-rejected',()=>{$('keyboardNotice').textContent=$('inputStatus').textContent;$('keyboardNotice').hidden=false;});
function renderTouchMode(){
  const button=$('touchModeBtn'),label=button.querySelector('.action-label');
  label.dataset.i18n=touchMode==='touch'?'mobile.touch':'mobile.trackpad';
  label.textContent=t(label.dataset.i18n);
  for(const icon of button.querySelectorAll('[data-touch-mode-icon]'))icon.toggleAttribute('hidden',icon.dataset.touchModeIcon!==touchMode);
  const description=t('mobile.mode',{mode:label.textContent});
  button.setAttribute('aria-label',description);button.title=description;
}
/** The host agent needs a server opt-in (diagnostics list it) and a browser that can decode H.264 with WebCodecs. */
function agentAvailable(){return Array.isArray(diag?.backends)&&diag.backends.includes('agent')&&typeof VideoDecoder==='function'&&typeof EncodedVideoChunk==='function';}
/** A registered device is reached through its own agent only; the engine choice applies to the local device. */
function registryEnabled(){return diag?.deviceRegistryEnabled===true;}
function codecAvailable(){return typeof VideoDecoder==='function'&&typeof EncodedVideoChunk==='function';}
function selectedBackend(){if(device?.kind==='registered')return 'agent';return agentAvailable()&&$('backend').value==='agent'?'agent':'vnc';}
function loadBackend(){
  let value='agent';try{const stored=localStorage.getItem(`rdg:backend:${nodeId}`);if(backendNames.includes(stored))value=stored;}catch{}
  $('backend').value=value;
}
function rememberBackend(){try{localStorage.setItem(`rdg:backend:${nodeId}`,$('backend').value);}catch{}}
/** Picture mode, help and key-trial texts describe the engine in use; the choice shown before connecting, the live one while connected. */
function renderBackend(){
  const available=agentAvailable(),agent=(adapter?.backend??selectedBackend())==='agent';
  $('backendField').hidden=!available||device?.kind==='registered';$('backendHelp').hidden=!available||selectedBackend()!=='agent';
  for(const id of ['displayQuality','liveDisplayQuality'])for(const option of $(id).options)option.setAttribute('data-i18n','network.'+option.value+(agent?'Agent':''));
  $('launchHelp').setAttribute('data-i18n',agent?'network.launchHelpAgent':'network.launchHelp');
  $('reconnectHelp').setAttribute('data-i18n',agent?'network.reconnectHelpAgent':'network.reconnectHelp');
  $('measureHelp').setAttribute('data-i18n',agent?'network.measureHelpAgent':'network.measureHelp');
  $('clipboardHelp').setAttribute('data-i18n',agent?'clipboard.helpAgent':'clipboard.help');
  // The Command key code trial is a VNC experiment; the agent takes explicit modifier flags.
  $('commandKeyField').hidden=agent;$('commandKeyHelp').hidden=agent;
  applyTranslations();renderAdvancedSummary();renderConnection();
}
function applyCapabilities({control,clipboard}){
  $('keyboardBtn').disabled=!control;$('touchModeBtn').disabled=!control;
  $('clipboardBtn').disabled=!clipboard;$('clipboardBtn').dataset.i18nTitle=clipboard?'clipboard.transferTitle':'clipboard.enableTitle';$('clipboardBtn').title=t($('clipboardBtn').dataset.i18nTitle);
  $('keysBtn').disabled=!control;$('keysBtn').dataset.i18nTitle=control?'workspace.remoteKeys':'workspace.viewInputUnavailable';$('keysBtn').title=t($('keysBtn').dataset.i18nTitle);
  setMessage('clipboardStatus',clipboard?'clipboard.enabled':'clipboard.disabled');
}
function cancelNetworkProbe(){
  ++latencyRequest;if($('measureNetwork').disabled)setMessage('networkLatency','network.unavailable');$('measureNetwork').disabled=false;
}
function clearNetworkMeasurements(){
  clearInterval(metricsTimer);metricsTimer=null;++latencyRequest;activeDisplayQuality=null;
  networkHealth.clear();$('liveNetwork').checked=false;
  for(const id of ['transportMetrics','networkLatency','activeDisplayQuality','frameMetrics','connectionHealth','networkSummary','connectionAdvice']){messages.delete($(id));$(id).textContent='';}
  $('measureNetwork').disabled=false;$('applyDisplayQuality').disabled=true;
}
function renderNetworkMeasurements(){
  if(!adapter||!$('workspaceMenu').open)return;
  const stats=adapter.stats?.();
  setMessage('activeDisplayQuality','network.active',()=>({mode:t(activeDisplayQuality?'network.'+activeDisplayQuality:'network.unavailable')}));
  if(!stats){setMessage('transportMetrics','network.unavailable');return;}
  const number=(value,divisor=1)=>Number.isFinite(value)?(value/divisor).toFixed(1):t('network.unavailable');
  setMessage('transportMetrics','network.transfer',{down:number(stats.inboundBytesPerSecond,1024),up:number(stats.outboundBytesPerSecond,1024),window:number(stats.rateWindowMs,1000),elapsed:number(stats.elapsedMs,1000),received:number(stats.inboundBytes,1048576),sent:number(stats.outboundBytes,1024),peak:number(stats.peakInboundBytesPerSecond,1024),first:number(stats.firstDisplayMs),lag:number(stats.processingLagMs)});
  const fps=value=>Number.isFinite(value)?value.toFixed(1):'—',network=networkHealth.snapshot();
  // Expired samples must not leave an old RTT labeled as the latest measurement.
  if(network.state==='unknown'&&!$('measureNetwork').disabled)setMessage('networkLatency','network.unavailable');
  setMessage('frameMetrics','network.fps',{client:fps(stats.display?.clientFps),server:fps(stats.display?.serverFps),desktop:fps(stats.display?.desktopFps)});
  setMessage('connectionHealth','network.health',()=>({state:t('network.state.'+(!navigator.onLine?'offline':network.state)),transport:t('network.transport.'+(stats.tunnelState??'unknown'))}));
  setMessage('networkSummary','network.samples',{count:network.count,average:fps(network.averageMs),jitter:fps(network.jitterMs)});
  setMessage('connectionAdvice','network.advice.'+connectionAssessment({online:navigator.onLine,hidden:document.hidden,tunnelState:stats.tunnelState,network,stats}));
  if($('liveNetwork').checked&&!document.hidden&&!$('measureNetwork').disabled&&performance.now()>=nextNetworkProbe){nextNetworkProbe=performance.now()+5000;void measureNetwork();}
}
function loadDisplayQuality(){
  let value='balanced';try{const stored=localStorage.getItem(`rdg:quality:${nodeId}`);if(displayQualities.includes(stored))value=stored;}catch{}
  $('displayQuality').value=value;$('liveDisplayQuality').value=value;
}
function rememberDisplayQuality(){try{localStorage.setItem(`rdg:quality:${nodeId}`,$('displayQuality').value);}catch{}}
function pruneMessages(){for(const node of messages.keys())if(!node.isConnected)messages.delete(node);}
function setMessage(id,key,params={}){const node=typeof id==='string'?$(id):id;if(!node)return;messages.set(node,{key,params});node.textContent=t(key,typeof params==='function'?params():params);}
function state(value,message,params={}){const known=Object.hasOwn(TRANSLATIONS.en,'status.'+value)?value:'ERROR';$('status').dataset.state=known;setMessage('status','status.'+known);
  // The top bar already shows the state word; the notice explains what to do next instead of repeating it.
  setNotice(message??(known==='READY'?(ownerSetup()?'notice.ownerReady':'notice.ready'):'status.'+known),params);}
const QUIET_NOTICES=new Set(['notice.ownerReady','notice.ready','notice.gatewayChecking','notice.verifying','notice.passwordRequired','status.STARTING','status.AUTH_CHECK','status.CONNECTING','status.CONNECTED']);
const INFO_NOTICES=new Set(['notice.signIn','notice.accessEnded','notice.signInExpired','app.notice.sign_in_to_trust_this_browser','app.notice.node_signed_out_access_sign_out','registry.revoked']);
/** Routine guidance is a quiet line under the title, an expected next step an information card, everything else an alert card. */
function setNotice(key,params={}){$('notice').dataset.tone=QUIET_NOTICES.has(key)?'quiet':INFO_NOTICES.has(key)?'info':'alert';setMessage('notice',key,params);}
/** Why a device cannot be opened now, as a wording key; null when it can. The gateway decides again on every request. */
function deviceBlocker(item){
  if(item.kind==='registered'){
    if(diag?.desktopPolicy==='BLOCKED')return 'registry.blocked';
    if(!codecAvailable())return 'registry.noCodec';
    return connectable(item)?null:item.status==='OFFLINE'?'registry.offlineReason':item.unchecked?'registry.uncheckedReason':'registry.unknownReason';
  }
  if(item.kind!=='local')return 'device.unknown';
  if(diag?.desktopEnabled===false||item.desktopEnabled===false||item.status==='BLOCKED')return credentialMissing()?'device.blockedPassword':'device.blockedReason';
  return null;
}
/** Open desktop is available for a usable device and a ticked agreement; the line beside it names what is missing. */
function syncConnectButton(){
  const blocker=device?deviceBlocker(device):null,consented=$('consent').checked,hint=blocker??(consented?null:'launch.connectHint');
  $('connect').disabled=busy||!device||hint!==null;if(!busy)delete $('connect').dataset.busy;
  $('connectHint').dataset.reason=blocker?'device':'consent';
  if(hint)setMessage('connectHint',hint);else{messages.delete($('connectHint'));$('connectHint').textContent='';}
}

let versionMetadata={current:release,target:null};
function renderVersion(metadata){
  versionMetadata=metadata;
  setMessage('preferencesVersion','version.full',()=>({version:metadata.current.version,build:metadata.current.build.slice(0,7)}));
  setMessage('updateVersion',metadata.target?'version.transition':'version.current',()=>({version:metadata.current.version,target:metadata.target?.version??'',build:metadata.target?.build.slice(0,7)??''}));
  setMessage('update',metadata.target?'update.buttonVersion':'update.button',()=>({version:metadata.target?.version??''}));
  syncVersionButton();
}
/**
 * Top-bar version button: shows the running version, turns into "Update to vX" when a waiting worker exists, and reports
 * check / deferred / failed results briefly before returning to its base text. The update itself still waits for idle sessions.
 */
const VERSION_FLASH={UP_TO_DATE:['update.shortUpToDate','update.upToDate','ok'],UPDATE_DEFERRED:['update.shortDeferred','update.deferred','warn'],UPDATE_FAILED:['update.shortFailed','update.failed','warn'],UPDATE_UNAVAILABLE:['update.shortUnavailable','update.unavailable','warn']};
const VERSION_BUSY={CHECKING_UPDATE:['update.shortChecking','update.checking'],UPDATING:['update.shortUpdating','update.updating'],RELOADING:['update.reloading','update.reloading']};
let versionFlashTimer=0;
function syncVersionButton(value=null){
  const button=$('versionBtn');if(!button)return;
  const current=versionMetadata.current,target=versionMetadata.target;
  clearTimeout(versionFlashTimer);
  let state='idle',labelKey='version.short',titleKey='version.idleTitle',disabled=false;
  const params=()=>({version:current.version,build:current.build.slice(0,7),target:target?.version??''});
  if(target){state='available';labelKey='update.buttonVersion';titleKey='update.targetTitle';}
  if(VERSION_BUSY[value]){state='busy';[labelKey,titleKey]=VERSION_BUSY[value];disabled=true;}
  else if(VERSION_FLASH[value]){
    [labelKey,titleKey,state]=VERSION_FLASH[value];
    versionFlashTimer=setTimeout(()=>syncVersionButton(null),3500);
  }
  button.dataset.state=state;button.disabled=disabled;button.setAttribute('aria-busy',String(state==='busy'));
  setMessage('versionLabel',labelKey,()=>({...params(),version:labelKey==='update.buttonVersion'?(target?.version??''):current.version}));
  setMessage('versionBuild','version.build',params);$('versionBuild').hidden=state!=='idle';
  button.title=t(titleKey,params());
}
function updateState(value,quiet=false){
  $('updateBanner').dataset.state=value;
  const keys={CHECKING_UPDATE:'update.checking',UP_TO_DATE:'update.upToDate',UPDATE_AVAILABLE:'update.available',UPDATE_DEFERRED:'update.deferred',UPDATING:'update.updating',RELOADING:'update.reloading',UPDATE_FAILED:'update.failed',UPDATE_UNAVAILABLE:'update.unavailable'};
  setMessage('updateLabel',keys[value]??'update.failed');setMessage('updateCheckStatus',keys[value]??'update.failed');
  const working=['CHECKING_UPDATE','UPDATING','RELOADING'].includes(value);
  $('checkUpdates').disabled=working;$('update').disabled=working;
  $('loader').hidden=!['UPDATING','RELOADING'].includes(value);setMessage('loaderTitle',value==='RELOADING'?'update.reloading':'update.updating');
  syncVersionButton(quiet?null:value);   // a quiet state was not asked for: the top bar keeps showing the version
  if(value!=='UP_TO_DATE'&&!quiet)$('updateBanner').hidden=false;else if(!versionMetadata.target)$('updateBanner').hidden=true;
  if($('updateBanner').hidden){delete $('moreBtn').dataset.updateDescription;$('moreBtn').removeAttribute('aria-description');}
  else{$('moreBtn').dataset.updateDescription=keys[value]??'update.available';$('moreBtn').setAttribute('aria-description',t($('moreBtn').dataset.updateDescription));}
}

function closeWorkspaceMenu(restoreFocus=false){
  clearInterval(metricsTimer);metricsTimer=null;cancelNetworkProbe();
  controls.close({restoreFocus,resume:restoreFocus});
}
function workspaceLayout(viewing){
  closeWorkspaceMenu();document.body.classList.toggle('viewing',viewing);
  $(viewing?'workspaceAccount':'launcherAccount').append($('logout'));
  $(viewing?'workspaceStatus':'launcherStatus').append($('connectionSummary'));
  $(viewing?'workspacePreferences':'launcherPreferences').append($('preferencesBtn'));
  $(viewing?'workspaceUpdates':'launcherUpdates').append($('updateBanner'));
  $('workspace').hidden=!viewing;$('launcher').hidden=viewing;
}
function updateWorkspaceIdentity(){
  $('workspaceName').textContent=device?.label??t('workspace.desktop');$('workspaceName').title=device?.label??t('workspace.desktop');
  const profile=$('profile').selectedOptions[0].textContent;$('workspaceProfile').textContent=profile;$('workspaceProfile').title=profile;
}
function clearCredentialInput(){$('desktopPassword').value='';}
function clearPrivate(){
  clearNetworkMeasurements();
  softKeyboard.close();
  clearCredentialInput();registered=[];localDevices=[];deviceChosen=false;gatewaySilent=false;clearPairing();revokeTarget=null;$('addDevice').hidden=true;desktopIntentId=null;recoveryIntentId=null;$('recoverConnection').hidden=true;diag=null;$('credentialSetup').hidden=true;CHANGE_CREDENTIAL_BTN.hidden=true;
  messages.delete($('credentialStatus'));$('credentialStatus').textContent='';$('trustedDevicesBtn').hidden=true;$('workspaceTrustedDevices').hidden=true;$('trustedDevicesList').replaceChildren();messages.delete($('trustedDevicesStatus'));$('trustedDevicesStatus').textContent='';
  workspaceLayout(false);
  adapter?.disconnect();adapter=null;device=null;$('localText').value='';$('remoteText').value='';clearClipboardBridges();setMessage('clipboardStatus','app.clipboardStatus.clipboard_cleared');
  $('surface').replaceChildren();$('deviceList').replaceChildren();messages.delete($('diagnostics'));$('diagnostics').textContent='';$('history').replaceChildren();
  for(const id of ['connectDevice','connectDetail','connectStateText','connectChecked','credentialDevice']){messages.delete($(id));$(id).textContent='';}
  for(const d of document.querySelectorAll('dialog[open]'))d.close();
  $('workspace').hidden=true;$('launcher').hidden=false;$('prepare').hidden=true;pruneMessages();renderBackend();
}
function trustedLoginRequired(error){
  if(error?.message!=='TRUSTED_DEVICE_REQUIRED')return false;
  trustedDevicesEnabled=true;enrollmentRequired=true;++epoch;clearPrivate();busy=false;
  state('AUTH_REQUIRED','app.notice.sign_in_to_trust_this_browser');$('reauth').hidden=false;return true;
}
/**
 * The gateway or the sign-in in front of it turned this page away: the page stops, says which of the two it was and offers the
 * step that helps. The session is never renewed by itself; its one hour is a limit, not an idle time.
 */
function accessEnded(error){
  if(trustedLoginRequired(error))return true;
  const problem=accessProblem(error);if(problem!=='SESSION'&&problem!=='SIGN_IN')return false;
  signInExpired=problem==='SIGN_IN';
  if(signInExpired)void end('AUTH_REQUIRED','notice.signInExpired');else void end('REAUTH_REQUIRED','notice.accessEnded');
  clearPrivate();$('reauth').hidden=false;return true;
}
function rememberProfile(){try{localStorage.setItem(`rdg:profile:${nodeId}:${platform}`,$('profile').value);}catch{}}
function loadProfile(){let p=platform==='mac'?'mac-native':'windows-native';try{const stored=localStorage.getItem(`rdg:profile:${nodeId}:${platform}`);if(['mac-native','windows-native','windows-alt-command'].includes(stored))p=stored;}catch{}$('profile').value=p;$('liveProfile').value=p;updateProfileHelp();updateCtrlPasteWarning();loadDisplayQuality();}
function ownerSetup(){return diag?.desktopPolicy==='OWNER_SETUP';}
function credentialSetupAllowed(){return ownerSetup()&&diag?.credentialSetupEnabled===true;}
function credentialMissing(){return credentialSetupAllowed()&&diag.credentialConfigured!==true;}
/** Ctrl stays Control in the native Windows profile, so copy/paste shortcuts would silently do nothing on the Mac: say so while the clipboard is enabled. */
function updateCtrlPasteWarning(){renderAdvancedSummary();$('ctrlPasteWarning').hidden=!($('clipboardConsent').checked&&$('profile').value==='windows-native'&&$('mode').value==='control');}
/** One-line recap of the collapsed advanced settings, so the values that will be used stay visible. */
function renderAdvancedSummary(){
  const parts=[];if(!$('backendField').hidden&&$('backend').selectedOptions[0])parts.push($('backend').selectedOptions[0].textContent);
  if($('profile').selectedOptions[0])parts.push($('profile').selectedOptions[0].textContent);
  $('advancedSummary').textContent=parts.join(' · ');
}
function updateProfileHelp(){
  const semantics=t($('profile').value==='windows-alt-command'?'profile.altHelp':'profile.nativeHelp');
  $('profileHelp').textContent=(ownerSetup()?t('profile.standard'):'')+semantics;
}
/** Makes a device the target. The agreement belongs to one device, so it is asked again for another one. */
function prepareDevice(item){device=item;$('prepare').hidden=false;$('consent').checked=false;markSelected();renderBackend();}
/** The owner's own pick. While a connection is being opened the target stays what it was. */
function chooseDevice(item){
  if(!busy&&!adapter&&deviceBlocker(item)===null){deviceChosen=true;if(item.id!==device?.id)prepareDevice(item);}
  markSelected();
}
function markSelected(){
  for(const row of $('deviceList').querySelectorAll('.device')){
    const selected=device!==null&&row.dataset.deviceId===device.id,choice=row.querySelector('.device-choice');
    row.classList.toggle('selected',selected);if(choice)choice.checked=selected;
  }
}
/** Shows what is known about the chosen device: its reported state, and for the gateway's Mac that its desktop is untested. */
function renderConnection(){
  if(device){
    const {key,tone}=deviceState(device),local=device.kind==='local';
    $('connectDevice').textContent=device.label;setMessage('connectDetail','device.detail',deviceDetail(device,[selectedBackend()]));
    $('connectState').dataset.tone=tone;setMessage('connectStateText',key);
    $('connectFacts').hidden=!local||gatewaySilent||deviceBlocker(device)!==null;if(local)setMessage('connectChecked','device.checked',()=>({date:formatDate(device?.checkedAt)}));
  }
  syncConnectButton();
}
/** The state of an idle launcher follows the offered device: an agent needs no Screen Sharing password. */
function idleState(){
  if(gatewaySilent)return ['UNKNOWN',polled()?'notice.gatewayChecking':'notice.gatewaySilent'];
  if(device?.kind==='registered'||diag?.desktopEnabled!==false&&!credentialMissing())return ['READY'];
  return credentialMissing()?['CREDENTIAL_REQUIRED','notice.passwordRequired']:['BLOCKED',desktopBlockedMessage];
}
function syncIdleState(){
  const current=$('status').dataset.state,[value,message]=idleState();
  if(!busy&&!adapter&&value!==current&&['READY','CREDENTIAL_REQUIRED','BLOCKED','UNKNOWN'].includes(current))state(value,message);
}
/** The password form can always be reached from the menu of the gateway's Mac; its name says whether a password is stored. */
function renderCredentialSetup(){
  const allowed=credentialSetupAllowed(),configured=diag?.credentialConfigured===true;
  CHANGE_CREDENTIAL_BTN.hidden=!allowed;CHANGE_CREDENTIAL_BTN.dataset.i18n=configured?'actions.changeCredential':'credential.setupTitle';
  CHANGE_CREDENTIAL_BTN.textContent=t(CHANGE_CREDENTIAL_BTN.dataset.i18n);setMessage('credentialTitle',configured?'credential.changeTitle':'credential.setupTitle');
  // The password belongs to the gateway's own Mac, which need not be the chosen device: the form names it.
  $('credentialDevice').textContent=localDevices.find(item=>item.kind==='local')?.label??'';
  if(!allowed)$('credentialSetup').hidden=true;
  $('cancelCredential').hidden=!configured&&!device;$('saveCredential').disabled=credentialSaving;
}
function sendCredential(){
  // GatewayAPI serializes synchronously; discard the extra password reference immediately.
  const body={password:$('desktopPassword').value};clearCredentialInput();
  const pending=api.request('/api/desktop/credential',{method:'POST',body});body.password='';return pending;
}
async function saveCredential(event){
  event.preventDefault();if(credentialSaving||busy||adapter||!credentialSetupAllowed()){clearCredentialInput();return;}
  if(!$('desktopPassword').value||$('desktopPassword').value.length>128||/[\r\n]/.test($('desktopPassword').value)){
    clearCredentialInput();setMessage('credentialStatus','app.credentialStatus.enter_a_valid_screen_sharing_vnc');return;
  }
  const request=epoch;credentialSaving=true;busy=true;$('saveCredential').disabled=true;setMessage('credentialStatus','app.credentialStatus.saving_desktop_password');
  try{
    const result=await sendCredential();if(request!==epoch)return;
    if(result?.credentialConfigured!==true)throw new Error('CREDENTIAL_STORE_UNAVAILABLE');
    await initialize();
  }catch(error){
    if(request!==epoch||accessEnded(error))return;
    const keys={INVALID_CREDENTIAL:'credential.invalid',CONTROL_BUSY:'credential.busy',CREDENTIAL_STORE_UNAVAILABLE:'credential.storeUnavailable'};
    setMessage('credentialStatus',keys[error.message]??'credential.storeFailed');
  }finally{clearCredentialInput();credentialSaving=false;$('saveCredential').disabled=false;if(request===epoch)busy=false;}
}
function displayExpiry(value){return formatDate(value);}
async function loadTrustedDevices(){
  if(trustedLoading||diag?.trustedDevicesEnabled!==true)return;
  const request=epoch;trustedLoading=true;setMessage('trustedDevicesStatus','app.trustedDevicesStatus.loading_trusted_devices');
  try{
    const result=await api.request('/api/trusted-devices');if(request!==epoch||!$('trustedDevicesDialog').open)return;
    if(!Array.isArray(result?.devices)||result.devices.length>100||result.devices.some(entry=>!entry||typeof entry.id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(entry.id)||typeof entry.expiresAt!=='string'||typeof entry.current!=='boolean'))throw new Error('INVALID_DEVICES');
    $('trustedDevicesList').replaceChildren();pruneMessages();
    for(const entry of result.devices){
      const item=document.createElement('li'),id=document.createElement('strong'),expiry=document.createElement('p'),button=document.createElement('button');
      setMessage(id,'trusted.entry',()=>({id:entry.id,current:entry.current?t('trusted.current'):''}));setMessage(expiry,'trusted.expires',()=>({date:displayExpiry(entry.expiresAt)}));
      button.type='button';button.className='danger';setMessage(button,'trusted.revoke');button.dataset.trustedId=entry.id;button.setAttribute('aria-label',t('trusted.revokeLabel',{id:entry.id}));
      button.onclick=()=>revokeTrustedDevice(entry,button);item.append(id,expiry,button);$('trustedDevicesList').append(item);
    }
    setMessage('trustedDevicesStatus',result.devices.length?'trusted.hint':'trusted.empty');
  }catch(error){if(request===epoch&&!trustedLoginRequired(error))setMessage('trustedDevicesStatus','app.trustedDevicesStatus.trusted_devices_are_unavailable_verify_access');}
  finally{trustedLoading=false;}
}
async function revokeTrustedDevice(entry,button){
  if(button.disabled||diag?.trustedDevicesEnabled!==true)return;
  const request=epoch;button.disabled=true;setMessage('trustedDevicesStatus','app.trustedDevicesStatus.revoking_trusted_device');
  try{
    await api.request('/api/trusted-devices/'+encodeURIComponent(entry.id),{method:'DELETE'});if(request!==epoch)return;
    if(entry.current){++epoch;api.csrf=null;clearPrivate();location.assign('/login');return;}
    await loadTrustedDevices();
  }catch(error){if(request===epoch&&!trustedLoginRequired(error)){button.disabled=false;setMessage('trustedDevicesStatus','app.trustedDevicesStatus.the_trusted_device_could_not_be');}}
}
// Text copied on this computer is sent to the Mac when the user returns to this window, so a right-click Paste on the Mac finds it.
const clipboardSync=new LocalClipboardSync({read:()=>navigator.clipboard.readText(),focusTarget:window,visibilityTarget:document,visible:()=>document.visibilityState==='visible',
  send:async text=>{if(!adapter)throw new Error('CLIPBOARD_UNAVAILABLE');await adapter.sendClipboard(text);},
  onStatus:(status,reason)=>{
    if(status==='sent')setMessage('clipboardStatus','clipboard.autoSent');
    else if(status==='denied'){setMessage('clipboardStatus','clipboard.syncDenied');$('inputStatus').textContent=t('clipboard.syncDenied');$('inputStatus').title=$('inputStatus').textContent;}
    else setMessage('clipboardStatus','clipboard.unavailable',{reason});
  }});
function clearClipboardBridges(){clipboardMirror.clear();clipboardSync.stop();}
const CHANGE_CREDENTIAL_BTN=document.getElementById('changeCredential');   // one shared node that moves between the hidden holder and the device menu
const DEVICE_ICON='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8m-4-4v4"/></svg>';
const MENU_ICON='<svg viewBox="0 0 24 24" aria-hidden="true"><path stroke-width="3" d="M5 12h.01M12 12h.01M19 12h.01"/></svg>';
const PLATFORM_KEYS=Object.freeze({macos:'device.platform.macos',windows:'device.platform.windows',linux:'device.platform.linux',unknown:'device.platform.unknown'});
const STATUS_KEYS=Object.freeze({ONLINE:'device.state.online',OFFLINE:'device.state.offline',UNKNOWN:'device.state.unknown'});
/** What the gateway or the device's agent reported, never assumed: a reachable gateway says nothing about its desktop. */
function deviceState(item){
  if(item.kind==='registered')return {key:STATUS_KEYS[item.status],tone:statusTone(item.status)};
  if(item.kind!=='local')return {key:'device.state.unknown',tone:'unknown'};
  if(deviceBlocker(item)===null)return {key:'device.state.notTested',tone:'unknown'};
  return {key:credentialMissing()?'device.state.passwordNeeded':'device.state.blocked',tone:'warn'};
}
const PLACE_KEYS=Object.freeze({macos:'device.place.macos',linux:'device.place.linux'});   // the gateway's own computer
/** Wording parameters that tell devices apart: which computer it is and how its desktop is reached. A name never breaks across lines. */
function deviceDetail(item,engines){
  const name=key=>t(key).replaceAll(' ','\u00a0');
  return ()=>({place:name(item.kind==='registered'?PLATFORM_KEYS[item.targetOs]??PLATFORM_KEYS.unknown:PLACE_KEYS[item.targetOs]??'device.place'),engine:engines.map(engine=>name('device.engine.'+engine)).join(' · ')});
}
function element(tag,className,...children){const node=document.createElement(tag);if(className)node.className=className;node.append(...children);return node;}
function deviceMenu(name,...actions){
  const summary=element('summary');summary.innerHTML=MENU_ICON;   // constant SVG, no data
  summary.dataset.i18nLabel=summary.dataset.i18nTitle='device.settings';summary.title=t('device.settings');summary.setAttribute('aria-label',summary.title);summary.setAttribute('aria-describedby',name.id);
  return element('details','device-menu',summary,element('div','device-menu-panel',...actions));
}
/** Closes the menu an action belongs to and leaves the focus on the menu's button. */
function closeDeviceMenu(action){const menu=action.closest('.device-menu');if(menu){menu.open=false;menu.querySelector('summary').focus();}}
/** One row per device: name, reported state and, when it cannot be opened, the reason. A radio covers the row; menu and link stay above it. */
function deviceRow(item,index){
  const row=element('article',item.kind==='registered'?'device registered':'device');row.dataset.deviceId=item.id;
  const icon=element('span','device-icon');icon.innerHTML=DEVICE_ICON;   // constant SVG, no data
  const name=element('h3');name.id='deviceName'+index;name.textContent=item.label;   // owner-typed text, never markup
  const {key,tone}=deviceState(item),word=element('strong'),status=element('span','status',element('span','status-dot'),word);status.dataset.tone=tone;setMessage(word,key);
  const facts=element('p','device-status',status);facts.id='deviceStatus'+index;
  const copy=element('div','device-copy',name,facts);row.append(icon,copy);
  if(item.kind!=='registered'&&item.kind!=='local'){
    const link=element('a');link.href=item.launchUrl;link.rel='noreferrer';setMessage(link,'actions.openNode');copy.append(link);return row;
  }
  const engines=item.kind==='registered'?['agent']:(diag?.backends??['vnc']).filter(engine=>backendNames.includes(engine));
  const detail=element('span','device-detail');setMessage(detail,'device.detail',deviceDetail(item,engines));facts.append(detail);
  const blocker=deviceBlocker(item),choice=element('input','device-choice');choice.type='radio';choice.name='device';choice.disabled=blocker!==null;
  choice.setAttribute('aria-labelledby',name.id);choice.setAttribute('aria-describedby',facts.id+(blocker?' deviceReason'+index:''));
  if(blocker){const reason=element('p','device-reason');reason.id='deviceReason'+index;setMessage(reason,blocker);copy.append(reason);}
  choice.onclick=choice.onchange=()=>chooseDevice(item);row.prepend(choice);
  if(item.kind==='registered'){
    const revoke=element('button','subtle danger');revoke.type='button';setMessage(revoke,'registry.revoke');
    revoke.onclick=()=>{closeDeviceMenu(revoke);askRevoke(item);};row.append(deviceMenu(name,revoke));
  }else if(credentialSetupAllowed())row.append(deviceMenu(name,CHANGE_CREDENTIAL_BTN));
  if(connectable(item)||reportsLoad(item))row.append(metricsPanel(item));   // a device that is not Online already says why
  return row;
}
/** Devices with a known state come first, the gateway's own Mac after them, links to other gateways last. */
function renderDevices(devices){
  localDevices=devices;const list=$('deviceList'),active=document.activeElement;
  const rowOf=id=>[...list.children].find(row=>row.dataset.deviceId===id)??null;
  // A status change rebuilds the rows: an open menu and the keyboard focus stay where they were.
  const openMenu=list.querySelector('.device-menu[open]')?.closest('.device').dataset.deviceId,focused=list.contains(active)?active.closest('.device')?.dataset.deviceId:undefined;
  const focusedControl=active?.matches('.device-choice')?'.device-choice':'.device-menu > summary';
  $('deviceMenuHolder').append(CHANGE_CREDENTIAL_BTN);$('addDevice').hidden=!registryEnabled();
  const shown=[...registered,...devices.filter(item=>item.kind==='local'),...devices.filter(item=>item.kind!=='local')];
  list.replaceChildren(...shown.map(deviceRow));pruneMessages();
  const menu=openMenu&&rowOf(openMenu)?.querySelector('.device-menu');if(menu)menu.open=true;
  if(focused)rowOf(focused)?.querySelector(focusedControl)?.focus();
  const offered=offeredDevice(shown,{current:device,manual:deviceChosen,consented:$('consent').checked,usable:item=>deviceBlocker(item)===null});
  if(!offered){device=null;deviceChosen=false;$('prepare').hidden=true;syncConnectButton();}
  else if(offered.id!==device?.id){deviceChosen=false;prepareDevice(offered);}
  else{device=offered;markSelected();renderBackend();}
  renderCredentialSetup();syncIdleState();
}
const METRIC_KEYS=Object.freeze({cpu:'metrics.cpu',gpu:'metrics.gpu',memory:'metrics.memory',disk:'metrics.disk'});
/** Load of one device. The nodes are built once per row and then updated in place, so a poll never closes a menu or moves focus. */
function metricsPanel(item){
  const panel=document.createElement('div');panel.className='device-metrics';const list=document.createElement('dl');
  for(const {id} of metricRows(null)){
    const row=document.createElement('div');row.dataset.metric=id;
    const name=document.createElement('dt');setMessage(name,METRIC_KEYS[id]);
    const value=document.createElement('dd'),number=document.createElement('strong'),detail=document.createElement('small');value.append(number,detail);
    const bar=document.createElement('span');bar.className='metric-bar';bar.setAttribute('aria-hidden','true');bar.append(document.createElement('span'));
    row.append(name,value,bar);list.append(row);
  }
  const time=document.createElement('p');time.className='metrics-time';panel.append(list,time);updateMetrics(panel,item);return panel;
}
function updateMetrics(panel,item){
  const metrics=freshMetrics(item.metrics);panel.querySelector('dl').hidden=!metrics;   // without numbers one line says so
  for(const {id,percent,detail} of metricRows(metrics)){
    const row=panel.querySelector(`[data-metric="${id}"]`),number=row.querySelector('strong');
    row.dataset.level=percent===null?'unknown':percent>=METRICS_HIGH?'high':'normal';
    if(percent===null)setMessage(number,'metrics.unavailable');else{messages.delete(number);number.textContent=percent+'%';}
    row.querySelector('small').textContent=detail;row.querySelector('.metric-bar > span').style.width=(percent??0)+'%';
  }
  const time=panel.querySelector('.metrics-time');
  if(metrics)setMessage(time,'metrics.updated',()=>({time:new Intl.DateTimeFormat(getLocale(),{timeStyle:'medium'}).format(metrics.at)}));else setMessage(time,'metrics.none');
}
function updateAllMetrics(){for(const item of [...localDevices.filter(reportsLoad),...registered]){const panel=$('deviceList').querySelector(`[data-device-id="${item.id}"] .device-metrics`);if(panel)updateMetrics(panel,item);}}
async function fetchLocal(){return localLoad(await api.request('/api/devices'));}
async function fetchRegistered(){return registryEnabled()?registeredDevices(await api.request('/api/registry/devices')):[];}
/** The launcher asks again by itself when there is something to follow: registered devices or the load of the gateway's own computer. */
function polled(){return registryEnabled()||localDevices.some(reportsLoad);}
/** Status and load follow the gateway while the launcher is visible and idle. A failed check shows UNKNOWN, never a stale ONLINE. */
async function pollDevices(){
  updateAllMetrics();   // first, and even when no poll follows: numbers that became too old are taken off the page
  if(!polled()||busy||adapter||!api.csrf||document.hidden||registryPolling||$('revokeDeviceDialog').open)return;
  const request=epoch,listed=registryEnabled(),load=localDevices.some(reportsLoad);registryPolling=true;let next,local;
  try{[next,local]=await Promise.allSettled([fetchRegistered(),load?fetchLocal():null]);}finally{registryPolling=false;}
  if(request!==epoch||[next,local].some(result=>result.status==='rejected'&&accessEnded(result.reason)))return;
  if(busy||adapter)return;
  if(load)localDevices=withNewLoad(localDevices,local.value);
  // One answer to what was asked is enough to know that the gateway is there.
  showChecked(next.value??unknownDevices(registered),[listed&&next,load&&local].filter(Boolean).every(result=>accessProblem(result.reason)==='SILENT'));
}
/** Draws the outcome of a check. While the gateway is silent its own state is unknown too, until a later check succeeds. */
function showChecked(next,silent=false){
  const same=silent===gatewaySilent&&sameDevices(registered,next);gatewaySilent=silent;registered=next;
  if(same){updateAllMetrics();syncIdleState();}else renderDevices(localDevices);
}
function clearPairing(){
  clearInterval(pairingTimer);pairingTimer=null;pairing=null;
  $('pairingCode').textContent='';$('pairingCommand').textContent='';messages.delete($('pairingExpiry'));$('pairingExpiry').textContent='';
  $('pairingPanel').hidden=true;$('addDeviceForm').hidden=false;$('createPairing').disabled=false;
}
function openAddDevice(){
  if(!registryEnabled()||adapter||busy)return;
  clearPairing();$('newDeviceLabel').value='';messages.delete($('addDeviceStatus'));$('addDeviceStatus').textContent='';dialog('addDeviceDialog');
}
async function createPairing(event){
  event.preventDefault();if(pairing||!registryEnabled())return;
  const label=cleanLabel($('newDeviceLabel').value),targetOs=$('newDeviceTarget').value;
  if(!label||!PAIRABLE_TARGETS.includes(targetOs)){setMessage('addDeviceStatus','registry.labelInvalid');return;}
  const request=epoch,known=new Set(registered.map(item=>item.id));$('createPairing').disabled=true;
  try{
    const offer=pairingOffer(await api.request('/api/registry/pairing-codes',{method:'POST',body:{label,targetOs}}));
    if(request!==epoch||!$('addDeviceDialog').open)return;if(!offer)throw new Error('INVALID_PAIRING');
    pairing={...offer,known,label,ticks:0};$('addDeviceForm').hidden=true;$('pairingPanel').hidden=false;
    $('pairingCode').textContent=displayCode(offer.code);$('pairingCommand').textContent=pairingCommand(location.origin);
    setMessage('addDeviceStatus','registry.waiting');tickPairing();pairingTimer=setInterval(tickPairing,1000);
  }catch(error){
    if(request!==epoch||accessEnded(error))return;$('createPairing').disabled=false;
    setMessage('addDeviceStatus',{PAIRING_LIMIT:'registry.codeLimit',DEVICE_LIMIT:'registry.deviceLimit'}[error.message]??'registry.createFailed');
  }
}
/** Once a second: the countdown, and every few seconds a look for the newly paired device. The code is dropped when it expires. */
function tickPairing(){
  const offer=pairing;if(!offer)return;
  const seconds=secondsLeft(offer.expiresAt);
  if(seconds===0){clearPairing();setMessage('addDeviceStatus','registry.expired');return;}
  setMessage('pairingExpiry','registry.expiresIn',{time:countdown(seconds)});
  if(++offer.ticks%Math.round(PAIRING_POLL_MS/1000)!==0)return;
  const request=epoch;
  fetchRegistered().then(next=>{
    if(request!==epoch||pairing!==offer)return;
    const added=next.find(item=>!offer.known.has(item.id));if(!added)return;
    registered=next;renderDevices(localDevices);clearPairing();$('addDeviceForm').hidden=true;setMessage('addDeviceStatus','registry.paired',{label:added.label});
  }).catch(()=>{});
}
function askRevoke(item){
  if(adapter||busy)return;
  revokeTarget=item;setMessage('revokeDeviceText','registry.revokeText',{label:item.label});messages.delete($('revokeDeviceStatus'));$('revokeDeviceStatus').textContent='';
  $('confirmRevokeDevice').disabled=false;dialog('revokeDeviceDialog');
}
async function revokeDevice(){
  const item=revokeTarget;if(!item||adapter||!$('revokeDeviceDialog').open)return;
  const request=epoch;$('confirmRevokeDevice').disabled=true;
  try{
    await api.request('/api/registry/devices/'+item.id,{method:'DELETE'});if(request!==epoch)return;
    registered=registered.filter(entry=>entry.id!==item.id);revokeTarget=null;renderDevices(localDevices);$('revokeDeviceDialog').close();setNotice('registry.revoked',{label:item.label});
  }catch(error){if(request!==epoch||accessEnded(error))return;$('confirmRevokeDevice').disabled=false;setMessage('revokeDeviceStatus','registry.revokeFailed');}
}
async function refreshStatus(){
  if(busy||adapter||!api.csrf)return;
  const request=epoch,button=$('refreshDevices');button.disabled=true;button.dataset.busy='true';
  try{
    const [devices,diagnostics]=await Promise.all([fetchLocal(),api.request('/api/diagnostics')]);
    if(request!==epoch)return;diag=diagnostics;
    // The registry is listed separately; when it cannot be read its devices show UNKNOWN instead of a stale state.
    try{registered=await fetchRegistered();}catch(error){if(request!==epoch||accessEnded(error))return;registered=unknownDevices(registered);}
    if(request!==epoch)return;gatewaySilent=false;renderDevices(devices);
    if(messages.get($('notice'))?.key==='notice.refreshFailed')state(...idleState());
  }catch(error){if(request===epoch&&!accessEnded(error)){showChecked(unknownDevices(registered),accessProblem(error)==='SILENT');setNotice('notice.refreshFailed');}}
  finally{button.disabled=false;delete button.dataset.busy;}
}
async function initialize(){
  const request=++epoch;busy=true;signInExpired=false;clearPrivate();state(navigator.onLine?'AUTH_CHECK':'OFFLINE');$('reauth').hidden=true;
  try {
    const session=await api.bootstrap();if(request!==epoch)return;nodeId=session.nodeId;
    const [devices,diagnostics]=await Promise.all([fetchLocal(),api.request('/api/diagnostics')]);
    if(request!==epoch)return;diag=diagnostics;trustedDevicesEnabled=diag.trustedDevicesEnabled===true;loadProfile();loadBackend();renderBackend();$('trustedDevicesBtn').hidden=!trustedDevicesEnabled;$('workspaceTrustedDevices').hidden=!trustedDevicesEnabled;
    try{registered=await fetchRegistered();}catch{registered=[];}
    if(request!==epoch)return;
    renderDevices(devices);
    // The password form opens by itself only when nothing can be opened without it.
    enrollmentRequired=false;$('logout').hidden=false;$('credentialSetup').hidden=!credentialMissing()||device!==null;
    state(...idleState());
    if(!updateSetup){updateSetup=true;try{update=await setupUpdates({api,onVersion:renderVersion,onAvailable:metadata=>{renderVersion(metadata);$('updateBanner').hidden=false;updateState('UPDATE_AVAILABLE');},onState:updateState,beforeUpdate:async()=>{if(!await end())throw new Error('UPDATE_FAILED');}});}catch{updateSetup=false;updateState('UPDATE_UNAVAILABLE',true);}}
  }catch(error){
    if(request!==epoch)return;if(error.message==='TRUSTED_DEVICE_REQUIRED'){trustedDevicesEnabled=true;enrollmentRequired=true;}
    const problem=accessProblem(error);signInExpired=problem==='SIGN_IN';
    if(!navigator.onLine)state('OFFLINE','notice.offline');
    else if(problem==='SILENT')state('UNKNOWN','notice.gatewaySilent');
    else state('AUTH_REQUIRED',signInExpired?'notice.signInExpired':error.message==='RATE_LIMITED'?'notice.tooManyAttempts':trustedDevicesEnabled?'notice.signIn':'notice.accessFailed');
    $('reauth').hidden=false;
  }
  finally{if(request===epoch){busy=false;syncConnectButton();}}
}
async function cancelIntent(intentId){
  await api.request('/api/desktop-session',{method:'DELETE',body:{intentId}});
}
async function end(reason='READY',message){
  clearNetworkMeasurements();
  softKeyboard.close();
  const intentId=desktopIntentId;desktopIntentId=null;const request=++epoch;busy=true;
  clearCredentialInput();adapter?.disconnect();adapter=null;$('surface').replaceChildren();$('localText').value='';$('remoteText').value='';clearClipboardBridges();
  for(const d of document.querySelectorAll('dialog[open]'))d.close();
  setMessage('clipboardStatus','clipboard.cleared');
  messages.delete($('diagnostics'));$('diagnostics').textContent='';$('history').replaceChildren();pruneMessages();
  workspaceLayout(false);recoveryIntentId=null;$('recoverConnection').hidden=true;renderBackend();state(reason,message);
  try{if(intentId)await cancelIntent(intentId);}
  catch(error){if(request!==epoch)return false;if(trustedLoginRequired(error))return false;state(navigator.onLine?'REAUTH_REQUIRED':'OFFLINE','notice.cleanupFailed');$('reauth').hidden=false;return false;}
  finally{if(request===epoch){busy=false;syncConnectButton();}}
  if(request!==epoch)return false;
  if(['SESSION_EXPIRED','REAUTH_REQUIRED','AUTH_REQUIRED'].includes(reason))$('reauth').hidden=false;
  return true;
}
async function connectionFailure(error){
  const keys={CONTROL_BUSY:'connection.busy',UPDATE_IN_PROGRESS:'connection.updateInProgress',AGENT_DISABLED:'connection.AGENT_DISABLED'};
  if(!await end(error.message,keys[error.message]??(accessProblem(error)==='SILENT'?'notice.gatewaySilent':'error.unavailable')))return;
  const request=epoch;
  if(error.message==='CONTROL_BUSY'){
    try{const status=await api.request('/api/session');if(request===epoch&&status.activeDesktop===true&&/^[A-Za-z0-9_-]{43}$/.test(status.activeDesktopIntentId??'')){recoveryIntentId=status.activeDesktopIntentId;$('recoverConnection').hidden=false;setNotice('app.notice.this_browser_has_a_previous_connection');}}
    catch(failure){if(request===epoch)trustedLoginRequired(failure);}
  }
}
async function recoverConnection(){
  if(busy||adapter||!recoveryIntentId||$('recoverConnection').hidden)return;
  const request=epoch,intentId=recoveryIntentId;busy=true;$('recoverConnection').disabled=true;
  try{
    // Cancel the displayed snapshot, even if another tab replaces it while this request waits.
    await cancelIntent(intentId);if(request!==epoch)return;
    recoveryIntentId=null;$('recoverConnection').hidden=true;busy=false;await connect();
  }catch(error){if(request===epoch&&!trustedLoginRequired(error))state('ERROR','app.notice.the_previous_connection_could_not_be');}
  finally{if(request===epoch)busy=false;$('recoverConnection').disabled=false;}
}
async function connect(){
  if(busy||adapter||!device)return;
  const blocker=deviceBlocker(device);
  if(blocker&&device.kind==='local'){state('BLOCKED',desktopBlockedMessage);return;}
  if(blocker){setNotice(connectable(device)?blocker:'registry.notOnline');return;}
  if(!$('consent').checked){setNotice('app.notice.confirm_shared_desktop_consent_before_connecting');return;}
  clearCredentialInput();recoveryIntentId=null;$('recoverConnection').hidden=true;const request=++epoch;busy=true;$('connect').disabled=true;$('connect').dataset.busy='true';state('CONNECTING');
  try{
    const clipboard=$('clipboardConsent').checked&&$('mode').value==='control';
    await api.request('/api/clipboard-consent',{method:'POST',body:{enabled:clipboard}});if(request!==epoch)return;
    const quality=$('displayQuality').value;
    const engine=selectedBackend(),body={deviceId:device.id,mode:$('mode').value,keyboardProfile:$('profile').value,displayQuality:quality};
    // Only the agent names its backend, so every VNC request stays exactly as before.
    if(engine==='agent')body.backend='agent';
    const intent=await api.request('/api/connect-intents',{method:'POST',body});
    if(request!==epoch){await cancelIntent(intent.intentId);return;}
    desktopIntentId=intent.intentId;
    activeDisplayQuality=displayQualities.includes(intent.displayQuality)?intent.displayQuality:null;
    $('liveDisplayQuality').value=activeDisplayQuality??quality;$('applyDisplayQuality').disabled=true;rememberDisplayQuality();setMessage('networkLatency','network.unavailable');
    rememberProfile();updateWorkspaceIdentity();
    $('liveProfile').value=$('profile').value;workspaceLayout(true);
    const connectingAdapter=new (engine==='agent'?AgentAdapter:DesktopAdapter)({surface:$('surface'),profile:$('profile').value,keysyms:diag.keysyms,clipboard,scrollSpeed:$('scrollSpeed').value,
      onReady:capabilities=>{if(request!==epoch||adapter!==connectingAdapter)return;applyCapabilities(capabilities);if(capabilities.clipboard&&connectingAdapter.backend==='agent'&&navigator.clipboard?.readText)clipboardSync.start();adapter.input?.setTouchMode(touchMode);},
      onState:value=>{if(request!==epoch||adapter!==connectingAdapter)return;state(value);if(value==='CONNECTED'){adapter.input?.setTouchMode(touchMode);busy=false;syncConnectButton();}},onFailure:reason=>{if(request===epoch&&adapter===connectingAdapter)void end(reason,'connection.'+reason);},onInput:message=>{if(request!==epoch||adapter!==connectingAdapter)return;$('inputStatus').textContent=message;$('inputStatus').title=message;for(const b of document.querySelectorAll('[aria-pressed]'))b.setAttribute('aria-pressed','false');},
      onClipboard:text=>{if(request!==epoch||adapter!==connectingAdapter)return;clipboardSync.noteKnown(text);$('remoteText').value=text;setMessage('clipboardStatus','app.clipboardStatus.received_text_held_in_memory_copy');
        // Host agent: text copied on the Mac is also copied here. A browser refusal (no focus or gesture) is retried by ClipboardMirror; the Copy button remains.
        if(connectingAdapter.backend==='agent'&&navigator.clipboard?.writeText)clipboardMirror.offer(text);}});
    adapter=connectingAdapter;adapter.connect(intent.intentId,$('mode').value);renderBackend();
    if(engine==='vnc'){adapter.input?.setScrollSpeed($('scrollSpeed').value);adapter.input?.setCommandKey($('commandKey').value);applyCapabilities({control:$('mode').value==='control',clipboard});}
    // The agent decides what it really grants once it answers; nothing is claimed before that.
    else applyCapabilities({control:false,clipboard:false});
  }catch(error){if(request===epoch){if(accessEnded(error))return;await connectionFailure(error);}}
}
function dialog(id){
  const opener=document.activeElement;
  clearCredentialInput();softKeyboard.close();adapter?.input?.pause();
  $(id).addEventListener('close',()=>{if(opener?.isConnected&&opener.getClientRects().length)opener.focus();},{once:true});
  $(id).showModal();
}
for(const button of document.querySelectorAll('[data-close]'))button.onclick=()=>button.closest('dialog').close();
$('reauth').onclick=()=>trustedDevicesEnabled&&enrollmentRequired?location.assign('/login'):signInExpired?location.reload():initialize();$('connect').onclick=connect;$('end').onclick=()=>end();$('recoverConnection').onclick=recoverConnection;
$('credentialForm').onsubmit=saveCredential;
CHANGE_CREDENTIAL_BTN.onclick=()=>{if(busy||adapter||!credentialSetupAllowed())return;clearCredentialInput();closeDeviceMenu(CHANGE_CREDENTIAL_BTN);$('credentialSetup').hidden=false;messages.delete($('credentialStatus'));$('credentialStatus').textContent='';$('desktopPassword').focus();};
$('cancelCredential').onclick=()=>{clearCredentialInput();$('credentialSetup').hidden=true;messages.delete($('credentialStatus'));$('credentialStatus').textContent='';closeDeviceMenu(CHANGE_CREDENTIAL_BTN);};
$('trustedDevicesBtn').onclick=()=>{if(diag?.trustedDevicesEnabled!==true)return;dialog('trustedDevicesDialog');void loadTrustedDevices();};
$('workspaceTrustedDevices').onclick=()=>{if(diag?.trustedDevicesEnabled!==true)return;dialog('trustedDevicesDialog');void loadTrustedDevices();};
$('logout').onclick=async()=>{
  clearCredentialInput();await end();
  try{
    try{await api.request('/api/session',{method:'DELETE'});}
    catch(error){
      if(!trustedDevicesEnabled||!['AUTH_REQUIRED','SESSION_EXPIRED','CSRF_INVALID'].includes(error.message))throw error;
      await api.bootstrap();await api.request('/api/session',{method:'DELETE'});
    }
  }catch(error){if(!trustedLoginRequired(error)){state('REAUTH_REQUIRED','app.notice.sign_out_could_not_be_confirmed');$('reauth').hidden=false;}return;}
  api.csrf=null;clearPrivate();$('logout').hidden=true;
  if(trustedDevicesEnabled){location.assign('/login');return;}
  state('AUTH_REQUIRED','app.notice.node_signed_out_access_sign_out');$('reauth').hidden=false;
};
$('release').onclick=()=>{adapter?.input?.pause();for(const b of document.querySelectorAll('[aria-pressed]'))b.setAttribute('aria-pressed','false');};
$('pause').onclick=()=>{adapter?.input?.pause();controls.close({restoreFocus:true,resume:false});};$('keysBtn').onclick=()=>dialog('keysDialog');$('clipboardBtn').onclick=()=>dialog('clipboardDialog');
const controls=setupMobileControls({button:$('moreBtn'),panel:$('workspaceMenu'),closeButton:$('closeWorkspacePanel'),
  workspaceSettings:$('workspaceAdvanced'),fullscreen:$('fullscreen'),getInput:()=>adapter?.input,
  beforeOpen:()=>{clearCredentialInput();softKeyboard.close();$('keyboardNotice').hidden=true;},
  onOpen:()=>{renderNetworkMeasurements();clearInterval(metricsTimer);metricsTimer=setInterval(renderNetworkMeasurements,1000);},
  onClose:()=>{clearInterval(metricsTimer);metricsTimer=null;cancelNetworkProbe();}});
$('keyboardBtn').onclick=()=>{controls.close({restoreFocus:false,resume:false});softKeyboard.open();};
$('fitBtn').onclick=()=>{$('scale').value='fit';adapter?.fit('fit');closeWorkspaceMenu(true);};
$('touchModeBtn').onclick=()=>{softKeyboard.close();touchMode=saveTouchMode(touchMode==='trackpad'?'touch':'trackpad');adapter?.input?.setTouchMode(touchMode);renderTouchMode();};
$('displayQuality').onchange=rememberDisplayQuality;
$('liveDisplayQuality').onchange=()=>{$('applyDisplayQuality').disabled=busy||!adapter||$('liveDisplayQuality').value===activeDisplayQuality;};
$('applyDisplayQuality').onclick=async()=>{
  if(busy||!adapter||$('applyDisplayQuality').disabled)return;
  const quality=$('liveDisplayQuality').value;if(!displayQualities.includes(quality))return;
  $('applyDisplayQuality').disabled=true;
  if(!await end())return;
  $('displayQuality').value=quality;rememberDisplayQuality();await connect();
};
async function measureNetwork(){
  if(!adapter||document.hidden||!$('workspaceMenu').open||$('measureNetwork').disabled)return;
  const request=epoch,currentAdapter=adapter,generation=++latencyRequest;
  const current=()=>request===epoch&&currentAdapter===adapter&&generation===latencyRequest&&$('workspaceMenu').open&&!document.hidden;
  $('measureNetwork').disabled=true;setMessage('networkLatency','network.measuring');const started=performance.now();
  try{const session=await api.request('/api/session');if(!current())return;if(!session.activeDesktop){void end('SESSION_EXPIRED');return;}const ms=performance.now()-started;networkHealth.record(ms);setMessage('networkLatency','network.latency',{ms:ms.toFixed(1)});}
  catch(error){
    if(!current()||accessEnded(error))return;
    networkHealth.fail();setMessage('networkLatency','network.failed');
  }
  finally{if(current()){$('measureNetwork').disabled=false;renderNetworkMeasurements();}}
}
$('measureNetwork').onclick=measureNetwork;
$('liveNetwork').onchange=()=>{nextNetworkProbe=performance.now()+5000;if($('liveNetwork').checked)void measureNetwork();else cancelNetworkProbe();};
$('workspaceProfileBtn').onclick=()=>dialog('keysDialog');
$('backend').onchange=()=>{rememberBackend();renderBackend();};
$('profile').onchange=()=>{rememberProfile();updateProfileHelp();updateCtrlPasteWarning();};
$('clipboardConsent').addEventListener('change',updateCtrlPasteWarning);
$('refreshDevices').onclick=refreshStatus;
// A device menu closes like a native one: a click elsewhere, or Escape with the focus back on its button.
document.addEventListener('click',event=>{for(const menu of $('deviceList').querySelectorAll('.device-menu[open]'))if(!menu.contains(event.target))menu.open=false;});
document.addEventListener('keydown',event=>{const menu=event.key==='Escape'&&!$('launcher').hidden?$('deviceList').querySelector('.device-menu[open]'):null;if(menu)closeDeviceMenu(menu);});
$('addDevice').onclick=openAddDevice;$('addDeviceForm').onsubmit=createPairing;$('addDeviceDialog').addEventListener('close',clearPairing);
$('confirmRevokeDevice').onclick=revokeDevice;$('revokeDeviceDialog').addEventListener('close',()=>{revokeTarget=null;});
$('copyPairingCode').onclick=async()=>{if(!pairing)return;try{await navigator.clipboard.writeText(pairing.code);setMessage('addDeviceStatus','registry.codeCopied');}catch{setMessage('addDeviceStatus','registry.copyFailed');}};
document.addEventListener('click',event=>{const icon=event.target.closest?.('.help-icon');if(!icon)return;const text=$(icon.getAttribute('aria-controls'));if(!text)return;const open=text.classList.toggle('open');icon.setAttribute('aria-expanded',String(open));});$('mode').addEventListener('change',updateCtrlPasteWarning);
$('useAltCommand').onclick=()=>{$('profile').value='windows-alt-command';$('profile').onchange();$('profile').focus();};
$('liveProfile').onchange=()=>{softKeyboard.close();adapter?.input?.setProfile($('liveProfile').value);$('profile').value=$('liveProfile').value;rememberProfile();updateProfileHelp();updateWorkspaceIdentity();softKeyboard.refresh();};
$('scale').onchange=()=>adapter?.fit($('scale').value);$('scrollSpeed').onchange=()=>adapter?.input?.setScrollSpeed($('scrollSpeed').value);$('commandKey').onchange=()=>adapter?.input?.setCommandKey($('commandKey').value);
window.addEventListener('resize',()=>{if(!controls.mobile()&&!document.body.classList.contains('soft-keyboard-open'))adapter?.input?.pause();adapter?.resize?.();});
$('fullscreen').onclick=async()=>{closeWorkspaceMenu(true);try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}catch{setMessage('inputStatus','app.inputStatus.fullscreen_unavailable_all_remote_controls_remain');}};
for(const [label,key] of [['Command','CommandLeft'],['Option','OptionLeft'],['Control','ControlLeft'],['Shift','ShiftLeft'],['Esc','keysym:65307'],['Tab','keysym:65289'],['←','keysym:65361'],['↑','keysym:65362'],['→','keysym:65363'],['↓','keysym:65364'],['Backspace','keysym:65288'],['Delete','keysym:65535'],['Enter','keysym:65293']]){
  const b=document.createElement('button');b.textContent=label;const keyNames={Command:'command',Option:'option',Control:'control',Shift:'shift',Esc:'escape',Tab:'tab',Backspace:'backspace',Delete:'delete',Enter:'enter'};if(keyNames[label])setMessage(b,'keys.'+keyNames[label]);
  if(!key.startsWith('keysym:')){b.setAttribute('aria-pressed','false');b.onclick=()=>{adapter?.input?.toggle(key);b.setAttribute('aria-pressed',String(adapter?.input?.latches.has(key)??false));};}
  else b.onclick=()=>{adapter?.input?.virtual(key);for(const latch of document.querySelectorAll('[aria-pressed]'))latch.setAttribute('aria-pressed','false');};
  $('keyPalette').append(b);
}
for(const [label,name] of [['Remote Copy','copy'],['Remote Paste','paste'],['Remote Cut','cut'],['Undo','undo'],['Select all','select'],['Save','save'],['Remote app switch','switch'],['Remote search','search']]){
  const b=document.createElement('button');setMessage(b,'chords.'+name);b.onclick=()=>adapter?.input?.chord(name);$('chordPalette').append(b);
}
$('remotePaste').onclick=()=>adapter?.input?.chord('paste');
function clipboardContext(){return {request:epoch,current:adapter,activity:clipboardActivity};}
function clipboardCurrent(context){return context.request===epoch&&context.current!==null&&context.current===adapter&&context.activity===clipboardActivity&&$('clipboardDialog').open;}
$('clipboardDialog').addEventListener('close',()=>{++clipboardActivity;});
$('readLocal').onclick=async()=>{const context=clipboardContext();if(!clipboardCurrent(context))return;try{const text=await navigator.clipboard.readText();if(!clipboardCurrent(context))return;if(new TextEncoder().encode(text).length>16384)throw new Error('TOO_LARGE');$('localText').value=text;setMessage('clipboardStatus','app.clipboardStatus.local_text_ready_click_send_to');}catch(e){if(clipboardCurrent(context))setMessage('clipboardStatus',e?.message==='TOO_LARGE'?'clipboard.tooLarge':'app.clipboardStatus.clipboard_permission_unavailable_paste_manually_into');}};
$('sendText').onclick=async()=>{const context=clipboardContext();if(!clipboardCurrent(context))return;const sent=$('localText').value;try{await context.current.sendClipboard(sent);if(clipboardCurrent(context))setMessage('clipboardStatus',context.current.backend==='agent'?'clipboard.sentAgent':/[^\u0000-\u00ff]/.test(sent)?'clipboard.sentNonLatin':'app.clipboardStatus.clipboard_stream_acknowledged_verify_the_remote');}catch(e){if(clipboardCurrent(context))setMessage('clipboardStatus',({CLIPBOARD_DISABLED:'clipboard.notEnabled',CLIPBOARD_EMPTY:'clipboard.empty',CLIPBOARD_TOO_LARGE:'clipboard.tooLarge',CLIPBOARD_TIMEOUT:'clipboard.timedOut',CLIPBOARD_UNAVAILABLE:'clipboard.unavailable'})[e.message]??'clipboard.unavailable');}};
$('copyRemote').onclick=async()=>{const context=clipboardContext();if(!clipboardCurrent(context))return;try{await navigator.clipboard.writeText($('remoteText').value);if(clipboardCurrent(context))setMessage('clipboardStatus','app.clipboardStatus.copied_received_text_locally');}catch{if(!clipboardCurrent(context))return;$('remoteText').focus();$('remoteText').select();setMessage('clipboardStatus','app.clipboardStatus.permission_unavailable_copy_the_selected_text');}};
$('diagnosticsDialog').addEventListener('close',()=>{++diagnosticsRequest;});
async function showDiagnostics(){dialog('diagnosticsDialog');const request=epoch,generation=++diagnosticsRequest,current=()=>request===epoch&&generation===diagnosticsRequest&&$('diagnosticsDialog').open;try{const [d,h]=await Promise.all([api.request('/api/diagnostics'),api.request('/api/history')]);if(!current())return;messages.delete($('diagnostics'));$('diagnostics').textContent=JSON.stringify(d,null,2);$('history').replaceChildren();pruneMessages();for(const entry of h){const li=document.createElement('li');setMessage(li,'diagnostics.historyEntry',()=>({date:formatDate(entry.at),event:entry.event,reason:entry.reason}));$('history').append(li);}}catch(error){if(current()&&!trustedLoginRequired(error))setMessage('diagnostics','app.diagnostics.diagnostics_unavailable_verify_access');}}
$('diagnosticsBtn').onclick=showDiagnostics;$('workspaceDiagnostics').onclick=showDiagnostics;
$('update').onclick=async()=>{if(!update||$('update').disabled)return;$('update').disabled=true;await update();if(!['UPDATING','RELOADING'].includes($('updateBanner').dataset.state))$('update').disabled=false;};
$('checkUpdates').onclick=async()=>{if(!update){updateState('UPDATE_UNAVAILABLE',true);return;}await update.check();};
$('versionBtn').onclick=async()=>{
  if(!update){updateState('UPDATE_UNAVAILABLE',true);return;}
  if(versionMetadata.target)$('update').click();else await update.check();
};
$('preferencesBtn').onclick=()=>dialog('preferencesDialog');
$('consent').onchange=syncConnectButton;

window.addEventListener('offline',()=>{void end('OFFLINE');clearPrivate();$('reauth').hidden=false;});
window.addEventListener('blur',clearCredentialInput);
window.addEventListener('pagehide',()=>{++epoch;clearPrivate();});
window.addEventListener('pageshow',event=>{if(event.persisted)void initialize();});
let sessionCheck=null;
function checkSession(){
  const request=epoch,currentAdapter=adapter;
  if(sessionCheck?.request===request&&sessionCheck.currentAdapter===currentAdapter)return;
  const check={request,currentAdapter};sessionCheck=check;
  api.request('/api/session',{retryNetwork:true}).then(session=>{
    if(request!==epoch||adapter!==currentAdapter)return;
    if(currentAdapter&&!session.activeDesktop)void end('SESSION_EXPIRED');
    else if(!currentAdapter&&gatewaySilent)showChecked(registered);
  }).catch(error=>{
    if(request!==epoch||adapter!==currentAdapter||accessEnded(error))return;
    if(!currentAdapter&&!busy&&accessProblem(error)==='SILENT'){showChecked(unknownDevices(registered),true);return;}
    if(error.message==='NETWORK_UNAVAILABLE'){void end('TRANSPORT_ERROR','connection.TRANSPORT_ERROR');return;}
    void end('REAUTH_REQUIRED','error.unavailable');clearPrivate();$('reauth').hidden=false;
  }).finally(()=>{if(sessionCheck===check)sessionCheck=null;});
}
document.addEventListener('visibilitychange',()=>{if(document.hidden){clearCredentialInput();cancelNetworkProbe();}if(!document.hidden&&api.csrf)checkSession();if(!document.hidden)void pollDevices();});
setInterval(()=>{if(adapter&&api.csrf)checkSession();},10000);
setInterval(()=>{void pollDevices();},POLL_MS);
onLocaleChange(()=>{
  applyTranslations();
  for(const [node,{key,params}] of messages){if(node.isConnected)node.textContent=t(key,typeof params==='function'?params():params);else messages.delete(node);}
  for(const button of document.querySelectorAll('[data-trusted-id]'))button.setAttribute('aria-label',t('trusted.revokeLabel',{id:button.dataset.trustedId}));
  updateProfileHelp();updateWorkspaceIdentity();adapter?.input?.pause();syncVersionButton(null);renderAdvancedSummary();
  renderNetworkMeasurements();
  renderTouchMode();softKeyboard.refresh();
  if($('moreBtn').dataset.updateDescription)$('moreBtn').setAttribute('aria-description',t($('moreBtn').dataset.updateDescription));
  if(adapter?.input?.surface)adapter.input.surface.setAttribute('aria-label',t('workspace.surfaceLabel'));
});
keepPageScale();
setupPreferences({onChange:()=>adapter?.input?.pause()});
applyTranslations();renderTouchMode();renderVersion({current:release,target:null});
void initialize();
