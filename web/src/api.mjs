const SESSION_GONE=new Set(['AUTH_REQUIRED','SESSION_EXPIRED','ACCESS_DENIED','CSRF_INVALID']);
/**
 * What a failed request says about this page's access. Every cause needs another step from the owner, so they are never mixed:
 * SESSION: the gateway no longer accepts this page's session (over after one hour, or the gateway restarted); verify again.
 * SIGN_IN: the sign-in in front of the gateway expired; only loading the page reaches it.
 * SILENT: no usable answer, so nothing is known, neither about the session nor about the gateway or its devices.
 * null: the gateway answered, and the refusal is about the request itself.
 */
export function accessProblem(error){
  const code=error?.message;
  if(SESSION_GONE.has(code))return 'SESSION';
  if(code==='ACCESS_LOGIN_REQUIRED')return 'SIGN_IN';
  return code==='NETWORK_UNAVAILABLE'||code==='REQUEST_FAILED'?'SILENT':null;
}
export class GatewayAPI {
  csrf=null;
  async request(path,{method='GET',body,retryNetwork=false}={}) {
    const headers={};if(method!=='GET'){headers['Content-Type']='application/json';if(this.csrf)headers['X-RDG-CSRF']=this.csrf;}
    // Only the read-only authorization heartbeat tolerates a transient failure.
    // Two 4.5s attempts plus 250ms backoff stay within its previous 10s budget.
    const retry=retryNetwork&&method==='GET'&&path==='/api/session';
    for(let attempt=0;attempt<(retry?2:1);attempt++){
      const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),retry?4500:10000);
      try{
        let res;
        try{res=await fetch(path,{method,credentials:'same-origin',cache:'no-store',redirect:'manual',headers,
          body:body===undefined?undefined:JSON.stringify(body),signal:controller.signal});}
        catch(error){
          if(!['TypeError','AbortError'].includes(error?.name))throw error;
          clearTimeout(timer);
          if(retry&&attempt===0){await new Promise(resolve=>setTimeout(resolve,250));continue;}
          throw new Error('NETWORK_UNAVAILABLE');
        }
        // The gateway never redirects an API call; the sign-in in front of it does. It is reported, never followed.
        if(res.type==='opaqueredirect')throw new Error('ACCESS_LOGIN_REQUIRED');
        if(!res.ok){let code='REQUEST_FAILED';try{code=(await res.json()).code??code;}catch{}throw new Error(code);}
        return res.status===204?null:await res.json();
      }finally{clearTimeout(timer);}
    }
  }
  async bootstrap(){const data=await this.request('/api/session/bootstrap',{method:'POST',body:{}});this.csrf=data.csrfToken;return data;}
}
