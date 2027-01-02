export const order = 60;
const DUP_ALIAS = 'dup_cache';
const DUP_DB = '/sdcard/MyEco/data/dup_cache.db';
const IMG_EXTS = new Set(['jpg','jpeg','png','webp','bmp','heic','heif','avif']);
const PRESETS = { strict: [4,4,22,1.15], balance: [7,8,30,1.25], soft: [11,12,42,1.40], extra: [16,18,55,1.65] };
function esc(v){return String(v||'').replace(/[&<>"\x27]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;','\x27':'&#39;'}[c]));}
function splitName(n){const i=n.lastIndexOf('.');return i>0?{stem:n.slice(0,i),ext:n.slice(i+1).toLowerCase()}:{stem:n,ext:''};}
function pop32(x){x=x>>>0;x-=((x>>>1)&0x55555555);x=(x&0x33333333)+((x>>>2)&0x33333333);return(((x+(x>>>4))&0x0f0f0f0f)*0x01010101)>>>24;}
function pHex64(h){const s=String(h||'').padStart(16,'0');return[parseInt(s.slice(0,8),16)>>>0,parseInt(s.slice(8,16),16)>>>0];}
function ham64(a,b){return pop32(a[0]^b[0])+pop32(a[1]^b[1]);}
function pCol(r){const a=String(r||'').split(',');if(a.length!==27)return null;const o=new Int32Array(27);for(let i=0;i<27;i++){const v=parseInt(a[i],10);if(Number.isNaN(v))return null;o[i]=v;}return o;}
function colDiff(a,b){let s=0;for(let i=0;i<27;i++)s+=Math.abs(a[i]-b[i]);return s/27;}
function sqlDate(ms){const d=new Date(ms),p=n=>String(n).padStart(2,'0');return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;}

export async function init(api){
  let cfg = await api.settings.loadPluginConfig('remini',{reminiDir:'',preset:'balance',maxD:7,maxP:8,maxColor:30,maxAspect:1.25,addToVaultDb:true});
  let hostEl=null, matches=[], unindexed=[], missingRem=[], statusMsg='', busy=false;
  async function detectReminiDir(){
    if(cfg.reminiDir) return cfg.reminiDir;
    const cands=['/sdcard/Pictures/Remini_','/sdcard/DCIM/Remini_','/sdcard/Remini_'];
    const v=api.vault?.getConfig?.()?.vaultDir;
    if(v) cands.unshift(v.replace(/\/+$/,'')+'/Remini_');
    for(const p of cands){try{const st=await api.native.call('fs.stat',{path:p});if(st.exists&&st.isDir)return p;}catch(_){}}
    return '/sdcard/Pictures/Remini_';
  }
  async function uniqueDest(dir,stem,ext){
    let i=0;
    while(true){
      const nm=i===0?(ext?`${stem}.${ext}`:stem):(ext?`${stem}_${i}.${ext}`:stem+'_'+i);
      const fp=`${dir}/${nm}`;
      const st=await api.native.call('fs.stat',{path:fp});
      if(!st.exists) return {name:nm,path:fp,renamed:i>0};
      i++;
    }
  }
  async function addVaultRecord(dupPath,dupName,destDir,finalName,rem){
    if(!api.vault?.isInsideVault?.(destDir)) return;
    const cols=await api.vault.openDb();
    const vRoot=api.vault.getConfig().vaultDir.replace(/\/+$/,'');
    const rel=destDir.slice(vRoot.length).replace(/^\/+|\/+$/g,'');
    const cands=api.vault.getPathCandidates(rel);
    const ph=cands.map(()=>'?').join(',');
    const qr=await api.native.call('db.query',{alias:'archivarius',sql:`SELECT created,tags FROM archivarius WHERE name=? AND path IN (${ph}) LIMIT 1`,params:[dupName,...cands]});
    const dr=qr.rows?.[0];
    const now=sqlDate(Date.now());
    const created=dr?.created||sqlDate(rem.mtime||Date.now());
    const tSet=new Set(String(dr?.tags||rel.replace(/\//g,' ')).split(/\s+/).map(x=>x.trim()).filter(Boolean));
    tSet.add('remini');
    const cNames=['name','path','size','created','changed','added','tags'];
    const vals=[finalName,rel?rel+'/':'',rem.size,created,sqlDate(rem.mtime||Date.now()),now,Array.from(tSet).join(' ')];
    if(cols.has('old_file_name')){cNames.push('old_file_name');vals.push('');}
    if(cols.has('title')){cNames.push('title');vals.push('');}
    if(cols.has('upd_at')){cNames.push('upd_at');vals.push(now);}
    await api.native.call('db.execute',{alias:'archivarius',sql:`INSERT INTO archivarius (${cNames.join(',')}) VALUES (${cNames.map(()=>'?').join(',')})`,params:vals});
  }
  async function findMatches(){
    if(busy)return; busy=true; matches=[]; unindexed=[]; missingRem=[]; statusMsg='Чтение Remini_...'; render();
    try{
      const rDir=cfg.reminiDir.trim().replace(/\/+$/,'');
      if(!rDir) throw new Error('Укажите папку Remini_');
      const ld=await api.native.call('fs.listDir',{path:rDir});
      const rFiles=(ld.items||[]).filter(f=>!f.isDir&&!f.name.startsWith('.')&&IMG_EXTS.has(splitName(f.name).ext));
      if(rFiles.length===0){statusMsg='В папке Remini_ нет изображений';return;}
      await api.native.call('db.open',{alias:DUP_ALIAS,path:DUP_DB});
      const remIndexed=[];
      for(const rf of rFiles){
        const q=await api.native.call('db.query',{alias:DUP_ALIAS,sql:"SELECT width,height,color_sig,printf('%016x',dhash) AS dh,printf('%016x',phash) AS ph FROM media_hashes WHERE path=? LIMIT 1",params:[rf.path]});
        const r=q.rows?.[0];
        if(!r){unindexed.push(rf.name);continue;}
        const c=pCol(r.color_sig), w=Number(r.width)||0, h=Number(r.height)||0;
        if(!c||w<=0||h<=0){unindexed.push(rf.name);continue;}
        remIndexed.push({rem:rf,meta:{d:pHex64(r.dh),p:pHex64(r.ph),c,asp:w/h}});
      }
      if(remIndexed.length===0){statusMsg=`Нет в dup_cache: ${unindexed.length} из ${rFiles.length} (сначала просканируйте Remini_ в Поиске дублей)`;return;}
      const rPref=rDir+'/';
      const maxD=Number(cfg.maxD)||7, maxP=Number(cfg.maxP)||8, maxC=Number(cfg.maxColor)||30, maxA=Number(cfg.maxAspect)||1.25;
      const hitsByIdx=remIndexed.map(()=>[]);
      let lastId=0, scanned=0;
      while(true){
        const br=await api.native.call('db.query',{alias:DUP_ALIAS,sql:"SELECT rowid,path,name,dir,size,mtime,width,height,color_sig,printf('%016x',dhash) AS dh,printf('%016x',phash) AS ph FROM media_hashes WHERE rowid>? AND deleted_at='' AND width>0 AND height>0 AND dir!=? ORDER BY rowid ASC LIMIT 500",params:[lastId,rDir]});
        const rows=br.rows||[]; if(!rows.length)break;
        lastId=Number(rows[rows.length-1].rowid)||(lastId+rows.length); scanned+=rows.length;
        for(const r of rows){
          if(r.path.startsWith(rPref))continue;
          const c=pCol(r.color_sig); if(!c)continue;
          const dAsp=Number(r.width)/Math.max(1,Number(r.height));
          const d=pHex64(r.dh), p=pHex64(r.ph);
          for(let k=0;k<remIndexed.length;k++){
            const ri=remIndexed[k].meta;
            const ar=ri.asp>=dAsp?ri.asp/dAsp:dAsp/ri.asp; if(ar>maxA)continue;
            const dd=ham64(ri.d,d); if(dd>maxD)continue;
            const pd=ham64(ri.p,p); if(pd>maxP)continue;
            const cd=colDiff(ri.c,c); if(cd>maxC)continue;
            hitsByIdx[k].push({dup:r,dd,pd,cd:Math.round(cd)});
          }
        }
        if(scanned%2500===0||rows.length<500){statusMsg=`Поиск в БД: ${scanned} записей · файлов Remini_: ${remIndexed.length}`;render();}
        if(rows.length<500)break;
      }
      for(let k=0;k<remIndexed.length;k++){
        const item=remIndexed[k], hits=hitsByIdx[k];
        hits.sort((a,b)=>(a.dd+a.pd)-(b.dd+b.pd)||(a.cd-b.cd));
        const live=[];
        for(const h of hits){const st=await api.native.call('fs.stat',{path:h.dup.path});if(st.exists&&!st.isDir)live.push(h);}
        if(live.length)matches.push({rem:item.rem,remMeta:item.meta,hits:live,pickIdx:0,checked:true});
        else missingRem.push(item.rem.name);
      }
      statusMsg=`Файлов: ${rFiles.length} | Найдено: ${matches.length} | Без пары: ${missingRem.length} | Не в кэше: ${unindexed.length} (проверено БД: ${scanned})`;
    }catch(e){statusMsg='Ошибка: '+e.message;}finally{busy=false;render();}
  }
  async function executeMoves(){
    const sel=matches.filter(m=>m.checked&&m.hits[m.pickIdx]);
    if(!sel.length)return;
    const ok=await api.ui.confirm({title:`Перенести ${sel.length} файлов из Remini_?`,text:'Файлы будут перемещены в папки найденных дублей с суффиксом " remini".',okText:'Перенести'});
    if(!ok)return;
    busy=true; let moved=0,errs=[]; const scans=[];
    try{
      for(const m of sel){
        const h=m.hits[m.pickIdx], d=h.dup;
        const dName=splitName(d.name), rName=splitName(m.rem.name);
        const dest=await uniqueDest(d.dir,`${dName.stem} remini`,rName.ext);
        try{
          await api.native.call('fs.move',{from:m.rem.path,to:dest.path,overwrite:false});
          if(cfg.addToVaultDb) await addVaultRecord(d.path,d.name,d.dir,dest.name,m.rem);
          scans.push(m.rem.path,dest.path);
          m.done=dest.path; m.checked=false; moved++;
        }catch(e){errs.push(`${m.rem.name}: ${e.message}`);}
      }
      if(scans.length) await api.native.call('fs.mediaScan',{paths:scans});
      matches=matches.filter(m=>!m.done);
      statusMsg=`Перенесено: ${moved}`+(errs.length?` | Ошибок: ${errs.length} (${errs[0]})`:'');
      api.native.call('system.toast',{text:`Перенесено: ${moved}`});
    }finally{busy=false;render();}
  }
  function render(){
    if(!hostEl)return; hostEl.innerHTML='';
    const page=document.createElement('div'); page.className='screen-page'; page.style.paddingBottom='40px';
    const hdr=document.createElement('div'); hdr.className='screen-title-bar'; hdr.textContent='Remini_ (временный)'; page.appendChild(hdr);
    const box=document.createElement('div'); box.className='settings-section';
    box.innerHTML=`<div class="field-label">Папка Remini_</div><input class="input" id="rm-dir" value="${esc(cfg.reminiDir)}"><div class="controls-group" id="rm-presets"></div><div style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px"><div><div class="field-label">maxD</div><input class="input" id="rm-d" type="number" value="${cfg.maxD}"></div><div><div class="field-label">maxP</div><input class="input" id="rm-p" type="number" value="${cfg.maxP}"></div><div><div class="field-label">Color</div><input class="input" id="rm-c" type="number" value="${cfg.maxColor}"></div><div><div class="field-label">Aspect</div><input class="input" id="rm-a" type="number" step="0.05" value="${cfg.maxAspect}"></div></div><label style="display:flex;gap:8px;align-items:center;font-size:12.5px"><input type="checkbox" id="rm-vdb" ${cfg.addToVaultDb?'checked':''}><span>Добавлять в archivarius.db (если папка в Vault)</span></label><button class="btn primary btn-save-center" id="rm-scan" ${busy?'disabled':''}>${busy?'Работа...':'Найти совпадения'}</button>`;
    const pr=box.querySelector('#rm-presets');
    [['strict','Точные'],['balance','Похожие'],['soft','Серии'],['extra','Мягкий+']].forEach(([id,lbl])=>{const b=document.createElement('button');b.className='btn sm'+(cfg.preset===id?' active':'');b.textContent=lbl;b.onclick=async()=>{const v=PRESETS[id];cfg={...cfg,preset:id,maxD:v[0],maxP:v[1],maxColor:v[2],maxAspect:v[3]};await api.settings.savePluginConfig('remini',cfg);render();};pr.appendChild(b);});
    const readCfg=async()=>{cfg={...cfg,reminiDir:box.querySelector('#rm-dir').value.trim(),maxD:Number(box.querySelector('#rm-d').value)||7,maxP:Number(box.querySelector('#rm-p').value)||8,maxColor:Number(box.querySelector('#rm-c').value)||30,maxAspect:Number(box.querySelector('#rm-a').value)||1.25,addToVaultDb:box.querySelector('#rm-vdb').checked};await api.settings.savePluginConfig('remini',cfg);};
    box.querySelector('#rm-scan').onclick=async()=>{await readCfg();await findMatches();};
    page.appendChild(box);
    if(statusMsg){const st=document.createElement('div');st.style.cssText='font-size:12px;color:#93c5fd;padding:0 2px';st.textContent=statusMsg;page.appendChild(st);}
    if(unindexed.length){const u=document.createElement('div');u.style.cssText='font-size:11px;color:#fbbf24';u.textContent=`Нет в dup_cache (сначала просканируйте Remini_ в Поиске дублей): ${unindexed.slice(0,5).join(', ')}${unindexed.length>5?'...':''}`;page.appendChild(u);}
    const selCnt=matches.filter(m=>m.checked).length;
    if(matches.length){
      const go=document.createElement('button');go.className='btn primary btn-save-center';go.disabled=busy||!selCnt;go.textContent=`Перенести выбранные (${selCnt})`;go.onclick=executeMoves;page.appendChild(go);
      for(const m of matches){
        const h=m.hits[m.pickIdx], d=h.dup, target=`${splitName(d.name).stem} remini.${splitName(m.rem.name).ext}`;
        const card=document.createElement('div');card.className='settings-section';card.style.gap='6px';
        card.innerHTML=`<div style="display:flex;gap:8px;align-items:center"><input type="checkbox" ${m.checked?'checked':''}><img src="${window.Native.mediaUrl(m.rem.path,200,m.rem.size+'_'+m.rem.mtime)}" style="width:48px;height:48px;object-fit:cover;border-radius:6px"><img src="${window.Native.mediaUrl(d.path,200,d.size+'_'+d.mtime)}" style="width:48px;height:48px;object-fit:cover;border-radius:6px"><div style="min-width:0;flex:1;font-size:11px;word-break:break-all"><b>${esc(m.rem.name)}</b><br>→ <b>${esc(target)}</b><br><span style="color:var(--muted)">${esc(d.dir)} · d=${h.dd} p=${h.pd} c=${h.cd}</span></div></div>`;
        card.querySelector('input').onchange=ev=>{m.checked=ev.target.checked;render();};
        card.querySelectorAll('img').forEach(im=>{im.onclick=()=>api.viewer?.open({name:m.rem.name,path:m.rem.path},[{name:m.rem.name,path:m.rem.path},{name:d.name,path:d.path}]);});
        if(m.hits.length>1){const sl=document.createElement('select');sl.className='input';m.hits.forEach((x,i)=>{const o=document.createElement('option');o.value=i;o.selected=i===m.pickIdx;o.textContent=`${x.dup.dir}/${x.dup.name} (d=${x.dd} p=${x.pd} c=${x.cd})`;sl.appendChild(o);});sl.onchange=ev=>{m.pickIdx=Number(ev.target.value);render();};card.appendChild(sl);}
        page.appendChild(card);
      }
    }
    hostEl.appendChild(page);
  }
  api.screens.register({id:'remini',title:'Remini_',icon:'✨',order:60,mount:async h=>{hostEl=h;cfg.reminiDir=await detectReminiDir();render();},unmount:()=>{hostEl=null;}});
}
