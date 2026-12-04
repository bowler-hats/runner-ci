/* Sortable and filterable tables, with tables.css. Every <table> with <thead> and <tbody>: sort on click, Enter and Space
   on each header; above 12 rows, a bar with full-text search, per-column filters (values or numeric range, profiled from
   the content), a counter and Reset, state kept per table in the browser. On the <table>: data-filter="no" (no bar, no
   sort), data-filter="6" (other threshold), data-sort="no" (no sort). Rows: tr.group (subheading), tr.total (kept last).
   Cells: data-v is the sort value. Adapted from a reusable block set. */

(function(){
  const THRESHOLD=12; let seq=0;
  const norm=s=>String(s||'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/\s+/g,' ').trim();
  const txt=td=>{ if(!td) return '';
    const c=td.cloneNode(true); c.querySelectorAll('.tip-box,[hidden],[aria-hidden="true"],script,style').forEach(x=>x.remove());
    return c.textContent.replace(/[^\S ]+/g,' ').trim(); };
  const val=td=>td&&td.dataset.v!=null&&td.dataset.v!==''?String(td.dataset.v).trim():txt(td);
  const num=s=>{ const m=String(s).replace(/−/g,'-').replace(/ /g,' ').match(/^[\s≈~+<>≤≥]*(-?\d+(?:[.,]\d+)?)/); return m?parseFloat(m[1].replace(',','.')):NaN; };
  const allRows=t=>[...t.tBodies].flatMap(b=>[...b.rows]);
  const dataRows=t=>allRows(t).filter(r=>!r.classList.contains('group')&&!r.classList.contains('total'));
  const headers=t=>t.tHead?[...t.tHead.rows[t.tHead.rows.length-1].cells]:[];
  const storageKey=t=>{ const all=[...document.querySelectorAll('table')]; return 'tf:'+location.pathname+':'+(t.id||all.indexOf(t)); };
  const load=k=>{ try{ const v=JSON.parse(localStorage.getItem(k)||'null'); return v&&typeof v==='object'&&!Array.isArray(v)?v:null; }catch(e){ return null; } };
  const save=(k,v)=>{ try{ localStorage.setItem(k,JSON.stringify(v)); }catch(e){} };
  const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  function sortBy(t,i,asc){
    headers(t).forEach(th=>{ if(th.dataset.sortCol!=null) th.setAttribute('aria-sort',+th.dataset.sortCol===i?(asc?'ascending':'descending'):'none'); });
    [...t.tBodies].forEach(tb=>{ const rows=[...tb.rows], blocks=[[]], tot=[];
      rows.forEach(r=>{ if(r.classList.contains('total')) tot.push(r); else if(r.classList.contains('group')) blocks.push([r]); else blocks[blocks.length-1].push(r); });
      const cmp=(a,b)=>{ const x=val(a.cells[i]), y=val(b.cells[i]), nx=num(x), ny=num(y);
        const r=(x===''&&y!=='')?1:(y===''&&x!=='')?-1:(!isNaN(nx)&&!isNaN(ny))?nx-ny:x.localeCompare(y,'en',{numeric:true});
        return (x===''||y==='')?r:asc?r:-r; };
      blocks.forEach(b=>{ const g=b[0]&&b[0].classList.contains('group')?[b.shift()]:[]; b.sort(cmp); g.concat(b).forEach(r=>tb.appendChild(r)); });
      tot.forEach(r=>tb.appendChild(r)); });
  }
  function wireSort(t){
    headers(t).forEach((th,i)=>{ if(th.colSpan>1||th.dataset.sort==='no') return;
      th.dataset.sortCol=i; th.tabIndex=0; th.setAttribute('aria-sort','none');
      th.addEventListener('click',()=>{ const asc=th.getAttribute('aria-sort')!=='ascending'; sortBy(t,i,asc); });
      th.addEventListener('keydown',e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); th.click(); } }); });
  }
  function wireFilter(t){
    const rows=dataRows(t), threshold=+t.dataset.filter||THRESHOLD; if(rows.length<threshold) return;
    const hdr=headers(t).map(c=>{ const c2=c.cloneNode(true); c2.querySelectorAll('.tip-box,[hidden],[aria-hidden="true"]').forEach(x=>x.remove()); return c2.textContent.trim(); });
    const cols=hdr.map((h,i)=>{ const tx=rows.map(r=>txt(r.cells[i])), nu=rows.map(r=>num(val(r.cells[i]))).filter(v=>!isNaN(v)), dist=[...new Set(tx.filter(Boolean))];
      if(nu.length>=rows.length*0.8&&new Set(nu).size>4) return {i,h,k:'num',min:Math.min(...nu),max:Math.max(...nu)};
      if(dist.length>=2&&dist.length<=12&&dist.length<rows.length*0.75) return {i,h,k:'cat',vals:dist.sort((a,b)=>a.localeCompare(b,'en')).map(v=>[v,tx.filter(x=>x===v).length])};
      return null; }).filter(Boolean);
    const k=storageKey(t), st=Object.assign({q:'',c:{},n:{}},load(k)||{}), uid='tf'+(++seq);
    const bar=document.createElement('div'); bar.className='tf'; bar.setAttribute('role','search');
    bar.innerHTML=`<input type="search" class="tf-q" placeholder="Filter ${rows.length} rows…" aria-label="Filter the table${hdr[0]?' '+esc(hdr[0]):''}">`
      +(cols.length?`<button type="button" class="tf-plus" aria-expanded="false" aria-controls="${uid}">Filters by column</button>`:'')
      +`<span class="tf-n" aria-live="polite"></span><button type="button" class="tf-reset" hidden>Reset</button>`
      +(cols.length?`<div class="tf-panel" id="${uid}" hidden>${cols.map(c=>`<fieldset><legend>${esc(c.h)}</legend>`+(c.k==='cat'
        ?c.vals.map(([v,n])=>`<label class="tf-chip"><input type="checkbox" data-c="${c.i}" value="${esc(v)}">${esc(v)} <span>${n}</span></label>`).join('')
        :`<label>from <input type="number" data-n="${c.i}" data-b="0" placeholder="${Math.floor(c.min)}" step="any"></label> <label>to <input type="number" data-n="${c.i}" data-b="1" placeholder="${Math.ceil(c.max)}" step="any"></label>`)+`</fieldset>`).join('')}</div>`:'');
    (t.closest('.scroller')||t).before(bar);
    const q=bar.querySelector('.tf-q'), cnt=bar.querySelector('.tf-n'), rst=bar.querySelector('.tf-reset'), plus=bar.querySelector('.tf-plus'), pan=bar.querySelector('.tf-panel');
    const hay=rows.map(r=>norm([...r.cells].map(txt).join(' ')));
    const colCount=()=>Object.values(st.c).filter(v=>v&&v.length).length+Object.values(st.n).filter(v=>v&&v.some(x=>x!==''&&x!=null)).length;
    function apply(){ const words=norm(st.q).split(' ').filter(Boolean); let n=0;
      rows.forEach((r,j)=>{ let ok=words.every(w=>hay[j].includes(w));
        if(ok) for(const i in st.c){ const s=st.c[i]; if(s&&s.length&&!s.includes(txt(r.cells[i]))){ ok=false; break; } }
        if(ok) for(const i in st.n){ const [a,b]=st.n[i]||[], v=num(val(r.cells[i]));
          if((a!==''&&a!=null&&(isNaN(v)||v<a))||(b!==''&&b!=null&&(isNaN(v)||v>b))){ ok=false; break; } }
        r.hidden=!ok; if(ok) n++; });
      [...t.tBodies].forEach(tb=>[...tb.rows].filter(r=>r.classList.contains('group')).forEach(g=>{ let x=g.nextElementSibling, any=false;
        while(x&&!x.classList.contains('group')){ if(!x.hidden&&!x.classList.contains('total')) any=true; x=x.nextElementSibling; } g.hidden=!any; }));
      const active=!!(st.q||colCount());
      cnt.textContent=active?`${n} of ${rows.length}`:`${rows.length} rows`; rst.hidden=!active; t.classList.toggle('tf-active',active);
      if(plus) plus.textContent='Filters by column'+(colCount()?` (${colCount()})`:'');
      save(k,st); }
    q.value=st.q||'';
    bar.querySelectorAll('[data-c]').forEach(x=>{ x.checked=(st.c[x.dataset.c]||[]).includes(x.value); x.closest('.tf-chip').classList.toggle('on',x.checked); });
    bar.querySelectorAll('[data-n]').forEach(x=>{ const v=(st.n[x.dataset.n]||[])[+x.dataset.b]; x.value=v??''; });
    let tm; q.addEventListener('input',()=>{ clearTimeout(tm); tm=setTimeout(()=>{ st.q=q.value; apply(); },120); });
    q.addEventListener('keydown',e=>{ if(e.key==='Escape'&&q.value){ q.value=''; st.q=''; apply(); e.stopPropagation(); } });
    bar.addEventListener('change',e=>{ const x=e.target;
      if(x.dataset.c!=null){ const a=new Set(st.c[x.dataset.c]||[]); x.checked?a.add(x.value):a.delete(x.value); st.c[x.dataset.c]=[...a]; x.closest('.tf-chip').classList.toggle('on',x.checked); }
      if(x.dataset.n!=null){ const a=st.n[x.dataset.n]||['','']; a[+x.dataset.b]=x.value===''?'':+x.value; st.n[x.dataset.n]=a; }
      apply(); });
    if(plus) plus.addEventListener('click',()=>{ const o=pan.hidden; pan.hidden=!o; plus.setAttribute('aria-expanded',String(o)); if(o) (pan.querySelector('input')||pan).focus(); });
    rst.addEventListener('click',()=>{ st.q=''; st.c={}; st.n={}; q.value='';
      bar.querySelectorAll('[data-c]').forEach(x=>{ x.checked=false; x.closest('.tf-chip').classList.remove('on'); });
      bar.querySelectorAll('[data-n]').forEach(x=>x.value=''); apply(); q.focus(); });
    apply();
  }
  function wire(t){
    if(t.dataset.tf||t.dataset.filter==='no'||!t.tHead||!t.tBodies.length) return; t.dataset.tf='1';
    if(t.dataset.sort!=='no') wireSort(t);
    wireFilter(t);
  }
  const wireAll=r=>r.querySelectorAll('table').forEach(wire);
  new MutationObserver(ms=>ms.forEach(m=>m.addedNodes.forEach(n=>{
    if(n.nodeType!==1) return;
    if(n.tagName==='TABLE') wire(n); else wireAll(n);
  }))).observe(document.documentElement,{childList:true,subtree:true});
  document.readyState==='loading'?document.addEventListener('DOMContentLoaded',()=>wireAll(document)):wireAll(document);
})();
