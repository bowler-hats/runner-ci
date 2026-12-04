/* Theme button: Auto -> Light -> Dark, kept in localStorage 'theme' (read again before display by themes.js). */
(function(){
  const b=document.querySelector('.theme'), R=document.documentElement;
  const states=[['auto','◐','Theme: auto'],['light','☀','Theme: light'],['dark','☾','Theme: dark']];
  const show=t=>{ const s=states.find(x=>x[0]===t)||states[0]; b.textContent=s[1]; b.setAttribute('aria-label',s[2]+' (change)'); };
  let cur='auto'; try{ cur=localStorage.getItem('theme')||'auto'; }catch(e){}
  show(cur);
  b.addEventListener('click',()=>{
    cur=states[(states.findIndex(x=>x[0]===cur)+1)%states.length][0];
    if(cur==='auto') R.removeAttribute('data-theme'); else R.setAttribute('data-theme',cur);
    try{ cur==='auto'?localStorage.removeItem('theme'):localStorage.setItem('theme',cur); }catch(e){}
    show(cur);
  });
})();
