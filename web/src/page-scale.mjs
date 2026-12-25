/**
 * Phones and tablets show the app at scale 1, like an installed app (owner decision, docs/07). The viewport meta tag covers
 * most browsers; iOS may ignore it for a page pinch, so that one gesture is refused here. Scrolling, taps and the remote
 * display's own pinch zoom (touch events) are untouched, and so is zoom on computers, which have no touch points.
 */
export function keepPageScale({document=globalThis.document,navigator=globalThis.navigator}={}){
  if(!document?.addEventListener||!(navigator?.maxTouchPoints>0))return false;
  document.addEventListener('gesturestart',event=>{if(event.cancelable!==false)event.preventDefault();},{passive:false});
  return true;
}
