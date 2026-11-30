// GSAP is requested only after a deliberate dialog/share interaction.
let engine;
const active=new Set();
addEventListener('pagehide',()=>{for(const dispose of [...active])dispose();});
export async function animateSurface(element,{closing=false}={}){
 if(!element?.isConnected||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
 const requested=performance.now();
 try{engine??=import('./vendor/gsap/gsap-3.15.1.js');const {gsap}=await engine;if(!element.isConnected||performance.now()-requested>100)return;
  const media=gsap.matchMedia();let dispose;dispose=()=>{media.revert();active.delete(dispose);};active.add(dispose);
  media.add('(prefers-reduced-motion: no-preference)',()=>{const timeline=gsap.timeline({defaults:{duration:closing?.12:.2,ease:'power2.out'},onComplete:dispose});timeline.fromTo(element,{y:closing?0:8,opacity:closing?1:.85},{y:closing?4:0,opacity:closing?.85:1,clearProps:'transform,opacity'});});
  element.closest('dialog')?.addEventListener('close',dispose,{once:true});
  await new Promise(resolve=>setTimeout(resolve,closing?130:230));dispose();
 }catch{/* Motion never blocks the operation or leaves content hidden. */}
}
