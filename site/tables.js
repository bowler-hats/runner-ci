/* Sortable and filterable tables, with tables.css. Every <table> with <thead> and <tbody>: sort on click, Enter and Space
   on each header; above 12 rows, a bar with full-text search, per-column filters (values or numeric range, profiled from
   the content), a counter and Reset, state kept per table in the browser. On the <table>: data-filtre="non" (no bar, no
   sort), data-filtre="6" (other threshold), data-tri="non" (no sort). Rows: tr.groupe (subheading), tr.total (kept last).
   Cells: data-v is the sort value. Adapted from a reusable block set. */

(function(){
  const SEUIL=12;
  const norm=s=>String(s||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
  const txt=td=>{ if(!td) return '';
    const c=td.cloneNode(true); c.querySelectorAll('.tip-box,[hidden],[aria-hidden="true"],script,style').forEach(x=>x.remove());
    return c.textContent.replace(/[^\S ]+/g,' ').trim(); };
  const val=td=>td&&td.dataset.v!=null&&td.dataset.v!==''?String(td.dataset.v).trim():txt(td);
  const num=s=>{ const m=String(s).replace(/−/g,'-').replace(/ /g,' ').match(/^[\s≈~+<>≤≥]*(-?\d+(?:[.,]\d+)?)/); return m?parseFloat(m[1].replace(',','.')):NaN; };
  const lignes=t=>[...t.tBodies].flatMap(b=>[...b.rows]);
  const donnees=t=>lignes(t).filter(r=>!r.classList.contains('groupe')&&!r.classList.contains('total'));
  const entetes=t=>t.tHead?[...t.tHead.rows[t.tHead.rows.length-1].cells]:[];
  const cle=t=>{ const all=[...document.querySelectorAll('table')]; return 'tf:'+location.pathname+':'+(t.id||all.indexOf(t)); };
  const lire=k=>{ try{ const v=JSON.parse(localStorage.getItem(k)||'null'); return v&&typeof v==='object'&&!Array.isArray(v)?v:null; }catch(e){ return null; } };
  const ecrire=(k,v)=>{ try{ localStorage.setItem(k,JSON.stringify(v)); }catch(e){} };
  const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  function trier(t,i,asc){
    entetes(t).forEach(th=>{ if(th.dataset.triCol!=null) th.setAttribute('aria-sort',+th.dataset.triCol===i?(asc?'ascending':'descending'):'none'); });
    [...t.tBodies].forEach(tb=>{ const rows=[...tb.rows], blocs=[[]], tot=[];
      rows.forEach(r=>{ if(r.classList.contains('total')) tot.push(r); else if(r.classList.contains('groupe')) blocs.push([r]); else blocs[blocs.length-1].push(r); });
      const cmp=(a,b)=>{ const x=val(a.cells[i]), y=val(b.cells[i]), nx=num(x), ny=num(y);
        const r=(x===''&&y!=='')?1:(y===''&&x!=='')?-1:(!isNaN(nx)&&!isNaN(ny))?nx-ny:x.localeCompare(y,'en',{numeric:true});
        return (x===''||y==='')?r:asc?r:-r; };
      blocs.forEach(b=>{ const g=b[0]&&b[0].classList.contains('groupe')?[b.shift()]:[]; b.sort(cmp); g.concat(b).forEach(r=>tb.appendChild(r)); });
      tot.forEach(r=>tb.appendChild(r)); });
  }
  function brancherTri(t){
    entetes(t).forEach((th,i)=>{ if(th.colSpan>1||th.dataset.tri==='non') return;
      th.dataset.triCol=i; th.tabIndex=0; th.setAttribute('aria-sort','none');
      th.addEventListener('click',()=>{ const asc=th.getAttribute('aria-sort')!=='ascending'; trier(t,i,asc); });
      th.addEventListener('keydown',e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); th.click(); } }); });
  }
  function brancherFiltre(t){
    const rows=donnees(t), seuil=+t.dataset.filtre||SEUIL; if(rows.length<seuil) return;
    const hdr=entetes(t).map(c=>{ const c2=c.cloneNode(true); c2.querySelectorAll('.tip-box,[hidden],[aria-hidden="true"]').forEach(x=>x.remove()); return c2.textContent.trim(); });
    const cols=hdr.map((h,i)=>{ const tx=rows.map(r=>txt(r.cells[i])), nu=rows.map(r=>num(val(r.cells[i]))).filter(v=>!isNaN(v)), dist=[...new Set(tx.filter(Boolean))];
      if(nu.length>=rows.length*0.8&&new Set(nu).size>4) return {i,h,k:'num',min:Math.min(...nu),max:Math.max(...nu)};
      if(dist.length>=2&&dist.length<=12&&dist.length<rows.length*0.75) return {i,h,k:'cat',vals:dist.sort((a,b)=>a.localeCompare(b,'en')).map(v=>[v,tx.filter(x=>x===v).length])};
      return null; }).filter(Boolean);
    const k=cle(t), st=Object.assign({q:'',c:{},n:{}},lire(k)||{}), uid='tf'+Math.random().toString(36).slice(2,8);
    const bar=document.createElement('div'); bar.className='tf'; bar.setAttribute('role','search');
    bar.innerHTML=`<input type="search" class="tf-q" placeholder="Filter ${rows.length} rows…" aria-label="Filter the table${hdr[0]?' '+esc(hdr[0]):''}">`
      +(cols.length?`<button type="button" class="tf-plus" aria-expanded="false" aria-controls="${uid}">Filters by column</button>`:'')
      +`<span class="tf-n" aria-live="polite"></span><button type="button" class="tf-reset" hidden>Reset</button>`
      +(cols.length?`<div class="tf-panel" id="${uid}" hidden>${cols.map(c=>`<fieldset><legend>${esc(c.h)}</legend>`+(c.k==='cat'
        ?c.vals.map(([v,n])=>`<label class="tf-chip"><input type="checkbox" data-c="${c.i}" value="${esc(v)}">${esc(v)} <span>${n}</span></label>`).join('')
        :`<label>from <input type="number" data-n="${c.i}" data-b="0" placeholder="${Math.floor(c.min)}" step="any"></label> <label>to <input type="number" data-n="${c.i}" data-b="1" placeholder="${Math.ceil(c.max)}" step="any"></label>`)+`</fieldset>`).join('')}</div>`:'');
    (t.closest('.defile')||t).before(bar);
    const q=bar.querySelector('.tf-q'), cnt=bar.querySelector('.tf-n'), rst=bar.querySelector('.tf-reset'), plus=bar.querySelector('.tf-plus'), pan=bar.querySelector('.tf-panel');
    const hay=rows.map(r=>norm([...r.cells].map(txt).join(' ')));
    const nbCol=()=>Object.values(st.c).filter(v=>v&&v.length).length+Object.values(st.n).filter(v=>v&&v.some(x=>x!==''&&x!=null)).length;
    function appliquer(){ const mots=norm(st.q).split(' ').filter(Boolean); let n=0;
      rows.forEach((r,j)=>{ let ok=mots.every(w=>hay[j].includes(w));
        if(ok) for(const i in st.c){ const s=st.c[i]; if(s&&s.length&&!s.includes(txt(r.cells[i]))){ ok=false; break; } }
        if(ok) for(const i in st.n){ const [a,b]=st.n[i]||[], v=num(val(r.cells[i]));
          if((a!==''&&a!=null&&(isNaN(v)||v<a))||(b!==''&&b!=null&&(isNaN(v)||v>b))){ ok=false; break; } }
        r.hidden=!ok; if(ok) n++; });
      [...t.tBodies].forEach(tb=>[...tb.rows].filter(r=>r.classList.contains('groupe')).forEach(g=>{ let x=g.nextElementSibling, any=false;
        while(x&&!x.classList.contains('groupe')){ if(!x.hidden&&!x.classList.contains('total')) any=true; x=x.nextElementSibling; } g.hidden=!any; }));
      const actif=!!(st.q||nbCol());
      cnt.textContent=actif?`${n} of ${rows.length}`:`${rows.length} rows`; rst.hidden=!actif; t.classList.toggle('tf-actif',actif);
      if(plus) plus.textContent='Filters by column'+(nbCol()?` (${nbCol()})`:'');
      ecrire(k,st); }
    q.value=st.q||'';
    bar.querySelectorAll('[data-c]').forEach(x=>{ x.checked=(st.c[x.dataset.c]||[]).includes(x.value); x.closest('.tf-chip').classList.toggle('on',x.checked); });
    bar.querySelectorAll('[data-n]').forEach(x=>{ const v=(st.n[x.dataset.n]||[])[+x.dataset.b]; x.value=v??''; });
    let tm; q.addEventListener('input',()=>{ clearTimeout(tm); tm=setTimeout(()=>{ st.q=q.value; appliquer(); },120); });
    q.addEventListener('keydown',e=>{ if(e.key==='Escape'&&q.value){ q.value=''; st.q=''; appliquer(); e.stopPropagation(); } });
    bar.addEventListener('change',e=>{ const x=e.target;
      if(x.dataset.c!=null){ const a=new Set(st.c[x.dataset.c]||[]); x.checked?a.add(x.value):a.delete(x.value); st.c[x.dataset.c]=[...a]; x.closest('.tf-chip').classList.toggle('on',x.checked); }
      if(x.dataset.n!=null){ const a=st.n[x.dataset.n]||['','']; a[+x.dataset.b]=x.value===''?'':+x.value; st.n[x.dataset.n]=a; }
      appliquer(); });
    if(plus) plus.addEventListener('click',()=>{ const o=pan.hidden; pan.hidden=!o; plus.setAttribute('aria-expanded',String(o)); if(o) (pan.querySelector('input')||pan).focus(); });
    rst.addEventListener('click',()=>{ st.q=''; st.c={}; st.n={}; q.value='';
      bar.querySelectorAll('[data-c]').forEach(x=>{ x.checked=false; x.closest('.tf-chip').classList.remove('on'); });
      bar.querySelectorAll('[data-n]').forEach(x=>x.value=''); appliquer(); q.focus(); });
    appliquer();
  }
  function brancher(t){
    if(t.dataset.tf||t.dataset.filtre==='non'||!t.tHead||!t.tBodies.length) return; t.dataset.tf='1';
    if(t.dataset.tri!=='non') brancherTri(t);
    brancherFiltre(t);
  }
  const tout=r=>r.querySelectorAll('table').forEach(brancher);
  new MutationObserver(ms=>ms.forEach(m=>m.addedNodes.forEach(n=>{
    if(n.nodeType!==1) return;
    if(n.tagName==='TABLE') brancher(n); else tout(n);
  }))).observe(document.documentElement,{childList:true,subtree:true});
  document.readyState==='loading'?document.addEventListener('DOMContentLoaded',()=>tout(document)):tout(document);
})();
