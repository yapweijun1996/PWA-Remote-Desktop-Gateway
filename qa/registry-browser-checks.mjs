/**
 * Launcher checks for registered devices (docs/20, M2): production PWA in Chromium against the disposable agent fixture. The
 * registry API is answered here by LABELLED TEST DOUBLES (the fixture gateway runs without a registry); a registered device's
 * session is redirected to the fixture's local agent peer. It proves the page's behaviour only. The gateway's own registry,
 * pairing and routing are proved by the Java suites and by the recorded live rehearsal, not by this file.
 */
import https from 'node:https';
import {createRequire} from 'node:module';
import {readFileSync,mkdirSync} from 'node:fs';
import {writeArtifact} from '../scripts/atomic-artifact.mjs';
import {endWorkspace} from './workspace-controls-helper.mjs';
const require=createRequire(import.meta.url),{chromium}=require(process.env.RDG_PLAYWRIGHT_MODULE??'playwright');
const url=process.env.RDG_FIXTURE_URL;
if(!url?.startsWith('https://127.0.0.1:'))throw new Error('Loopback HTTPS agent fixture required');
mkdirSync('output/playwright',{recursive:true});
const browser=await chromium.launch({headless:true,executablePath:process.env.RDG_TEST_CHROMIUM,args:['--ignore-certificate-errors']});
const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1280,height:900},serviceWorkers:'block',permissions:['clipboard-read','clipboard-write']});
const page=await context.newPage(),results=[],errors=[];let consoleErrors=0;
page.on('pageerror',error=>errors.push(error.message));
page.on('console',message=>{if(message.type()==='error'&&!message.text().includes('Failed to load resource'))consoleErrors++;});
const pass=name=>results.push({test:name,status:'PASS',level:'LOCAL_FIXTURE_WITH_REGISTRY_TEST_DOUBLE'});
const check=(condition,name)=>{if(!condition)throw new Error(name);};
const waitState=value=>page.waitForFunction(value=>document.getElementById('status')?.textContent===value,value,{timeout:15000});
const until=async(condition,name,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await condition())return;await page.waitForTimeout(50);}throw new Error('Timed out: '+name);};
const id=n=>'dev_'+String(n).padStart(24,'0');

// ---- registry test double -------------------------------------------------------------------------------------------
const double={enabled:false,listFails:false,silent:false,listings:0,devices:[],pairing:{ttlMs:600000,status:201,code:'ABCDE23456'},local:undefined,localOs:undefined,localFails:false,pairingBodies:[],revoked:[],intentBodies:[],revokeSocket:false};
let localId=null;
const json=(route,status,body)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
const noAnswer=route=>route.fulfill({status:502,contentType:'text/html',body:'<html>Bad gateway</html>'});
// The gateway refuses a session it no longer knows before any route is reached: the doubles let the real gateway decide that first.
const refused=async route=>{const session=await route.fetch({url:url+'/api/session',method:'GET',postData:undefined});if(session.status()===200)return false;await route.fulfill({response:session});return true;};
await context.route('**/api/diagnostics',async route=>{if(await refused(route))return;const response=await route.fetch(),body=await response.json();if(double.enabled)body.deviceRegistryEnabled=true;await json(route,200,body);});
await context.route('**/api/devices',async route=>{
  if(double.silent)return noAnswer(route);if(await refused(route))return;
  const response=await route.fetch(),body=await response.json();localId=body[0].id;if(double.localFails)return json(route,503,{code:'UNAVAILABLE'});if(double.local!==undefined)body[0].metrics=double.local;if(double.localOs)body[0].targetOs=double.localOs;await json(route,200,body);
});
await context.route('**/api/registry/devices',async route=>{
  double.listings++;if(double.silent)return noAnswer(route);if(await refused(route))return;
  return double.listFails?json(route,503,{code:'REGISTRY_UNAVAILABLE'}):json(route,200,double.devices);
});
await context.route('**/api/registry/devices/*',route=>{
  if(route.request().method()!=='DELETE')return json(route,404,{code:'NOT_FOUND'});
  const target=route.request().url().split('/').pop();double.revoked.push(target);double.devices=double.devices.filter(device=>device.id!==target);return json(route,200,{revoked:true});
});
await context.route('**/api/registry/pairing-codes',async route=>{
  if(await refused(route))return;
  double.pairingBodies.push(route.request().postDataJSON());
  if(double.pairing.status!==201)return json(route,double.pairing.status,{code:double.pairing.failure});
  return json(route,201,{code:double.pairing.code,expiresAt:new Date(Date.now()+double.pairing.ttlMs).toISOString()});
});
// A registered device's intent is recorded as the page sent it, then pointed at the fixture's local agent peer.
await context.route('**/api/connect-intents',route=>{
  const body=route.request().postDataJSON();double.intentBodies.push(body);
  if(String(body.deviceId).startsWith('dev_'))return route.continue({postData:JSON.stringify({...body,deviceId:localId})});
  return route.continue();
});
await page.routeWebSocket(/\/ws\/agent\//,socket=>{
  const server=socket.connectToServer();
  server.onMessage(message=>{
    socket.send(message);
    if(double.revokeSocket&&typeof message==='string'&&JSON.parse(message).t==='ready'){double.revokeSocket=false;setTimeout(()=>{socket.send(JSON.stringify({t:'error',code:'DEVICE_REVOKED'}));socket.close({code:1000});},600);}
  });
  socket.onMessage(message=>server.send(message));
  socket.onClose((code,reason)=>server.close({code,reason}));
  server.onClose((code,reason)=>socket.close({code,reason}));
});
const card=label=>page.locator('#deviceList .device',{has:page.getByRole('heading',{name:label,exact:true})});
const openSettings=async()=>{if(!await page.locator('#connectionSettings').evaluate(node=>node.open))await page.locator('#connectionSettings > summary').click();};
const noLoad=async row=>await row.locator('.device-metrics dl').isHidden()&&await row.locator('.metrics-time').innerText()==='No current load data';
const chosen=async(target,name)=>check(await target.evaluate(node=>node.classList.contains('selected')&&node.querySelector('.device-choice').checked)&&await page.locator('#deviceList .device.selected').count()===1,name);
const localCard=page.locator('#deviceList .device:not(.registered)');
const refresh=async()=>{await page.locator('#refreshDevices').click();await until(async()=>!await page.locator('#refreshDevices').isDisabled(),'refresh finished');};

try {
  // ---- registry off: nothing new on the page -------------------------------------------------------------------------
  await page.goto(url);await waitState('READY');
  check(await page.locator('#addDevice').isHidden(),'Add device stays hidden while the registry is off');
  check(await page.locator('#deviceList .device.registered').count()===0,'No registered cards while the registry is off');
  check(await page.locator('#deviceList .device').count()===1,'The local device card is unchanged');
  pass('Registry off: the launcher is unchanged (no Add device, no registered cards)');

  // ---- load of the gateway's own host on the local card (LABELLED TEST DATA), registry still off ---------------------
  const own=page.locator('#deviceList .device').first(),ownMetric=name=>own.locator(`[data-metric="${name}"] strong`).innerText();
  check(await own.locator('.device-metrics').count()===0,'No load panel when the gateway does not report its host');
  const hostLoad=cpu=>({ageSeconds:1,cpu,gpu:null,memory:{used:5*2**30,total:7*2**30},disk:{used:384e9,total:1064e9}});
  check((await own.locator('.device-detail').innerText()).replaceAll('\u00a0',' ').startsWith('Gateway Mac · '),'The gateway of this fixture is a Mac');
  double.local=hostLoad(22);double.localOs='linux';await page.reload();await waitState('READY');
  for(const place of ['#deviceList .device .device-detail','#connectDetail'])check((await page.locator(place).innerText()).replaceAll('\u00a0',' ').startsWith('Gateway Linux computer · '),'A Linux gateway computer is not called a Mac: '+place);
  check(await ownMetric('cpu')==='22%'&&await ownMetric('memory')==='71%'&&await ownMetric('disk')==='36%','The local card shows its load');
  check(await ownMetric('gpu')==='N/A','A GPU that cannot be read is N/A, never 0');
  for(const [name,width,height] of [['desktop',1280,900],['phone',375,812]]){
    await page.setViewportSize({width,height});
    check(!await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth),'No horizontal scrolling with local load: '+name);
    await page.screenshot({path:`output/playwright/host-metrics-${name}-TESTDATA.png`,fullPage:true});
  }
  await page.setViewportSize({width:1280,height:900});
  await page.locator('#consent').check();double.local=hostLoad(64);
  await until(async()=>await ownMetric('cpu')==='64%','poll updates the local load without a registry',14000);
  check(await page.locator('#consent').isChecked()&&await own.evaluate(node=>node.classList.contains('selected')),'New load keeps the choice and the form');
  double.localFails=true;await until(async()=>await noLoad(own),'a failed poll takes the local load off the page',14000);
  double.localFails=false;double.local=double.localOs=undefined;
  pass('Local load: shown only when reported, updated in place without a registry, removed when it cannot be read');

  // ---- listing: display facts only, never a fabricated ONLINE -------------------------------------------------------
  double.enabled=true;
  double.devices=[
    {id:id(1),label:'Office Mac',targetOs:'macos',status:'ONLINE',host:'10.0.0.9',port:5900,protocol:'vnc',launchUrl:'https://evil.example/'},
    {id:id(2),label:'<img src=x onerror=window.__xss=1>',targetOs:'macos',status:'OFFLINE'},
    {id:id(3),label:'Lab Mac',targetOs:'macos',status:'online'},
    {id:'dev_bad',label:'Malformed',targetOs:'macos',status:'ONLINE'}];
  await page.reload();await waitState('READY');
  check(await page.locator('#addDevice').isVisible(),'Add device is offered when the registry is on');
  check(await page.locator('#deviceList .device.registered').count()===3,'Only well-formed registered devices are listed');
  check((await card('Office Mac').locator('.device-status strong').innerText())==='Online','A device the gateway reports ONLINE shows Online');
  check((await card('Lab Mac').locator('.device-status strong').innerText())==='Unknown','An unrecognised status shows Unknown, never Online');
  check(await card('Lab Mac').locator('.device-choice').isDisabled(),'An Unknown device cannot be chosen');
  check((await card('Lab Mac').locator('.device-reason').innerText()).includes('agent is not connected'),'An Unknown state reported by the gateway names the missing agent');
  const hostile=page.locator('#deviceList .device.registered').nth(1);
  check((await hostile.locator('h3').innerText()).includes('<img')&&await hostile.locator('h3 img').count()===0&&!await page.evaluate(()=>window.__xss),'A label is shown as text, never as markup');
  check((await hostile.locator('.device-status strong').innerText())==='Offline'&&await hostile.locator('.device-choice').isDisabled(),'An Offline device cannot be chosen');
  check(!(await page.locator('#deviceList').innerHTML()).match(/10\.0\.0\.9|5900|evil\.example/),'Target-like fields in a listing are not rendered');
  await chosen(card('Office Mac'),'A registered device that is Online is offered first');
  pass('Listing: Online/Offline/Unknown as reported, malformed entries dropped, labels as text, no target fields');

  // ---- load numbers (LABELLED TEST DATA) ------------------------------------------------------------------------------
  const load=(cpu,gpu=0)=>({ageSeconds:2,cpu,gpu,memory:{used:13*2**30,total:32*2**30},disk:{used:225e9,total:245e9}});
  const metric=(label,name)=>card(label).locator(`[data-metric="${name}"] strong`).innerText();
  const setLoad=(target,metrics)=>{double.devices=double.devices.map(device=>device.id===id(target)?{...device,metrics}:device);};
  check(await noLoad(card('Office Mac')),'An agent that sends no numbers shows no numbers, never 0');
  setLoad(1,load(41,null));setLoad(3,load(77));await refresh();
  check(await metric('Office Mac','cpu')==='41%'&&await metric('Office Mac','gpu')==='N/A'&&await metric('Office Mac','memory')==='41%'&&await metric('Office Mac','disk')==='92%','Reported numbers are shown and an unreadable one is N/A');
  check(await card('Office Mac').locator('[data-metric="disk"]').getAttribute('data-level')==='high','A nearly full disk is marked');
  check(await card('Lab Mac').locator('.device-metrics').count()===0,'Numbers of a device that is not Online are not shown');
  await card('Office Mac').locator('.device-menu > summary').click();setLoad(1,load(63));
  await until(async()=>await metric('Office Mac','cpu')==='63%','poll updates the numbers',14000);
  check(await card('Office Mac').locator('.device-menu').evaluate(node=>node.open),'New numbers do not close an open menu');
  await card('Office Mac').locator('.device-menu > summary').click();
  for(const [name,width,height] of [['desktop',1280,900],['phone',375,812]]){
    await page.setViewportSize({width,height});
    check(!await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth),'No horizontal scrolling with load numbers: '+name);
    check(await card('Office Mac').evaluate(row=>row.querySelector('.device-menu').getBoundingClientRect().bottom<=row.querySelector('.device-metrics').getBoundingClientRect().top),'The menu stays beside the name, above the load numbers: '+name);
    await card('Office Mac').scrollIntoViewIfNeeded();await page.screenshot({path:`output/playwright/metrics-${name}-TESTDATA.png`,fullPage:true});
  }
  await page.setViewportSize({width:1280,height:900});
  pass('Load numbers: shown only for an Online device, one line when missing, updated in place, no overflow');

  // ---- choosing a registered device and connecting -------------------------------------------------------------------
  await localCard.locator('.device-choice').check();await refresh();
  await chosen(localCard,'A choice made by hand stays after a refresh while an agent is Online');
  await page.getByLabel('I agree to control or view this shared desktop.').check();
  await card('Office Mac').locator('.device-choice').check();
  await chosen(card('Office Mac'),'The chosen registered device is the only selected card');
  check(!await page.locator('#consent').isChecked()&&await page.locator('#connect').isDisabled(),'The agreement is asked again for another device');
  await openSettings();
  check((await page.locator('#connectDevice').innerText())==='Office Mac','The connect panel names the chosen device');
  check(await page.locator('#backendField').isHidden(),'The engine choice is not offered for a registered device');
  await page.getByLabel('I agree to control or view this shared desktop.').check();
  await page.locator('#mode').selectOption('view');double.revokeSocket=true;
  await page.getByRole('button',{name:'Open desktop',exact:true}).click();
  await until(()=>double.intentBodies.length===1,'intent sent');
  const sent=double.intentBodies[0];
  check(sent.deviceId===id(1)&&sent.backend==='agent','The intent names the registered device and the agent backend');
  check(JSON.stringify(Object.keys(sent).sort())===JSON.stringify(['backend','deviceId','displayQuality','keyboardProfile','mode']),'The intent carries no host, port, protocol or credential');
  await until(async()=>(await page.locator('#notice').innerText()).includes('was revoked'),'revocation notice',15000);
  check(await page.locator('#workspace').isHidden(),'A revoked session returns to the launcher');
  pass('Connect: intent carries only the device id and backend; a revocation during the session is named as such');

  // ---- polling and failed listings -----------------------------------------------------------------------------------
  double.devices=double.devices.map(device=>device.id===id(1)?{...device,status:'OFFLINE'}:device);
  await until(async()=>(await card('Office Mac').locator('.device-status strong').innerText())==='Offline','poll shows Offline',14000);
  check(await page.locator('#connect').isDisabled()&&(await page.locator('#connectHint').innerText()).includes('stopped answering'),'Open desktop is disabled, with the reason, once the chosen device is no longer Online');
  await chosen(card('Office Mac'),'The chosen device is not swapped for another one when it goes Offline');
  double.devices=double.devices.map(device=>device.id===id(1)?{...device,status:'ONLINE'}:device);double.listFails=true;
  await until(async()=>(await card('Office Mac').locator('.device-status strong').innerText())==='Unknown','failed poll shows Unknown',14000);
  check((await page.locator('#deviceList .device.registered .device-status strong').allInnerTexts()).every(text=>text==='Unknown'),'A failed listing shows every device as Unknown, never a stale Online');
  check(await page.locator('#deviceList .device.registered .device-metrics').count()===0,'A failed listing takes the load numbers off the page');
  check((await page.locator('#deviceList .device.registered .device-reason').allInnerTexts()).every(text=>text==='The state could not be checked. Trying again.'),'A failed listing says that the check failed and claims nothing about the agents');
  double.listFails=false;await refresh();
  check((await card('Office Mac').locator('.device-status strong').innerText())==='Online','A manual refresh shows the reported state again');
  pass('Polling: status follows the gateway within the poll interval; a failed listing shows Unknown');

  // ---- add device: pairing code lifecycle ----------------------------------------------------------------------------
  await page.locator('#addDevice').click();
  check(await page.locator('#addDeviceDialog').evaluate(node=>node.open)&&await page.locator('#pairingPanel').isHidden(),'Add device opens on the form, without a code');
  check(await page.locator('#newDeviceTarget option').count()===1,'Only systems with a real agent are offered');
  await page.locator('#newDeviceLabel').fill('   ');await page.locator('#newDeviceLabel').evaluate(node=>node.removeAttribute('required'));await page.locator('#createPairing').click();
  check(double.pairingBodies.length===0&&(await page.locator('#addDeviceStatus').innerText()).includes('device name'),'A blank name is refused before any request');
  double.pairing={status:429,failure:'PAIRING_LIMIT'};await page.locator('#newDeviceLabel').fill('Studio Mac');await page.locator('#createPairing').click();
  await until(async()=>(await page.locator('#addDeviceStatus').innerText()).includes('Too many unused'),'limit message');
  check(await page.locator('#pairingPanel').isHidden(),'A refused request shows no code');
  double.pairing={status:201,code:'ABCDE23456',ttlMs:600000};await page.locator('#createPairing').click();
  await until(()=>page.locator('#pairingPanel').isVisible(),'pairing panel');
  check(JSON.stringify(double.pairingBodies.at(-1))===JSON.stringify({label:'Studio Mac',targetOs:'macos'}),'The pairing request carries only the label and the system');
  check((await page.locator('#pairingCode').innerText())==='ABCDE 23456','The code is shown in two groups');
  check((await page.locator('#pairingCommand').innerText())===`rdg-agent --pair --gateway ${url}`&&!(await page.locator('#pairingCommand').innerText()).includes('ABCDE'),'The command names this gateway and never carries the code');
  check(/^Expires in (10:00|9:5\d)$/.test(await page.locator('#pairingExpiry').innerText()),'The expiry counts down');
  await page.locator('#copyPairingCode').click();
  await until(async()=>(await page.evaluate(()=>navigator.clipboard.readText()))==='ABCDE23456','code copied');
  check(!await page.evaluate(()=>JSON.stringify({...localStorage})+JSON.stringify({...sessionStorage})+location.href).then(text=>text.includes('ABCDE23456')),'The code is not placed in storage or the address');
  await page.locator('#addDeviceDialog [data-close]').click();
  await until(async()=>(await page.locator('#pairingCode').textContent())==='','Closing the dialog removes the code from the page',2000);   // the dialog's close event is asynchronous
  check(!(await page.content()).includes('ABCDE'),'No copy of the code stays anywhere in the document');
  await page.locator('#addDevice').click();await page.locator('#newDeviceLabel').fill('Studio Mac');double.pairing={status:201,code:'QRSTU78923',ttlMs:2500};await page.locator('#createPairing').click();
  await until(async()=>(await page.locator('#addDeviceStatus').innerText()).includes('expired'),'expiry message',6000);
  check((await page.locator('#pairingCode').textContent())===''&&await page.locator('#addDeviceForm').isVisible(),'An expired code is removed and the form returns');
  double.pairing={status:201,code:'ABCDE23456',ttlMs:600000};await page.locator('#createPairing').click();await until(()=>page.locator('#pairingPanel').isVisible(),'second pairing panel');
  double.devices=[...double.devices,{id:id(9),label:'Studio Mac',targetOs:'macos',status:'UNKNOWN'}];
  await until(async()=>(await page.locator('#addDeviceStatus').innerText()).includes('“Studio Mac” is paired'),'paired message',9000);
  check((await page.locator('#pairingCode').textContent())===''&&await page.locator('#pairingPanel').isHidden(),'The code is removed once the device is paired');
  await page.locator('#addDeviceDialog [data-close]').click();
  check(await card('Studio Mac').count()===1&&(await card('Studio Mac').locator('.device-status strong').innerText())==='Unknown','The new device is listed as Unknown until its agent connects');
  pass('Add device: validation, limits, code shown once with countdown, removed on close, expiry and pairing');

  // ---- device menu ---------------------------------------------------------------------------------------------------
  const menu=card('Studio Mac').locator('.device-menu'),menuOpen=()=>menu.evaluate(node=>node.open);
  await menu.locator('summary').click();check(await menuOpen(),'The device menu opens');
  await page.keyboard.press('Escape');check(!await menuOpen()&&await menu.locator('summary').evaluate(node=>node===document.activeElement),'Escape closes the menu and keeps the focus on its button');
  await menu.locator('summary').click();await page.locator('h1').click();check(!await menuOpen(),'A click elsewhere closes the menu');
  await chosen(card('Office Mac'),'Using the menu of one device does not choose it');
  pass('Device menu: closes on Escape and on a click elsewhere, never changes the chosen device');

  // ---- revoke with confirmation --------------------------------------------------------------------------------------
  await card('Studio Mac').locator('.device-menu > summary').click();await card('Studio Mac').getByRole('button',{name:'Revoke device'}).click();
  check(await page.locator('#revokeDeviceDialog').evaluate(node=>node.open)&&(await page.locator('#revokeDeviceText').innerText()).includes('“Studio Mac”'),'Revoke asks first and names the device');
  await page.locator('#revokeDeviceDialog [data-close]').click();
  check(double.revoked.length===0&&await card('Studio Mac').count()===1,'Cancel revokes nothing');
  await card('Office Mac').locator('.device-choice').check();
  await card('Office Mac').locator('.device-menu > summary').click();await card('Office Mac').getByRole('button',{name:'Revoke device'}).click();await page.locator('#confirmRevokeDevice').click();
  await until(async()=>await card('Office Mac').count()===0,'revoked card removed');
  check(JSON.stringify(double.revoked)===JSON.stringify([id(1)]),'Exactly the confirmed device is revoked');
  check((await page.locator('#notice').innerText()).includes('“Office Mac” was revoked'),'The revoke is confirmed by name');
  check((await page.locator('#connectDevice').innerText())!=='Office Mac'&&await page.locator('#deviceList .device.selected.registered').count()===0,'The revoked device is no longer the chosen target (the choice falls back to the local device)');
  check(await page.locator('#revokeDeviceDialog').evaluate(node=>!node.open),'The confirmation closes after the revoke');
  pass('Revoke: confirmation names the device, cancel does nothing, confirm removes it and clears the choice');

  // ---- the local device still works beside registered ones ----------------------------------------------------------
  await localCard.locator('.device-choice').check();await openSettings();await chosen(localCard,'The local device is chosen');
  check(await page.locator('#backendField').isVisible(),'The local device can be chosen again and offers its engine choice');
  await page.getByLabel('I agree to control or view this shared desktop.').check();await page.locator('#mode').selectOption('view');
  await page.getByRole('button',{name:'Open desktop',exact:true}).click();await waitState('CONNECTED');
  check(double.intentBodies.at(-1).deviceId===localId,'The local device connects with its own id');
  await endWorkspace(page);await waitState('READY');
  pass('Local device: selectable again and connects as before');

  // ---- phone width ---------------------------------------------------------------------------------------------------
  await page.setViewportSize({width:375,height:812});
  const bar=await page.evaluate(()=>{const box=id=>document.getElementById(id).getBoundingClientRect();return {devices:document.querySelectorAll('.device').length,longer:document.documentElement.scrollHeight>innerHeight,visible:box('connect').bottom<=innerHeight&&box('consent').top>=0};});
  check(bar.devices>1&&bar.longer&&bar.visible,'The agreement and Open desktop stay on screen below a longer device list');
  await page.locator('#addDevice').click();
  const overflow=await page.evaluate(()=>({page:document.documentElement.scrollWidth>document.documentElement.clientWidth,dialog:(()=>{const d=document.getElementById('addDeviceDialog');return d.scrollWidth>d.clientWidth;})()}));
  check(!overflow.page&&!overflow.dialog,'No horizontal scrolling at phone width with the dialog open');
  check(await page.locator('#addDevice').evaluate(node=>{const r=node.getBoundingClientRect();return r.width>=44&&r.height>=44;}),'Add device keeps a 44px tap target');
  await page.locator('#addDeviceDialog [data-close]').click();
  pass('Phone width: no horizontal overflow, 44px tap target, main action always on screen');

  // ---- why nothing can be opened: ended session, silent gateway, expired sign-in ------------------------------------
  // A second page with its own clock, so no check waits for a poll. The first page would share the session and the counters.
  await page.goto('about:blank');double.devices=[{id:id(1),label:'Office Mac',targetOs:'macos',status:'ONLINE'}];double.enabled=false;double.local=hostLoad(22);
  const visit=await context.newPage();visit.on('pageerror',error=>errors.push(error.message));await visit.clock.install();
  let csrf=null,followed=0;
  visit.on('response',async response=>{if(response.url().endsWith('/api/session/bootstrap')&&response.ok())csrf=(await response.json()).csrfToken;});
  context.on('request',request=>{if(request.url().includes('sign-in.invalid'))followed++;});
  const reach=(value,why)=>visit.waitForFunction(value=>document.getElementById('status').dataset.state===value,value,{timeout:8000}).catch(()=>{throw new Error(`Timed out: ${why} (${value})`);});
  const nextPoll=()=>visit.clock.runFor(10500),noticeText=()=>visit.locator('#notice').innerText(),bodyText=()=>visit.locator('body').innerText();
  const settled=async why=>{await reach('READY',why);await visit.waitForLoadState('networkidle');};
  // The browser keeps its cookie but the real gateway no longer knows it: exactly what a restarted gateway leaves behind.
  const endSession=async()=>{
    const cookie=(await context.cookies(url)).find(item=>item.name==='__Host-rdg');
    const status=await new Promise((resolve,reject)=>{const request=https.request(url+'/api/session',{method:'DELETE',rejectUnauthorized:false,headers:{Cookie:`__Host-rdg=${cookie.value}`,Origin:url,'X-RDG-CSRF':csrf}},response=>{response.resume();resolve(response.statusCode);});request.on('error',reject);request.end();});
    check(status===204,'The fixture gateway ended the session');
  };
  const accessEnded=async why=>{
    await reach('REAUTH_REQUIRED',why);const text=await noticeText();
    check(text.startsWith('Your access has ended')&&text.includes('one hour')&&text.includes('gateway restarts'),why+': the notice says that access ended, and when that happens');
    check(await visit.locator('#reauth').isVisible()&&await visit.locator('#deviceList .device').count()===0&&await visit.locator('dialog[open]').count()===0,why+': one step is offered and no device state is left');
    check(!/agent is not connected|Try again\./.test(await bodyText()),why+': the agent is not blamed and no useless retry is suggested');
  };
  await visit.goto(url);await settled('second page');
  check(await visit.locator('#connectFacts').isVisible(),'A gateway that answers is called reachable');
  double.silent=true;await nextPoll();await reach('UNKNOWN','silent gateway without a registry');
  check((await noticeText())==='The gateway is not answering. This page keeps checking.'&&await visit.locator('#connectFacts').isHidden()&&await noLoad(visit.locator('#deviceList .device').first()),'A silent gateway is not called reachable and shows no load');
  double.silent=false;await nextPoll();await reach('READY','gateway without a registry answers again');
  check(await visit.locator('#connectFacts').isVisible(),'It is called reachable again once it answers');
  double.enabled=true;double.local=undefined;await visit.locator('#refreshDevices').click();await visit.locator('.device.registered').waitFor();
  await endSession();await nextPoll();await accessEnded('Poll');
  const listings=double.listings;await visit.clock.runFor(31000);
  check(double.listings===listings,'The page stops asking until access is verified again');
  await visit.locator('#reauth').click();await settled('verified again');
  check(await visit.locator('.device.registered .device-status strong').innerText()==='Online','One click brings the devices back, without a page load');
  for(const [name,act] of [
    ['Open desktop',()=>visit.locator('#connect').click()],
    ['Return to the tab',()=>visit.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))],
    ['Add device',async()=>{await visit.locator('#addDevice').click();await visit.locator('#newDeviceLabel').fill('Studio Mac');await visit.locator('#createPairing').click();}]]){
    await visit.locator('#consent').check();await endSession();await act();await accessEnded(name);
    await visit.locator('#reauth').click();await settled('verified again after '+name);
  }
  pass('Ended session: every way to notice it says so, stops asking and recovers with one click; the agent is never blamed; a launcher without a registry names a silent gateway too');

  const reason=visit.locator('.device.registered .device-reason');
  double.listFails=true;await nextPoll();await reason.waitFor();
  check(await visit.locator('#status').innerText()==='READY'&&(await noticeText()).startsWith('Access verified'),'A gateway that answers with a failure is itself not in doubt');
  double.listFails=false;double.silent=true;await nextPoll();await reach('UNKNOWN','silent gateway');
  check(await reason.innerText()==='The state could not be checked. Trying again.'&&await visit.locator('#connect').isDisabled(),'A gateway that does not answer proves nothing about the agent');
  check((await noticeText()).startsWith('The gateway is not answering')&&await visit.locator('#reauth').isHidden(),'The silent gateway is named and nothing has to be clicked');
  // On a phone the routine line is only read out; this one has to be seen.
  const size=visit.viewportSize(),lineHeight=async()=>(await visit.locator('.access-notice').boundingBox()).height;
  await visit.setViewportSize({width:390,height:844});check(await lineHeight()>=16,'A phone shows that the gateway does not answer');
  double.silent=false;await nextPoll();await reach('READY','gateway answers again');
  check(await visit.locator('.device.registered .device-status strong').innerText()==='Online','The page recovers by itself once the gateway answers');
  check(await lineHeight()<=1,'A phone keeps the routine guidance out of the way');await visit.setViewportSize(size);
  double.silent=true;await nextPoll();await reach('UNKNOWN','gateway restarting');
  await endSession();double.silent=false;await visit.locator('#refreshDevices').click();await accessEnded('Refresh after a restart');
  await visit.locator('#reauth').click();await settled('verified again after a restart');
  await visit.route('**/api/clipboard-consent',route=>route.fulfill({status:502,contentType:'text/html',body:'<html>Bad gateway</html>'}));
  await visit.locator('#consent').check();await visit.locator('#connect').click();await reach('ERROR','open without an answer');
  check((await noticeText())==='The gateway is not answering. Try again in a moment.','Opening a desktop names the silent gateway, not the access');
  await visit.unroute('**/api/clipboard-consent');
  pass('Silent gateway: its state and the devices are Unknown with the honest reason, and the page recovers by itself; after a restart it says that access ended');

  await visit.route('**/api/**',route=>route.fulfill({status:302,headers:{location:'https://sign-in.invalid/'}}));
  await nextPoll();await reach('AUTH_REQUIRED','expired sign-in');
  check((await noticeText()).startsWith('Your Cloudflare Access sign-in has expired')&&await visit.locator('#deviceList .device').count()===0,'An expired sign-in in front of the gateway is named');
  check(followed===0,'The redirect to the sign-in is never followed by a page request');
  await visit.unroute('**/api/**');await Promise.all([visit.waitForEvent('load'),visit.locator('#reauth').click()]);await settled('page loaded again');
  check(await visit.locator('.device.registered .device-status strong').innerText()==='Online','The button loads the page, the only way to reach the sign-in');
  pass('Expired sign-in: named as such, the redirect is not followed and the button loads the page');

  // The gateway itself allows ten verifications a minute. Its refusal after that is no failed access.
  const shownState=()=>visit.evaluate(()=>document.getElementById('status').dataset.state);
  for(let left=11;left>0&&await shownState()!=='AUTH_REQUIRED';left--){await visit.reload();await visit.waitForFunction(()=>['READY','AUTH_REQUIRED'].includes(document.getElementById('status').dataset.state));}
  check((await noticeText()).startsWith('Too many attempts')&&await visit.locator('#reauth').isVisible(),'Too many verifications are named as such');
  pass('Too many verifications: the refusal of the gateway asks to wait, not to sign in again');

  check(errors.length===0,'Browser JavaScript errors: '+errors.join(';'));check(consoleErrors===0,'Unexpected console errors: '+consoleErrors);
  await writeArtifact('qa/implementation/registry-browser-results.json',JSON.stringify({status:'PASS',browser:browser.version(),build:JSON.parse(readFileSync('web/dist/build.json','utf8')).build,fixture:true,registryTestDouble:true,realMac:false,realAgent:false,results,errors,consoleErrors},null,2)+'\n');
  console.log(JSON.stringify({browser:browser.version(),passed:results.length,errors:errors.length}));
}catch(error){
  const shown=context.pages().at(-1);
  await shown.screenshot({path:'output/playwright/registry-browser-failure.png',fullPage:true}).catch(()=>{});
  console.error(JSON.stringify({failure:error.message,passed:results.map(result=>result.test),state:await shown.locator('#status').innerText().catch(()=>null),notice:await shown.locator('#notice').innerText().catch(()=>null),errors}));
  throw error;
}finally{await browser.close();}
