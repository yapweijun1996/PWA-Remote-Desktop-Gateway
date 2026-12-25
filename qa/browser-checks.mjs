import {release} from '../web/src/release.mjs';
import {openWorkspaceControls,endWorkspace} from './workspace-controls-helper.mjs';
/** Production UI against disposable signed-identity/Guacamole peers, never real-Mac evidence. */
import {createRequire} from 'node:module';import {writeArtifact} from '../scripts/atomic-artifact.mjs';import {readFile,writeFile,mkdir} from 'node:fs/promises';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.RDG_PLAYWRIGHT_MODULE??'playwright');
const url=process.env.RDG_FIXTURE_URL;if(!url?.startsWith('https://127.0.0.1:'))throw new Error('Loopback HTTPS fixture required');
const target=process.env.RDG_BROWSER_CHECK_TARGET??'ALL';if(!['ALL','OWNER_SETUP_UI'].includes(target))throw new Error('Unsupported browser check target');
const browser=await chromium.launch({headless:true,executablePath:process.env.RDG_TEST_CHROMIUM,args:['--ignore-certificate-errors']});
const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1440,height:1000}});
const page=await context.newPage(),results=[],errors=[];let unexpectedConsoleErrors=0,expectedOfflineErrors=0,expectedUiErrors=0,intentionalOffline=false;
context.on('page',p=>p.on('console',m=>{if(m.type()==='error' && !m.text().includes('status of 409')){if(intentionalOffline)expectedOfflineErrors++;else unexpectedConsoleErrors++;}}));
page.on('console',m=>{if(m.type()==='error' && !m.text().includes('status of 409')){if(intentionalOffline)expectedOfflineErrors++;else unexpectedConsoleErrors++;}});
page.on('pageerror',e=>errors.push(e.message));
const pass=(name,level='LOCAL_PROTOCOL_FIXTURE')=>results.push({test:name,status:'PASS',level});
const check=(condition,name)=>{if(!condition)throw new Error(name);};
async function waitState(p,value){try{await p.waitForFunction(value=>document.getElementById('status')?.textContent===value,value);}catch(e){console.error('WAITSTATE',value,'got',await p.evaluate(()=>document.getElementById('status')?.textContent+' | '+document.getElementById('notice')?.textContent));throw e;}}
async function connect(p){await p.getByLabel('I agree to control or view this shared desktop.').check();await p.getByRole('button',{name:'Open desktop',exact:true}).click();await waitState(p,'CONNECTED');}
async function checkBlockedDesktopUI(){
  // Only UI response fixtures change; bootstrap still uses the signed loopback gateway.
  const blockedContext=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:'block'});
  let deviceResponses=0,diagnosticResponses=0,connectIntents=0,clipboardEnabledCalls=0,webSockets=0;
  const blockedPage=await blockedContext.newPage();
  blockedPage.on('pageerror',e=>errors.push(e.message));
  blockedPage.on('console',m=>{if(m.type()==='error')unexpectedConsoleErrors++;});
  blockedPage.on('websocket',()=>webSockets++);
  try{
    await blockedContext.route('**/api/devices',async route=>{
      const response=await route.fetch(),devices=await response.json();
      check(response.status()===200&&Array.isArray(devices)&&devices.some(d=>d.kind==='local'),'Signed device fixture response');
      deviceResponses++;
      await route.fulfill({response,json:devices.map(d=>d.kind==='local'?{...d,desktopEnabled:false,status:'BLOCKED',desktopPolicy:'BLOCKED'}:d)});
    });
    await blockedContext.route('**/api/diagnostics',async route=>{
      const response=await route.fetch(),diagnostics=await response.json();
      check(response.status()===200&&typeof diagnostics.nodeId==='string','Signed diagnostics fixture response');
      diagnosticResponses++;
      await route.fulfill({response,json:{...diagnostics,desktopEnabled:false,desktopPolicy:'BLOCKED',keysyms:{}}});
    });
    // Never forward a forbidden UI action into the fixture's FULL desktop backend.
    await blockedContext.route('**/api/connect-intents',async route=>{
      connectIntents++;
      await route.fulfill({status:503,json:{code:'DESKTOP_BLOCKED_BY_POLICY'}});
    });
    await blockedContext.route('**/api/clipboard-consent',async route=>{
      if(route.request().postDataJSON()?.enabled===true)clipboardEnabledCalls++;
      await route.fulfill({status:503,json:{code:'DESKTOP_BLOCKED_BY_POLICY'}});
    });
    await blockedPage.goto(url);await waitState(blockedPage,'BLOCKED');
    const row=blockedPage.locator('#deviceList .device',{has:blockedPage.locator('.device-choice')}),choice=row.locator('.device-choice');
    check(await row.locator('.device-status strong').innerText()==='Blocked','Visible BLOCKED device state');
    check(await blockedPage.getByText('Cloudflare Access login and gateway status are available. Remote viewing, input and clipboard are disabled.',{exact:true}).isVisible(),'Truthful BLOCKED capability explanation');
    check(await choice.isDisabled(),'BLOCKED device cannot be chosen');
    // A forced DOM choice must also preserve the disabled-device boundary.
    await choice.evaluate(input=>{input.disabled=false;input.click();input.dispatchEvent(new Event('change',{bubbles:true}));});
    check(!await choice.isChecked()&&await blockedPage.locator('#deviceList .device.selected').count()===0,'BLOCKED device stays unchosen after a forced choice');
    await blockedPage.evaluate(()=>{
      document.getElementById('consent').checked=true;
      document.getElementById('clipboardConsent').checked=true;
      document.getElementById('connect').click();
    });
    check(!await blockedPage.locator('#prepare').isVisible(),'BLOCKED connection settings remain hidden');
    check(!await blockedPage.locator('#workspace').isVisible(),'BLOCKED remote workspace remains hidden');
    check(!await blockedPage.locator('#clipboardDialog').isVisible(),'BLOCKED clipboard remains hidden');
    check(await blockedPage.locator('#surface canvas').count()===0,'BLOCKED creates no remote display canvas');
    await blockedPage.getByRole('button',{name:'Diagnostics & session history',exact:true}).click();
    await blockedPage.waitForFunction(()=>{try{return JSON.parse(document.getElementById('diagnostics').textContent).desktopPolicy==='BLOCKED';}catch{return false;}});
    const diagnostics=JSON.parse(await blockedPage.locator('#diagnostics').innerText());
    check(diagnostics.desktopEnabled===false&&Object.keys(diagnostics.keysyms).length===0,'BLOCKED diagnostics expose no calibrated keysyms');
    await blockedPage.waitForLoadState('networkidle');
    check(deviceResponses===1&&diagnosticResponses===2,'BLOCKED fixture routes exercised at bootstrap and diagnostics');
    check(connectIntents===0&&clipboardEnabledCalls===0&&webSockets===0,'BLOCKED sends no desktop intent, enabled clipboard or WebSocket');
    check(await blockedPage.locator('#status').innerText()==='BLOCKED','BLOCKED state survives diagnostics interaction');
    pass('BLOCKED policy disables desktop preparation, display, connect intents and clipboard while diagnostics remain available','LOCAL_UI_ROUTE_FIXTURE');
  }finally{await blockedContext.close();}
}
async function checkMobileWorkspace(){
  const mobileContext=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:'block',viewport:{width:393,height:659},isMobile:true,hasTouch:true,deviceScaleFactor:3,
    userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'});
  const p=await mobileContext.newPage();
  p.on('pageerror',error=>errors.push(error.message));
  p.on('console',message=>{if(message.type()==='error')unexpectedConsoleErrors++;});
  await p.addInitScript(()=>{
    window.fixtureInputCounts={mouse:0,key:0};
    const send=WebSocket.prototype.send;
    WebSocket.prototype.send=function(data){
      if(typeof data==='string'&&globalThis.Guacamole?.Parser){
        const parser=new Guacamole.Parser();
        parser.oninstruction=opcode=>{if(Object.hasOwn(window.fixtureInputCounts,opcode))window.fixtureInputCounts[opcode]++;};
        parser.receive(data);
      }
      return send.call(this,data);
    };
  });
  const counts=()=>p.evaluate(()=>({...window.fixtureInputCounts}));
  const geometry=()=>p.evaluate(()=>{
    const surface=document.getElementById('surface').getBoundingClientRect(),display=document.querySelector('.capture > div').getBoundingClientRect();
    return {x:display.x,y:display.y,width:display.width,height:display.height,cx:surface.x+surface.width/2,cy:surface.y+surface.height/2,scroll:document.documentElement.scrollHeight,viewport:innerHeight};
  });
  const centered=g=>Math.abs(g.x+g.width/2-g.cx)<1&&Math.abs(g.y+g.height/2-g.cy)<1;
  const cdp=await mobileContext.newCDPSession(p);
  const touch=(type,points)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points.map(([x,y,id])=>({x,y,id,radiusX:4,radiusY:4,force:1}))});
  try{
    await p.goto(url);await waitState(p,'READY');
    const launcher=await p.evaluate(()=>{
      const connect=document.getElementById('connect').getBoundingClientRect(),consent=document.getElementById('consent').getBoundingClientRect(),card=document.querySelector('.device').getBoundingClientRect();
      return {height:document.documentElement.scrollHeight,viewport:innerHeight,connectBottom:connect.bottom,consentBottom:consent.bottom,cardBottom:card.bottom,collapsed:!document.getElementById('connectionSettings').open};
    });
    check(launcher.collapsed&&launcher.height<=launcher.viewport*1.3,'Mobile collapsed launcher height target');
    check(launcher.connectBottom<=launcher.viewport&&launcher.consentBottom<=launcher.viewport&&launcher.cardBottom<=launcher.viewport,'Mobile device, consent and Open desktop on first screen');
    await p.screenshot({path:'output/playwright/production-mobile-launcher-393.png',fullPage:true});
    results.push({test:'Mobile launcher first-screen controls and <=1.3 viewport height',status:'PASS',level:'LOCAL_UI_ROUTE_FIXTURE',measurements:launcher});
    await connect(p);await p.locator('.capture').focus();
    await p.waitForFunction(()=>document.querySelector('.capture > div')?.getBoundingClientRect().width>0);
    let g=await geometry();check(centered(g)&&g.scroll<=g.viewport+1,'Mobile remote display centered without page scroll');
    await p.screenshot({path:'output/playwright/production-mobile-centered-393.png'});
    pass('393x659 mobile touch workspace centers the actual Guacamole display');
    await p.waitForTimeout(100);
    const before=await counts(),fitWidth=g.width;
    await touch('touchStart',[[150,320,1],[240,320,2]]);
    await touch('touchMove',[[100,320,1],[290,320,2]]);
    await touch('touchMove',[[60,320,1],[330,320,2]]);
    await touch('touchEnd',[]);
    await p.waitForTimeout(150);
    g=await geometry();const after=await counts();
    check(g.width>fitWidth*1.5&&g.width<=fitWidth*4+.5,'CDP pinch changes local zoom within bounds');
    check(after.mouse===before.mouse&&after.key===before.key,'Pinch sends no pointer or key instructions');
    const panStart=await geometry(),beforePan=await counts();
    await touch('touchStart',[[140,300,1],[240,300,2]]);
    await touch('touchMove',[[100,270,1],[200,270,2]]);
    await touch('touchEnd',[]);await p.waitForTimeout(150);
    const panEnd=await geometry(),afterPan=await counts();
    check(Math.abs(panStart.x-panEnd.x)>5||Math.abs(panStart.y-panEnd.y)>5,'Zoomed two-finger drag pans local display');
    check(afterPan.mouse===beforePan.mouse&&afterPan.key===beforePan.key,'Local pan sends no remote input');
    pass('CDP real touch pinch and zoomed pan change the view without remote instructions');
    await openWorkspaceControls(p);
    check((await p.locator('#inputStatus').innerText()).includes('paused'),'Mobile sheet pauses input');
    const sheet=await p.locator('#workspaceMenu').boundingBox();check(sheet.width>=390&&sheet.y>0,'Mobile controls use bottom sheet');
    check(await p.locator('#fullscreen').isHidden(),'iPhone-identified fixture hides fullscreen even when Chromium provides the API');
    await p.locator('#fitBtn').click();
    await p.waitForFunction(()=>document.activeElement?.classList.contains('capture'));
    check((await p.locator('#inputStatus').innerText()).includes('active'),'Closing mobile sheet automatically resumes input');
    check(centered(await geometry())&&Math.abs((await geometry()).width-fitWidth)<1,'Fit resets zoom and center');
    await openWorkspaceControls(p);await p.locator('#closeWorkspacePanel').click();
    await p.waitForFunction(()=>document.activeElement?.classList.contains('capture'));
    check((await p.locator('#inputStatus').innerText()).includes('active'),'Close button resumes without a desktop tap');
    pass('Mobile bottom sheet pauses on open and resumes on close; Fit resets the local view');
    await openWorkspaceControls(p);await p.locator('#touchModeBtn').click();
    check(await p.evaluate(()=>localStorage.getItem('rdg:touch-mode'))==='touch','Touch mode preference persists');
    await p.locator('#keyboardBtn').click();
    await p.waitForFunction(()=>document.activeElement?.id==='softKeyboard');
    check(await p.locator('#softKeys').isVisible(),'Keyboard action focuses off-screen textarea and exposes extra keys');
    const softKeyRow=await p.locator('#softKeys').evaluate(row=>{
      const keys=[...row.querySelectorAll('button')].map(button=>{
        const rect=button.getBoundingClientRect();return {top:rect.top,height:rect.height};
      });
      return {keys,clientWidth:row.clientWidth,scrollWidth:row.scrollWidth,overflowX:getComputedStyle(row).overflowX};
    });
    check(softKeyRow.keys.length===9&&softKeyRow.keys.every(key=>key.height>=40&&Math.abs(key.top-softKeyRow.keys[0].top)<1)
      &&(softKeyRow.scrollWidth<=softKeyRow.clientWidth+1||['auto','scroll'].includes(softKeyRow.overflowX)),
      '393x659 extra keys stay on one row, scrolling horizontally if needed, with >=40px tap height');
    results.push({test:'393x659 extra keys stay on one row or scroll horizontally with >=40px tap height',status:'PASS',level:'LOCAL_UI_ROUTE_FIXTURE',measurements:softKeyRow});
    await p.evaluate(()=>{
      Object.defineProperty(visualViewport,'height',{configurable:true,value:459});
      visualViewport.dispatchEvent(new Event('resize'));
    });
    const keyboardLayout=await p.evaluate(()=>{
      const desktop=document.getElementById('workspace').getBoundingClientRect(),keys=document.getElementById('softKeys').getBoundingClientRect();
      return {bottom:desktop.bottom,row:keys.height,focused:document.activeElement?.id};
    });
    check(keyboardLayout.bottom<=459-keyboardLayout.row+1&&keyboardLayout.focused==='softKeyboard','visualViewport shrink keeps desktop above keyboard and extra keys without losing ownership');
    await p.evaluate(()=>{delete visualViewport.height;visualViewport.dispatchEvent(new Event('resize'));});
    const beforeText=await counts();
    await p.evaluate(()=>{
      const sink=document.getElementById('softKeyboard');
      sink.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Unidentified',keyCode:229}));
      sink.dispatchEvent(new InputEvent('beforeinput',{bubbles:true,cancelable:true,inputType:'insertText',data:'a'}));
      sink.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:'a'}));
    });
    check((await counts()).key===beforeText.key+2,'229/Unidentified soft input sends one Latin-1 press/release');
    check(await p.locator('#softKeyboard').inputValue()==='','Soft keyboard sink retains no text');
    await p.evaluate(()=>document.getElementById('softKeyboard').dispatchEvent(new InputEvent('beforeinput',{bubbles:true,cancelable:true,inputType:'insertText',data:'你'})));
    check((await counts()).key===beforeText.key+2&&await p.locator('#keyboardNotice').isVisible(),'Unverified Unicode blocked with visible Text/Clipboard notice');
    const beforeLatch=await counts();
    await p.locator('[data-soft-key="ControlLeft"]').click();
    await p.evaluate(()=>document.getElementById('softKeyboard').dispatchEvent(new InputEvent('beforeinput',{bubbles:true,cancelable:true,inputType:'insertText',data:'c'})));
    check((await counts()).key===beforeLatch.key+4&&await p.locator('[data-soft-key="ControlLeft"]').getAttribute('aria-pressed')==='false','Extra Ctrl is a one-shot latch through existing key path');
    await p.screenshot({path:'output/playwright/production-mobile-keyboard-393.png'});
    pass('Mobile Keyboard button owns focused textarea; 229 text is deduplicated and Unicode refused visibly');
    await openWorkspaceControls(p);await p.locator('#closeWorkspacePanel').click();
    await p.setViewportSize({width:659,height:393});
    await openWorkspaceControls(p);await p.locator('#fitBtn').click();
    check(centered(await geometry()),'Mobile landscape display centered');
    check(await p.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+1),'Mobile landscape no page scrolling');
    await p.screenshot({path:'output/playwright/production-mobile-landscape.png'});
    pass('Touch-enabled mobile landscape keeps display centered and page contained');
    await endWorkspace(p);await waitState(p,'READY');
    await p.reload();await waitState(p,'READY');await connect(p);await openWorkspaceControls(p);
    check(await p.locator('#touchModeBtn').innerText()==='Touch','Touch mode restored after reload');
    await endWorkspace(p);await waitState(p,'READY');
    pass('Input mode persists across reload and fresh connection');
  }finally{await cdp.detach();await mobileContext.close();}
}
async function checkOwnerSetupUI(){
  // These routes prove UI behavior only: no credential store, trusted-cookie crypto or real VNC.
  const uiContext=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:'block',viewport:{width:390,height:850}});
  const uiPage=await uiContext.newPage();uiPage.setDefaultTimeout(10000);
  const fixturePassword='FIXTURE_ONLY_VNC_PASSWORD';
  const currentId='fixture-current-device',otherId='fixture-other-device';
  let configured=false,credentialMode='INVALID_CREDENTIAL',credentialRequests=0,credentialShapeValid=true,credentialCsrfPresent=true;
  let intentionalResponseError=false,revokeFails=true,loginNavigations=0;
  let bootstrapRequests=0,expireSessionOnce=false,freshBootstrapIssued=false,freshCsrfUsed=true,desktopCleanupCalls=0,connectIntents=0,webSockets=0;
  const freshFixtureCsrf='F'.repeat(43),logoutFixtureCsrf='L'.repeat(43);
  let logoutMode='UNUSED',logoutBootstrapIssued=false,logoutFreshCsrfUsed=false;
  const logoutEvents=[];
  let trustedDevices=[{id:currentId,createdAt:'2026-10-03T00:00:00Z',expiresAt:'2027-10-03T00:00:00Z',current:true},{id:otherId,createdAt:'2026-10-03T00:00:00Z',expiresAt:'2027-10-03T00:00:00Z',current:false}];
  const revokedIds=[];
  let notifyCredentialSubmit,releaseCredentialResponse;
  const credentialSubmitted=new Promise(resolve=>{notifyCredentialSubmit=resolve;});
  const credentialRelease=new Promise(resolve=>{releaseCredentialResponse=resolve;});
  const flags=()=>({credentialSetupEnabled:true,credentialConfigured:configured,desktopEnabled:configured,desktopPolicy:'OWNER_SETUP',keyboardCalibration:'UNVERIFIED_TEST_PROFILE'});
  uiPage.on('pageerror',e=>errors.push(e.message));
  uiPage.on('websocket',()=>webSockets++);
  uiPage.on('console',message=>{if(message.type()==='error'){if(intentionalResponseError)expectedUiErrors++;else unexpectedConsoleErrors++;}});
  const noPasswordStorage=()=>uiPage.evaluate(()=>[localStorage,sessionStorage].every(storage=>storage.length===0));
  try{
    await uiContext.route('**/api/session/bootstrap',async route=>{
      const response=await route.fetch(),session=await response.json();
      check(response.status()===200&&typeof session.csrfToken==='string','OWNER_SETUP signed bootstrap fixture');
      bootstrapRequests++;if(logoutBootstrapIssued)logoutEvents.push('BOOTSTRAP');
      // A declared UI-only token makes fresh application-state use observable without retaining a real token.
      await route.fulfill({response,json:logoutBootstrapIssued?{...session,csrfToken:logoutFixtureCsrf}:freshBootstrapIssued?{...session,csrfToken:freshFixtureCsrf}:session});
    });
    await uiContext.route('**/api/session',async route=>{
      if(expireSessionOnce&&route.request().method()==='GET'){expireSessionOnce=false;await route.fulfill({status:401,json:{code:'SESSION_EXPIRED'}});return;}
      if(route.request().method()==='DELETE'){
        if(logoutMode==='FAIL'){await route.fulfill({status:503,json:{code:'FIXTURE_UNSAFE_ERROR',message:'FIXTURE_DETAIL_MUST_NOT_BE_RENDERED'}});return;}
        if(logoutMode==='EXPIRE'){logoutEvents.push('DELETE_EXPIRED');logoutMode='RETRY';logoutBootstrapIssued=true;await route.fulfill({status:401,json:{code:'SESSION_EXPIRED'}});return;}
        if(logoutMode==='RETRY'){logoutEvents.push('DELETE_SUCCESS');logoutFreshCsrfUsed=route.request().headers()['x-rdg-csrf']===logoutFixtureCsrf;await route.fulfill({status:204});return;}
      }
      await route.continue();
    });
    await uiContext.route('**/api/desktop-session',async route=>{
      check(route.request().method()==='DELETE','UI fixture only performs desktop cleanup');desktopCleanupCalls++;await route.fulfill({status:204});
    });
    await uiContext.route('**/api/connect-intents',async route=>{
      connectIntents++;await route.fulfill({status:503,json:{code:'FIXTURE_CONNECT_REFUSED'}});
    });
    await uiContext.route('**/api/devices',async route=>{
      const response=await route.fetch(),devices=await response.json();
      check(response.status()===200&&Array.isArray(devices)&&devices.some(item=>item.kind==='local'),'OWNER_SETUP signed device fixture');
      await route.fulfill({response,json:devices.map(item=>item.kind==='local'?{...item,...flags(),status:configured?'GATEWAY_REACHABLE':'BLOCKED'}:item)});
    });
    await uiContext.route('**/api/diagnostics',async route=>{
      const response=await route.fetch(),diagnostics=await response.json();
      check(response.status()===200&&typeof diagnostics.nodeId==='string','OWNER_SETUP signed diagnostics fixture');
      await route.fulfill({response,json:{...diagnostics,...flags(),trustedDevicesEnabled:true}});
    });
    await uiContext.route('**/api/desktop/credential',async route=>{
      credentialRequests++;
      const request=route.request(),body=request.postDataJSON();
      credentialShapeValid&&=request.method()==='POST'&&Object.keys(body??{}).length===1&&body.password===fixturePassword;
      credentialCsrfPresent&&=typeof request.headers()['x-rdg-csrf']==='string';
      if(credentialMode==='DELAYED_SUCCESS'){
        notifyCredentialSubmit();await credentialRelease;configured=true;
        await route.fulfill({status:200,json:flags()});return;
      }
      const status=credentialMode==='INVALID_CREDENTIAL'?400:credentialMode==='CONTROL_BUSY'?409:503;
      await route.fulfill({status,json:{code:credentialMode,message:'FIXTURE_DETAIL_MUST_NOT_BE_RENDERED'}});
    });
    await uiContext.route('**/api/trusted-devices',route=>route.fulfill({status:200,json:{devices:trustedDevices}}));
    await uiContext.route('**/api/trusted-devices/*',async route=>{
      const id=new URL(route.request().url()).pathname.split('/').at(-1);
      check(route.request().method()==='DELETE'&&[currentId,otherId].includes(id),'Trusted fixture DELETE target');
      freshCsrfUsed&&=route.request().headers()['x-rdg-csrf']===freshFixtureCsrf;
      if(revokeFails){await route.fulfill({status:503,json:{code:'FIXTURE_UNSAFE_ERROR',message:'FIXTURE_DETAIL_MUST_NOT_BE_RENDERED'}});return;}
      revokedIds.push(id);trustedDevices=trustedDevices.filter(device=>device.id!==id);await route.fulfill({status:204});
    });
    await uiContext.route('**/login',async route=>{
      loginNavigations++;await route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><html lang="en"><title>UI fixture sign-in</title><h1>UI fixture sign-in</h1></html>'});
    });
    await uiPage.goto(url);await waitState(uiPage,'CREDENTIAL_REQUIRED');await uiPage.waitForLoadState('networkidle');
    const password=uiPage.getByLabel('Screen Sharing VNC password',{exact:true});
    check(await password.isVisible()&&await uiPage.locator('.device-choice').isDisabled()&&await uiPage.locator('.device-status strong').innerText()==='Password needed','Missing credential shows password form and keeps the device unavailable');
    check(await password.getAttribute('autocomplete')==='off'&&await uiPage.locator('#credentialForm').getAttribute('autocomplete')==='off','Password form disables autofill persistence');
    await password.fill(fixturePassword);await uiPage.evaluate(()=>window.dispatchEvent(new Event('blur')));
    check(await password.inputValue()==='','Window blur clears unsaved password');
    await password.fill(fixturePassword);await uiPage.evaluate(()=>{
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      try{document.dispatchEvent(new Event('visibilitychange'));}finally{delete document.hidden;}
    });
    check(await password.inputValue()===''&&await noPasswordStorage(),'Hidden-page event clears password without browser storage');
    pass('OWNER_SETUP missing-credential form clears on blur and hide without browser password storage','LOCAL_UI_ROUTE_FIXTURE');
    const failures=[['INVALID_CREDENTIAL','Enter a valid Screen Sharing VNC password.'],['CONTROL_BUSY','End the active desktop session before changing its password.'],['CREDENTIAL_STORE_UNAVAILABLE','The desktop password could not be saved. Try again.'],['FIXTURE_UNKNOWN_FAILURE','The desktop password could not be saved. Verify access and try again.']];
    for(const [code,message] of failures){
      credentialMode=code;intentionalResponseError=true;await password.fill(fixturePassword);
      await uiPage.getByRole('button',{name:'Save desktop password',exact:true}).click();
      await uiPage.waitForFunction(value=>document.getElementById('credentialStatus').textContent===value,message);
      await uiPage.waitForLoadState('networkidle');intentionalResponseError=false;
      check(await password.inputValue()===''&&await noPasswordStorage(),'Credential rejection clears password and avoids storage');
      check(!(await uiPage.locator('body').innerText()).includes('FIXTURE_DETAIL_MUST_NOT_BE_RENDERED'),'Credential server detail never rendered');
    }
    pass('OWNER_SETUP maps credential failures to fixed messages without echoing password or server detail','LOCAL_UI_ROUTE_FIXTURE');
    credentialMode='DELAYED_SUCCESS';await password.fill(fixturePassword);
    await uiPage.getByRole('button',{name:'Save desktop password',exact:true}).click();
    let submitDeadline;
    try{await Promise.race([credentialSubmitted,new Promise((_,reject)=>{submitDeadline=setTimeout(()=>reject(new Error('Fixture credential submit timeout')),10000);})]);}finally{clearTimeout(submitDeadline);}
    check(await password.inputValue()===''&&await uiPage.getByRole('button',{name:'Save desktop password',exact:true}).isDisabled(),'Password cleared before credential response is released');
    check(await noPasswordStorage()&&credentialRequests===5&&credentialShapeValid&&credentialCsrfPresent,'UI credential requests keep expected JSON and CSRF shape without password storage');
    releaseCredentialResponse();await waitState(uiPage,'READY');
    if(!await uiPage.locator('#connectionSettings').evaluate(node=>node.open))await uiPage.locator('#connectionSettings > summary').click();
    check(!await uiPage.locator('#credentialSetup').isVisible()&&await uiPage.locator('#prepare').isVisible(),'Configured OWNER_SETUP directly displays connection settings');
    check(await uiPage.locator('.device-choice').isChecked()&&!await uiPage.locator('#profile').isDisabled(),'Configured desktop is chosen and its settings are enabled');
    check(await uiPage.locator('#mode option').evaluateAll(options=>options.map(option=>option.value).join(','))==='control,view','Control and view options available together');
    check(await uiPage.getByLabel('Share plain-text clipboard (up to 16 KiB).').isVisible()&&!await uiPage.getByLabel('I agree to control or view this shared desktop.').isChecked(),'Clipboard available while shared-desktop consent remains explicit');
    check((await uiPage.locator('#profileHelp').textContent()).includes('Standard profile — shortcuts awaiting your test.'),'Unverified standard keyboard profile remains truthful');
    check(!await uiPage.locator('#workspace').isVisible()&&await uiPage.locator('#surface canvas').count()===0,'Saving a password does not auto-connect');
    await uiPage.locator('.device-menu > summary').click();
    await uiPage.getByRole('button',{name:'Change desktop password',exact:true}).click();
    check(await password.isVisible()&&await password.inputValue()==='','Change-password form starts empty');
    check(await uiPage.locator('#credentialDevice').innerText()===await uiPage.locator('.device h3').innerText(),'Password form names the computer it belongs to');
    await uiPage.getByRole('button',{name:'Cancel',exact:true}).click();
    check(!await password.isVisible()&&!await uiPage.locator('.device-menu').evaluate(node=>node.open),'Cancel closes the password form and its menu');
    pass('OWNER_SETUP credential success opens control, view and explicit clipboard settings without auto-connecting','LOCAL_UI_ROUTE_FIXTURE');
    const bootstrapBeforeExpiry=bootstrapRequests;
    expireSessionOnce=true;freshBootstrapIssued=true;intentionalResponseError=true;
    await uiPage.evaluate(()=>{
      Object.defineProperty(document,'hidden',{configurable:true,value:false});
      try{document.dispatchEvent(new Event('visibilitychange'));}finally{delete document.hidden;}
    });
    await waitState(uiPage,'REAUTH_REQUIRED');await uiPage.waitForLoadState('networkidle');intentionalResponseError=false;
    check(!expireSessionOnce&&desktopCleanupCalls===0&&await uiPage.locator('#reauth').isVisible(),'Expiry without a tab-owned intent stops locally without ending another tab and offers retry');
    check((await uiPage.locator('#notice').innerText()).startsWith('Your access has ended'),'Expiry is explained in words, not with a status code');
    await uiPage.locator('#reauth').click();await waitState(uiPage,'READY');await uiPage.waitForLoadState('networkidle');
    check(bootstrapRequests===bootstrapBeforeExpiry+1&&loginNavigations===0&&uiPage.url()===new URL('/',url).href,'Still-trusted UI uses a fresh application bootstrap without returning to login');
    check(await uiPage.locator('#prepare').isVisible()&&!await uiPage.locator('#profile').isDisabled(),'Fresh application session restores owner desktop preparation');
    check(!await uiPage.locator('#workspace').isVisible()&&await uiPage.locator('#surface canvas').count()===0&&connectIntents===0&&webSockets===0,'Expired desktop is never automatically reconnected');
    pass('OWNER_SETUP short session expiry bootstraps again with valid trust without login or automatic desktop reconnect','LOCAL_UI_ROUTE_FIXTURE');
    await uiPage.getByRole('button',{name:'Trusted devices',exact:true}).click();
    await uiPage.waitForFunction(()=>document.querySelectorAll('#trustedDevicesList li').length===2);
    const list=uiPage.locator('#trustedDevicesList');
    check((await list.innerText()).includes(currentId+' · This browser')&&(await list.innerText()).includes(otherId)&&(await list.innerText()).includes('Expires')&&!(await list.innerText()).includes('Unavailable'),'Trusted list displays fixture opaque IDs, current browser and expiry');
    intentionalResponseError=true;await uiPage.getByRole('button',{name:'Revoke trusted device '+otherId,exact:true}).click();
    await uiPage.waitForFunction(()=>document.getElementById('trustedDevicesStatus').textContent==='The trusted device could not be revoked. Verify access and try again.');
    await uiPage.waitForLoadState('networkidle');intentionalResponseError=false;
    check(!(await uiPage.locator('body').innerText()).includes('FIXTURE_UNSAFE_ERROR')&&!(await uiPage.locator('body').innerText()).includes('FIXTURE_DETAIL_MUST_NOT_BE_RENDERED'),'Trusted revocation failure uses fixed error only');
    revokeFails=false;await uiPage.getByRole('button',{name:'Revoke trusted device '+otherId,exact:true}).click();
    await uiPage.waitForFunction(()=>document.querySelectorAll('#trustedDevicesList li').length===1);
    check(loginNavigations===0&&revokedIds.length===1&&revokedIds[0]===otherId,'Revoking another fixture browser keeps this UI active');
    await uiPage.getByRole('button',{name:'Revoke trusted device '+currentId,exact:true}).click();
    await uiPage.waitForURL(new URL('/login',url).href);
    check(freshCsrfUsed,'Trusted fixture mutations consume the refreshed application token');
    check(loginNavigations===1&&revokedIds.length===2&&revokedIds[1]===currentId&&await uiPage.getByRole('heading',{name:'UI fixture sign-in',exact:true}).isVisible(),'Current fixture revocation navigates to fixed login path');
    pass('Trusted-device UI lists expiry/current metadata, maps failures and returns current revocation to login','LOCAL_UI_ROUTE_FIXTURE');
    await uiPage.goto(url);await waitState(uiPage,'READY');await uiPage.waitForLoadState('networkidle');
    const bootstrapBeforeLogout=bootstrapRequests;logoutMode='FAIL';intentionalResponseError=true;
    await uiPage.locator('#logout').click();await waitState(uiPage,'REAUTH_REQUIRED');await uiPage.waitForLoadState('networkidle');intentionalResponseError=false;
    check(await uiPage.locator('#notice').innerText()==='Sign out could not be confirmed. Verify access and try again.','Unconfirmed signout uses a fixed honest message');
    check(loginNavigations===1&&uiPage.url()===new URL('/',url).href&&bootstrapRequests===bootstrapBeforeLogout,'Generic signout failure does not redirect or claim revocation');
    check(!(await uiPage.locator('body').innerText()).includes('FIXTURE_UNSAFE_ERROR')&&!(await uiPage.locator('body').innerText()).includes('FIXTURE_DETAIL_MUST_NOT_BE_RENDERED'),'Signout failure never renders server details');
    logoutMode='EXPIRE';intentionalResponseError=true;await uiPage.locator('#logout').click();
    await uiPage.waitForURL(new URL('/login',url).href);await uiPage.waitForLoadState('networkidle');intentionalResponseError=false;
    check(logoutEvents.join(',')==='DELETE_EXPIRED,BOOTSTRAP,DELETE_SUCCESS'&&logoutFreshCsrfUsed&&bootstrapRequests===bootstrapBeforeLogout+1,'Expired signout obtains fresh application CSRF and retries revocation before navigation');
    check(loginNavigations===2&&await uiPage.getByRole('heading',{name:'UI fixture sign-in',exact:true}).isVisible(),'Confirmed signout returns to the fixed enrollment path');
    pass('Trusted signout keeps generic failures visible and refreshes an expired application before successful revocation and login','LOCAL_UI_ROUTE_FIXTURE');
  }finally{releaseCredentialResponse();await uiContext.close();}
}
if(target==='OWNER_SETUP_UI'){
  try{
    await checkOwnerSetupUI();check(errors.length===0&&unexpectedConsoleErrors===0,'OWNER_SETUP fixture browser errors');
    console.log(JSON.stringify({status:'PASS',scope:'LOCAL_UI_ROUTE_FIXTURE',browser:browser.version(),fixture:true,realMac:false,realAccess:false,credentialStoreTested:false,trustedCryptoTested:false,results,errors:errors.length,unexpectedConsoleErrors,expectedUiErrors}));
  }catch{
    console.error(JSON.stringify({status:'FAIL',scope:'LOCAL_UI_ROUTE_FIXTURE',reason:'OWNER_SETUP_UI_CHECK_FAILED',results,errors:errors.length,unexpectedConsoleErrors,expectedUiErrors}));process.exitCode=1;
  }finally{await browser.close();}
}else{
await mkdir('output/playwright',{recursive:true});
const workerPath='web/dist/sw.js',originalWorker=await readFile(workerPath,'utf8');
try{
  await checkBlockedDesktopUI();
  await checkOwnerSetupUI();
  // Bootstrap-heavy UI fixtures and mobile reload checks share one identity: preserve the server's 10/minute limit.
  await new Promise(resolve=>setTimeout(resolve,61000));
  await checkMobileWorkspace();
  await page.goto(url);await waitState(page,'READY');await page.waitForFunction(()=>navigator.serviceWorker.controller);
  check(await page.locator('.device.selected .device-status strong').innerText()==='Not tested'&&(await page.locator('#connectFacts').innerText()).startsWith('Gateway reachable — desktop not tested'),'Truthful readiness: gateway reachable, desktop not tested');
  check(!await page.locator('#updateBanner').isVisible(),'Initial install must not produce update prompt');pass('Signed bootstrap, truthful readiness and clean first worker activation');
  await page.screenshot({path:'output/playwright/production-fixture-desktop.png',fullPage:true});
  await connect(page);for(const viewport of [{width:390,height:850},{width:850,height:390},{width:862,height:844},{width:1440,height:1000}]){await page.setViewportSize(viewport);check(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+1),'Workspace fits viewport');check(await page.locator('#moreBtn').isVisible(),'Visible controls entry');}pass('Workspace fits mobile portrait/landscape and desktop without page overflow');await page.locator('.capture').focus();await page.keyboard.down('Control');
  await page.locator('#moreBtn').focus();check((await page.locator('#inputStatus').innerText()).includes('paused'),'Held Control is released when focus leaves the remote surface');await page.keyboard.up('Control');
  await openWorkspaceControls(page);await page.getByRole('button',{name:'Release all',exact:true}).click();
  check((await page.locator('#inputStatus').innerText()).includes('paused'),'Focus release');pass('Official Guacamole display and browser focus-loss input pause');
  const second=await context.newPage();await second.goto(url);await waitState(second,'READY');
  check(await page.locator('#workspace').isVisible(),'Second tab preserves desktop');pass('Second tab bootstrap preserves existing shared node session');
  await writeFile(workerPath,originalWorker.replace(JSON.stringify(release.version),JSON.stringify(release.version+'-fixture'))+'\n/* Disposable browser update exercise. */\n');
  await second.evaluate(async()=>{const r=await navigator.serviceWorker.getRegistration();await r.update();});
  await second.waitForFunction(async()=>Boolean((await navigator.serviceWorker.getRegistration())?.waiting));await second.waitForFunction(version=>document.getElementById('updateVersion').textContent.includes(version),release.version+'-fixture');check((await second.locator('#versionBtn').innerText()).includes(release.version+'-fixture')&&await second.locator('#versionBtn').getAttribute('data-state')==='available','Top-bar version button shows the actual target version of the waiting worker');
  await second.screenshot({path:'output/playwright/version-button-available.png'});
  // Visual artifact only: the real loader is covered by the update step below.
  await second.evaluate(()=>{document.getElementById('loader').hidden=false;});await second.screenshot({path:'output/playwright/update-loader.png'});await second.evaluate(()=>{document.getElementById('loader').hidden=true;});
  await second.locator('#versionBtn').click();await second.waitForFunction(()=>document.getElementById('updateBanner').dataset.state==='UPDATE_DEFERRED');check(await second.locator('#loader').isHidden(),'A deferred update never shows the full-screen loader');check((await second.locator('#versionBtn').innerText()).length>0&&await second.locator('#versionBtn').getAttribute('data-state')==='warn','Deferred update is shown on the version button');
  check(await page.locator('#workspace').isVisible(),'Active tab must remain connected');
  const safe=await second.evaluate(async()=>{const b=await fetch('/api/session/bootstrap',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());const r=await fetch('/api/update-boundary',{method:'POST',headers:{'Content-Type':'application/json','X-RDG-CSRF':b.csrfToken},body:'{}'});return r.status;});
  check(safe===409,'Server reservation rejects suspended/other desktop');pass('Waiting-worker update defers for another tab and authoritative server lease');
  await endWorkspace(page);await waitState(page,'READY');
  check(await page.locator('#surface canvas').count()===0,'Display cleared on disconnect');pass('Disconnect clears display and clipboard state');
  // The loader is on screen only briefly before the page reloads: record it from inside the page through a binding that survives the reload.
  let loaderSeen=null;await second.exposeFunction('__rdgLoaderSeen',info=>{loaderSeen??=info;});
  await second.evaluate(()=>{const loader=document.getElementById('loader');
    new MutationObserver(()=>{if(loader.hidden)return;const box=loader.getBoundingClientRect();
      window.__rdgLoaderSeen({title:document.getElementById('loaderTitle').textContent,covers:box.width>=innerWidth&&box.height>=innerHeight,busy:document.getElementById('versionBtn').disabled});
    }).observe(loader,{attributes:true,attributeFilter:['hidden']});});
  await second.locator('#versionBtn').click();
  await second.waitForEvent('load');await waitState(second,'READY');
  check(loaderSeen!==null&&loaderSeen.covers&&/Updating|Reloading/.test(loaderSeen.title),'Full-screen loader covered the page while updating');
  check(await page.locator('#status').innerText()==='READY','Other tab does not auto reload');pass('Explicit idle update activates, reloads accepting tab and preserves other tab');
  for(const width of [390,430,768,1024,1440]){
    await second.setViewportSize({width,height:850});await second.evaluate(()=>document.fonts.ready);
    const overflow=await second.evaluate(()=>document.documentElement.scrollWidth>innerWidth);check(!overflow,`Overflow at ${width}`);
  }pass('Responsive launcher at 390/430/768/1024/1440 widths');
  await second.setViewportSize({width:390,height:850});await second.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
  await second.screenshot({path:'output/playwright/production-fixture-mobile.png',fullPage:true});
  await second.evaluate(()=>{document.documentElement.style.fontSize='200%';});check(!(await second.evaluate(()=>document.documentElement.scrollWidth>innerWidth)),'200% text zoom overflow');pass('Dark theme, reduced motion and 200% text zoom');
  const cacheKeys=await second.evaluate(async()=>{const paths=[];for(const name of await caches.keys())for(const req of await(await caches.open(name)).keys())paths.push(new URL(req.url).pathname);return paths;});
  check(cacheKeys.length>0&&cacheKeys.every(p=>p==='/offline.html'||p.startsWith('/assets/')),'No private cache entry');pass('Cache Storage contains only explicit generic static assets');
  intentionalOffline=true;await context.setOffline(true);await second.reload();
  const offlineHeading=second.getByRole('heading',{name:'You are offline.'});await offlineHeading.waitFor({state:'visible',timeout:5000}).catch(()=>{});
  check(await offlineHeading.isVisible(),'Generic offline page; the browser shows: '+await second.title());
  const offline=await second.locator('body').innerText();check(!offline.includes('Disposable protocol fixture'),'Offline device privacy');pass('Offline navigation exposes no device, identity or desktop');
  await context.setOffline(false);
  check(errors.length===0,'Browser JavaScript errors: '+errors.join(';'));check(unexpectedConsoleErrors===0,'Unexpected browser console errors');
  await writeArtifact('qa/implementation/browser-results.json',JSON.stringify({status:'PASS',version:browser.version(),build:JSON.parse(await readFile('web/dist/build.json','utf8')).build,fixture:true,realMac:false,results,errors,unexpectedConsoleErrors,expectedOfflineErrors,expectedUiErrors},null,2)+'\n');
  console.log(JSON.stringify({browser:browser.version(),passed:results.length,errors:errors.length}));
}catch(error){await writeArtifact('qa/implementation/browser-results.json',JSON.stringify({status:'FAIL',fixture:true,realMac:false,results,errors,unexpectedConsoleErrors},null,2)+'\n');await page.screenshot({path:'output/playwright/browser-failure.png',fullPage:true});console.error(JSON.stringify({reason:error.message,...await page.evaluate(()=>({state:document.getElementById('status')?.textContent,notice:document.getElementById('notice')?.textContent})),errors}));throw error;}finally{await writeFile(workerPath,originalWorker);await browser.close();}

}
