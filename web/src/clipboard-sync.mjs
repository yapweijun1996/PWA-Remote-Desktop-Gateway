/**
 * Sends text copied on this computer to the Mac when the user comes back to this window (or the session becomes ready), so a
 * right-click Paste or any Mac-side paste finds it. Host agent only, and only while the connection's clipboard consent is on.
 *
 * There is no polling and no background timer: a read happens on window focus / tab visibility, which is the user returning to
 * this page. Only the newest text is remembered (to avoid resending it or echoing text that came from the Mac); nothing is
 * logged or stored, and `stop()` forgets it.
 */
export const SYNC_MIN_INTERVAL_MS=400;
export const SYNC_MAX_BYTES=16384;

export class LocalClipboardSync {
  /**
   * @param {object} options
   * @param {()=>Promise<string>} options.read reads this computer's clipboard (rejects when refused)
   * @param {(text:string)=>Promise<void>} options.send sends text to the Mac and resolves when the Mac confirmed it
   * @param {EventTarget} options.focusTarget window (focus)
   * @param {EventTarget} options.visibilityTarget document (visibilitychange)
   * @param {()=>boolean} [options.visible] whether the page is visible and focused enough to read
   * @param {()=>number} [options.clock]
   * @param {(status:'sent'|'denied'|'failed',reason?:string)=>void} [options.onStatus] fixed codes only, never the text
   */
  constructor({read,send,focusTarget,visibilityTarget,visible=()=>true,clock=()=>Date.now(),onStatus=()=>{}}) {
    Object.assign(this,{read,send,focusTarget,visibilityTarget,visible,clock,onStatus});
    this.known=null;this.seen=null;this.running=false;this.busy=false;this.lastAttempt=-Infinity;this.deniedReported=false;this.epoch=0;
    this.onFocus=()=>this.check();this.onVisibility=()=>{if(this.visible())this.check();};
  }
  start() {
    if(this.running)return;this.running=true;
    this.focusTarget.addEventListener('focus',this.onFocus);this.visibilityTarget.addEventListener('visibilitychange',this.onVisibility);
    this.check();
  }
  stop() {
    this.epoch++;this.running=false;this.known=null;this.seen=null;this.busy=false;this.deniedReported=false;
    this.focusTarget.removeEventListener('focus',this.onFocus);this.visibilityTarget.removeEventListener('visibilitychange',this.onVisibility);
  }
  /** Text the Mac just gave us: if this computer's clipboard ends up holding it, it is not sent back. */
  noteKnown(text){if(typeof text==='string')this.known=text;}
  async check() {
    if(!this.running||this.busy)return;
    const now=this.clock();if(now-this.lastAttempt<SYNC_MIN_INTERVAL_MS)return;this.lastAttempt=now;
    const epoch=this.epoch;this.busy=true;
    try {
      let text;
      try{text=await this.read();}
      catch(error){
        if(epoch===this.epoch&&error?.name==='NotAllowedError'&&!this.deniedReported){this.deniedReported=true;this.onStatus('denied',error.name);}
        return;   // not focused, no permission yet: try again on the next focus
      }
      if(epoch!==this.epoch||typeof text!=='string'||text===''||text===this.seen)return;   // unchanged since the last look
      const previous=this.seen;this.seen=text;
      if(text===this.known)return;   // it is the text the Mac just gave us
      if(new TextEncoder().encode(text).length>SYNC_MAX_BYTES)return;   // too large for the protocol: skipped, and not retried
      try{await this.send(text);}catch(error){if(epoch===this.epoch){this.seen=previous;this.onStatus('failed',String(error?.message??'Error'));}return;}
      if(epoch===this.epoch){this.known=text;this.deniedReported=false;this.onStatus('sent');}
    } finally { if(epoch===this.epoch)this.busy=false; }
  }
}
