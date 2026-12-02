/**
 * Mirrors text copied on the remote Mac onto this computer's clipboard (host agent only).
 *
 * Browsers refuse a clipboard write when the page is not focused or has no recent user gesture. A refused write is therefore
 * kept in memory and retried on the next user gesture or when the window regains focus. Only the newest text is kept; nothing
 * is stored, logged or sent anywhere, and `clear()` drops it when the session ends.
 */
export const MIRROR_MAX_RETRIES=5;
const RETRY_EVENTS=Object.freeze(['pointerdown','keydown']);

export class ClipboardMirror {
  /**
   * @param {object} options
   * @param {(text:string)=>Promise<void>} options.write writes the local clipboard; rejects when the browser refuses
   * @param {EventTarget} options.gestureTarget receives pointerdown/keydown (the document)
   * @param {EventTarget} options.focusTarget receives focus (the window)
   * @param {(status:'copied'|'pending'|'refused',reason?:string)=>void} options.onStatus fixed status codes only, never the text
   */
  constructor({write,gestureTarget,focusTarget,onStatus=()=>{}}) {
    this.write=write;this.gestureTarget=gestureTarget;this.focusTarget=focusTarget;this.onStatus=onStatus;
    this.pending=null;this.retries=0;this.generation=0;this.armed=false;
    this.retry=()=>{if(this.pending!==null)this.attempt(true);};
  }
  /** New text from the Mac: try at once; a refusal waits for the next gesture. */
  offer(text) {
    if(typeof text!=='string'||text==='')return;
    this.pending=text;this.retries=0;this.generation++;this.attempt(false);
  }
  attempt(isRetry) {
    const text=this.pending,generation=this.generation;
    if(isRetry&&++this.retries>MIRROR_MAX_RETRIES){this.settle();this.onStatus('refused','RETRY_LIMIT');return;}
    let result;try{result=Promise.resolve(this.write(text));}catch(error){result=Promise.reject(error);}
    result.then(()=>{
      if(generation!==this.generation)return;   // newer text or cleared meanwhile
      this.settle();this.onStatus('copied');
    },error=>{
      if(generation!==this.generation||this.pending===null)return;
      this.arm();this.onStatus('pending',typeof error?.name==='string'?error.name:'Error');
    });
  }
  arm() {
    if(this.armed)return;this.armed=true;
    for(const type of RETRY_EVENTS)this.gestureTarget.addEventListener(type,this.retry,true);
    this.focusTarget.addEventListener('focus',this.retry);
  }
  disarm() {
    if(!this.armed)return;this.armed=false;
    for(const type of RETRY_EVENTS)this.gestureTarget.removeEventListener(type,this.retry,true);
    this.focusTarget.removeEventListener('focus',this.retry);
  }
  settle(){this.pending=null;this.disarm();}
  /** Session ended or clipboard cleared: forget the text and stop listening. */
  clear(){this.generation++;this.settle();}
}
