/* Sticky table headers, with sticky-headers.css: wraps every table (also those added later), gives it its own scroll
   only when it overflows its column, and slides the header under the sticky bars of the page ([data-sticky]). */
(function(){
  const ro=new ResizeObserver(es=>es.forEach(e=>{
    const d=e.target, t=d.firstElementChild;
    d.classList.toggle('overflowing', t.scrollWidth > d.clientWidth + 1);
  }));
  function wrap(t){
    /* table detached before the observer ran, or a print measurement copy: nothing to wrap */
    if(!t.isConnected||t.closest('.print-measure')||t.parentElement.classList.contains('scroller')) return;
    const d=document.createElement('div'); d.className='scroller';
    t.replaceWith(d); d.appendChild(t); ro.observe(d);
  }
  function bars(){
    const h=[...document.querySelectorAll('[data-sticky]')]
      .reduce((s,el)=>s+el.getBoundingClientRect().height,0);
    document.documentElement.style.setProperty('--sticky-top', h+'px');
  }
  function wireAll(root){ root.querySelectorAll('table').forEach(wrap); }
  new MutationObserver(ms=>ms.forEach(m=>m.addedNodes.forEach(n=>{
    if(n.nodeType!==1) return;
    if(n.tagName==='TABLE') wrap(n); else wireAll(n);
  }))).observe(document.documentElement,{childList:true,subtree:true});
  const rb=new ResizeObserver(bars);
  const go=()=>{ wireAll(document); bars();
    document.querySelectorAll('[data-sticky]').forEach(el=>rb.observe(el)); };
  document.readyState==='loading' ? document.addEventListener('DOMContentLoaded',go) : go();
})();
