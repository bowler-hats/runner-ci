/* Sticky table headers, with sticky-headers.css: wraps every table (also those added later), gives it its own scroll
   only when it overflows its column, and slides the header under the sticky bars of the page ([data-colle]). */
(function(){
  const ro=new ResizeObserver(es=>es.forEach(e=>{
    const d=e.target, t=d.firstElementChild;
    d.classList.toggle('deborde', t.scrollWidth > d.clientWidth + 1);
  }));
  function envelopper(t){
    /* table detached before the observer ran, or a print measurement copy: nothing to wrap */
    if(!t.isConnected||t.closest('.pr-mesure')||t.parentElement.classList.contains('defile')) return;
    const d=document.createElement('div'); d.className='defile';
    t.replaceWith(d); d.appendChild(t); ro.observe(d);
  }
  function barres(){
    const h=[...document.querySelectorAll('[data-colle]')]
      .reduce((s,el)=>s+el.getBoundingClientRect().height,0);
    document.documentElement.style.setProperty('--haut-fixe', h+'px');
  }
  function tout(racine){ racine.querySelectorAll('table').forEach(envelopper); }
  new MutationObserver(ms=>ms.forEach(m=>m.addedNodes.forEach(n=>{
    if(n.nodeType!==1) return;
    if(n.tagName==='TABLE') envelopper(n); else tout(n);
  }))).observe(document.documentElement,{childList:true,subtree:true});
  const rb=new ResizeObserver(barres);
  const go=()=>{ tout(document); barres();
    document.querySelectorAll('[data-colle]').forEach(el=>rb.observe(el)); };
  document.readyState==='loading' ? document.addEventListener('DOMContentLoaded',go) : go();
})();
