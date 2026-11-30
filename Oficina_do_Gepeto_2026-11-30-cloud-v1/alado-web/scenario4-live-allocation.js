(function(){
'use strict';

const DAY_ORDER={SEG:1,TER:2,QUA:3,QUI:4,SEX:5,SAB:6,DOM:7};
const STORAGE_PREFIX='oficina_gepeto_cenario4_indicacoes_manuais_v1';
const SESSION_KEY='oficina_gepeto_live_session_id_v1';

function clean(value){return String(value??'').trim()}
function number(value){const result=Number(value);return Number.isFinite(result)?result:0}
function normalize(value){return clean(value).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/\s+/g,' ').trim()}
function clone(value){return JSON.parse(JSON.stringify(value))}
function escapeHtml(value){return clean(value).replace(/[&<>'"]/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char]))}
function escapeXml(value){return clean(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[char]))}
function statusKey(row){return normalize(row?.status)}
function isIndicated(row){return statusKey(row)==='INDICADO'}
function isUnassigned(row){return statusKey(row)==='SEM INDICACAO'}
function isOutside(row){return statusKey(row)==='FORA DO ESCOPO'}
function isDigital(row){return normalize(row?.modality).includes('DIGITAL')||normalize(row?.typeCH).includes('DIGITAL')}
function turns(row){return [...new Set((row?.turns||[]).map(value=>normalize(value)).filter(Boolean))]}
function days(row){return [...new Set((row?.days||[]).map(value=>normalize(value)).filter(Boolean))]}
function registrationsMatch(left,right){return clean(left).replace(/\D/g,'').replace(/^0+/,'')===clean(right).replace(/\D/g,'').replace(/^0+/,'')}

function getSessionId(){
  try{
    let id=sessionStorage.getItem(SESSION_KEY);
    if(!id){
      id='SES-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8);
      sessionStorage.setItem(SESSION_KEY,id);
    }
    return id;
  }catch(_){
    return 'SES-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8);
  }
}

function downloadBlob(name,content,type){
  const blob=new Blob([content],{type});
  const url=URL.createObjectURL(blob);
  const anchor=document.createElement('a');
  anchor.href=url;anchor.download=name;document.body.appendChild(anchor);anchor.click();anchor.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1500);
}

function createController(options){
  const allocationData=options.allocationData;
  const facultyData=options.facultyData||{};
  const scenario=(allocationData?.scenarios||[]).find(item=>item?.meta?.id==='cenario_4_coordenacao');
  if(!scenario)return null;

  const cloudConfig=window.GEPETO_CLOUD_CONFIG||{};
  const cloudEnabled=Boolean(cloudConfig.enabled&&cloudConfig.apiBase);
  const apiBase=clean(cloudConfig.apiBase).replace(/\/$/,'');
  const sessionId=getSessionId();
  const baseline={assignments:clone(scenario.assignments||[]),teachers:clone(scenario.teachers||[]),summary:clone(scenario.summary||{})};
  const storageKey=STORAGE_PREFIX+'_'+normalize(scenario.meta.version||'sem_versao').replace(/[^A-Z0-9]+/g,'_');
  let teacherByRegistration=new Map((scenario.teachers||[]).map(row=>[clean(row.registration),row]));
  const profileByRegistration=new Map((facultyData.professors||[]).map(row=>[clean(row.matricula),row]));
  const candidatesByRegistration=new Map();
  for(const candidate of facultyData.candidates||[]){
    const registration=clean(candidate.matricula);
    if(!candidatesByRegistration.has(registration))candidatesByRegistration.set(registration,[]);
    candidatesByRegistration.get(registration).push(candidate);
  }
  const resilienceTarget=new Map();
  const secondReductionTarget=new Map();
  for(const teacher of scenario.teachers||[]){
    const registration=clean(teacher.registration);
    resilienceTarget.set(registration,Math.max(number(teacher.chIdealResilience2027_1),number(teacher.ch2027_1)+number(teacher.resilienceCH2027_1)));
    secondReductionTarget.set(registration,number(teacher.ch2027_1)+number(teacher.twoConsecutiveReductionCH2027_1));
  }

  let events=[];
  let presenceSessions=[];
  let currentScenario=scenario;
  let repaint=()=>{};
  let slotLabelToId=new Map();
  let professorLabelToRegistration=new Map();
  let lastValidation=null;
  let storageAvailable=true;
  let serverRevision=0;
  let cloudBusy=false;
  let cloudMessage='';
  let lastCloudSync=0;
  let presenceDebounce=null;
  let localActivityAt=0;
  let lastMirroredSignature='';

  const elements={
    panel:document.getElementById('scenario4LiveAllocation'),
    slot:document.getElementById('scenario4LiveSlot'),
    slotOptions:document.getElementById('scenario4LiveSlotOptions'),
    professor:document.getElementById('scenario4LiveProfessor'),
    professorOptions:document.getElementById('scenario4LiveProfessorOptions'),
    responsible:document.getElementById('scenario4LiveResponsible'),
    reason:document.getElementById('scenario4LiveReason'),
    validation:document.getElementById('scenario4LiveValidation'),
    apply:document.getElementById('scenario4LiveApply'),
    undo:document.getElementById('scenario4LiveUndo'),
    reset:document.getElementById('scenario4LiveReset'),
    sync:document.getElementById('scenario4LiveSync'),
    mode:document.getElementById('scenario4LiveMode'),
    audit:document.getElementById('scenario4LiveAudit'),
  };

  function markLocalActivity(){
    localActivityAt=Date.now();
  }

  function hasRecentLocalDraft(){
    if(Date.now()-localActivityAt<6000)return true;
    const activeEl=document.activeElement;
    if(activeEl&&(activeEl===elements.slot||activeEl===elements.professor||activeEl===elements.responsible||activeEl===elements.reason))return true;
    return Boolean(clean(elements.slot?.value)||clean(elements.professor?.value));
  }

  function currentActiveView(){
    const activeNav=document.querySelector('.nav button.active');
    if(activeNav?.dataset?.view)return clean(activeNav.dataset.view);
    const activeView=document.querySelector('.view.active');
    return clean(activeView?.id||'');
  }

  function currentBiPage(){
    const activeTab=document.querySelector('.bi-page-tab.active');
    if(activeTab?.dataset?.biPage!=null)return clean(activeTab.dataset.biPage);
    return '';
  }

  function mirrorRemoteActivity(){
    if(!cloudEnabled)return;
    const others=presenceSessions.filter(item=>item.sessionId!==sessionId);
    if(!others.length)return;
    const activeLeader=others[0];
    if(!activeLeader)return;

    const sig=[
      activeLeader.sessionId,
      activeLeader.updatedAt||'',
      activeLeader.activeView||'',
      activeLeader.biPage||'',
      activeLeader.scenarioSelect||'',
      activeLeader.campusFilter||'',
      activeLeader.statusFilter||'',
      activeLeader.searchQuery||'',
      activeLeader.draftSlotLabel||'',
      activeLeader.draftProfessorLabel||''
    ].join('|');
    if(sig===lastMirroredSignature)return;
    lastMirroredSignature=sig;

    let uiChanged=false;

    if(clean(activeLeader.activeView)&&currentActiveView()!==clean(activeLeader.activeView)){
      const navBtn=document.querySelector('.nav button[data-view="'+activeLeader.activeView.replace(/"/g,'')+'"]');
      if(navBtn){navBtn.click();uiChanged=true;}
    }

    if(clean(activeLeader.biPage)&&currentBiPage()!==clean(activeLeader.biPage)){
      const biTab=document.querySelector('.bi-page-tab[data-bi-page="'+activeLeader.biPage.replace(/"/g,'')+'"]');
      if(biTab){biTab.click();uiChanged=true;}
    }

    const scenarioEl=document.getElementById('allocationScenario');
    if(scenarioEl&&clean(activeLeader.scenarioSelect)&&scenarioEl.value!==clean(activeLeader.scenarioSelect)){
      scenarioEl.value=clean(activeLeader.scenarioSelect);
      scenarioEl.dispatchEvent(new Event('change',{bubbles:true}));
      uiChanged=true;
    }

    const campusEl=document.getElementById('scenarioAllocationCampus');
    const statusEl=document.getElementById('scenarioAllocationStatus');
    const searchEl=document.getElementById('scenarioAllocationSearch');

    if(campusEl&&campusEl.value!==clean(activeLeader.campusFilter)){
      const targetVal=clean(activeLeader.campusFilter);
      const opt=!targetVal?campusEl.options[0]:[...campusEl.options].find(o=>normalize(o.value)===normalize(targetVal));
      if(opt){campusEl.value=opt.value;uiChanged=true;}
    }
    if(statusEl&&statusEl.value!==clean(activeLeader.statusFilter)){
      statusEl.value=clean(activeLeader.statusFilter);
      uiChanged=true;
    }
    if(searchEl&&searchEl.value!==clean(activeLeader.searchQuery)&&document.activeElement!==searchEl){
      searchEl.value=clean(activeLeader.searchQuery);
      uiChanged=true;
    }

    if(!hasRecentLocalDraft()){
      if(elements.slot&&elements.slot.value!==clean(activeLeader.draftSlotLabel)){
        elements.slot.value=clean(activeLeader.draftSlotLabel);
      }
      if(elements.professor&&elements.professor.value!==clean(activeLeader.draftProfessorLabel)){
        elements.professor.value=clean(activeLeader.draftProfessorLabel);
      }
      renderValidation();
    }

    if(uiChanged)repaint();
  }

  function ensurePresenceBox(){
    if(!elements.panel)return null;
    let box=document.getElementById('scenario4LivePresenceBox');
    if(!box){
      box=document.createElement('div');
      box.id='scenario4LivePresenceBox';
      box.style.cssText='margin:12px 0 0;padding:12px 14px;border-radius:10px;border:1px solid #bfd9cc;background:#f2faf6;font-size:12px;line-height:1.45;';
      if(elements.validation)elements.validation.insertAdjacentElement('afterend',box);
      else elements.panel.appendChild(box);
    }
    return box;
  }

  function renderPresence(){
    const box=ensurePresenceBox();
    if(!box)return;
    if(!cloudEnabled){
      box.style.display='none';
      return;
    }
    box.style.display='block';
    const others=presenceSessions.filter(item=>item.sessionId!==sessionId);
    const totalOnline=Math.max(1,presenceSessions.length);
    if(!others.length){
      box.innerHTML='<b>Tela compartilhada ao vivo ('+totalOnline+' navegador conectado):</b> Apenas você está nesta tela agora. Quando outro usuário abrir o sistema, mudar de página ou escolher um professor/filtro, esta tela acompanha.';
      return;
    }
    const items=others.map(item=>{
      const actor=escapeHtml(item.actor||'Usuário online');
      const scopeParts=[];
      if(item.activeView)scopeParts.push('Tela: <b>'+escapeHtml(item.activeView)+'</b>');
      if(item.campusFilter)scopeParts.push('Unidade: <b>'+escapeHtml(item.campusFilter)+'</b>');
      if(item.statusFilter)scopeParts.push('Situação: <b>'+escapeHtml(item.statusFilter)+'</b>');
      if(item.searchQuery)scopeParts.push('Busca: <b>"'+escapeHtml(item.searchQuery)+'"</b>');
      let draftHtml='navegando na tela';
      if(item.draftSlotLabel||item.draftProfessorLabel){
        const badgeColor=item.draftValidationStatus==='bad'?'#b91c1c':item.draftValidationStatus==='warn'?'#b45309':'#15803d';
        draftHtml='escolhendo '+(item.draftSlotLabel?'turma <b>'+escapeHtml(item.draftSlotLabel)+'</b>':'')+(item.draftProfessorLabel?' → professor <b>'+escapeHtml(item.draftProfessorLabel)+'</b>':'');
        if(item.draftValidationSummary){
          draftHtml+=' <span style="display:inline-block;margin-left:4px;padding:1px 7px;border-radius:999px;background:#fff;border:1px solid '+badgeColor+';color:'+badgeColor+';font-weight:700;font-size:11px;">'+escapeHtml(item.draftValidationSummary)+'</span>';
        }
      }
      const scopeText=scopeParts.length?' ('+scopeParts.join(' · ')+')':'';
      return '<li style="margin:4px 0;"><b>'+actor+'</b>'+scopeText+': '+draftHtml+'</li>';
    }).join('');
    box.innerHTML='<b>Tela compartilhada ao vivo ('+totalOnline+' navegador(es) conectado(s)):</b><ul style="margin:6px 0 0 18px;padding:0;">'+items+'</ul>';
  }

  function buildPresencePayload(){
    const validation=lastValidation||validate();
    const status=validation.errors.length?'bad':validation.warnings.length?'warn':'ok';
    let summary='';
    if(validation.row||validation.teacher){
      if(validation.errors.length)summary='Bloqueio: '+validation.errors[0];
      else if(validation.warnings.length)summary='Alerta: '+validation.warnings[0];
      else summary='Pronto para confirmar';
    }
    return {
      sessionId,
      scenarioVersion:scenario.meta.version,
      actor:clean(elements.responsible?.value)||'Usuário online',
      activeView:currentActiveView(),
      biPage:currentBiPage(),
      scenarioSelect:clean(document.getElementById('allocationScenario')?.value),
      campusFilter:clean(document.getElementById('scenarioAllocationCampus')?.value),
      statusFilter:clean(document.getElementById('scenarioAllocationStatus')?.value),
      searchQuery:clean(document.getElementById('scenarioAllocationSearch')?.value),
      draftSlotLabel:clean(elements.slot?.value),
      draftProfessorLabel:clean(elements.professor?.value),
      draftValidationStatus:status,
      draftValidationSummary:summary,
    };
  }

  async function pushPresence(){
    if(!cloudEnabled)return;
    try{
      const payload=await apiRequest('/scenario4/presence',{method:'POST',body:JSON.stringify(buildPresencePayload())});
      if(Array.isArray(payload?.presence)){
        presenceSessions=payload.presence;
        renderPresence();
        mirrorRemoteActivity();
      }
    }catch(_){}
  }

  function schedulePresencePush(){
    if(!cloudEnabled)return;
    markLocalActivity();
    clearTimeout(presenceDebounce);
    presenceDebounce=setTimeout(()=>pushPresence(),200);
  }

  function restoreBaseline(){
    scenario.assignments=clone(baseline.assignments);
    scenario.teachers=clone(baseline.teachers);
    scenario.summary=clone(baseline.summary);
    teacherByRegistration=new Map((scenario.teachers||[]).map(row=>[clean(row.registration),row]));
  }

  function replayEvents(nextEvents){
    restoreBaseline();
    events=Array.isArray(nextEvents)?nextEvents:[];
    let ignored=0;
    for(const event of events)if(!applyEvent(event))ignored++;
    recompute();refreshOptions();renderAudit();renderValidation();
    if(ignored)cloudMessage=ignored+' alteração(ões) não puderam ser reaplicadas à fotografia atual e exigem auditoria.';
  }

  function readStorage(){
    if(cloudEnabled)return;
    try{
      const saved=JSON.parse(localStorage.getItem(storageKey)||'{}');
      events=Array.isArray(saved.events)?saved.events:[];
      if(saved.responsible&&elements.responsible)elements.responsible.value=saved.responsible;
    }catch(_){storageAvailable=false;events=[]}
  }

  function writeStorage(){
    if(cloudEnabled)return;
    try{
      localStorage.setItem(storageKey,JSON.stringify({scenarioVersion:scenario.meta.version,updatedAt:new Date().toISOString(),responsible:clean(elements.responsible?.value),events}));
    }catch(_){storageAvailable=false}
  }

  async function apiRequest(pathname,options={}){
    const response=await fetch(apiBase+pathname,{headers:{'Content-Type':'application/json',...(options.headers||{})},...options});
    const payload=await response.json().catch(()=>({error:'Resposta inválida do servidor.'}));
    if(!response.ok){const error=new Error(payload.error||'Falha de comunicação com o servidor.');error.status=response.status;error.payload=payload;throw error}
    return payload;
  }

  function applyCloudState(payload,shouldRepaint=true){
    serverRevision=number(payload?.revision);
    if(Array.isArray(payload?.presence))presenceSessions=payload.presence;
    lastCloudSync=Date.now();
    replayEvents(payload?.events||[]);
    renderPresence();
    mirrorRemoteActivity();
    if(shouldRepaint)repaint();
  }

  async function syncFromCloud(shouldRepaint=true){
    if(!cloudEnabled||cloudBusy)return;
    cloudBusy=true;
    try{
      await pushPresence();
      const payload=await apiRequest('/scenario4/events?scenarioVersion='+encodeURIComponent(scenario.meta.version));
      const changed=number(payload.revision)!==serverRevision;
      applyCloudState(payload,shouldRepaint&&changed);
      cloudMessage='Sincronizado ao vivo às '+new Date().toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit',second:'2-digit'})+'.';
    }catch(error){cloudMessage='Falha de sincronização: '+error.message}
    finally{cloudBusy=false;renderAudit();renderValidation();renderPresence()}
  }

  async function sendCloudCommand(command,event=null){
    cloudBusy=true;cloudMessage='Salvando alteração compartilhada...';renderAudit();renderValidation();
    try{
      const payload=await apiRequest('/scenario4/commands',{method:'POST',body:JSON.stringify({scenarioVersion:scenario.meta.version,expectedRevision:serverRevision,command,event,actor:clean(elements.responsible?.value)})});
      applyCloudState(payload,true);
      cloudMessage='Alteração compartilhada salva. Revisão '+serverRevision+'.';
      return true;
    }catch(error){
      if(error.status===409&&error.payload?.state){applyCloudState(error.payload.state,true);cloudMessage=error.message}
      else cloudMessage='A alteração não foi salva: '+error.message;
      return false;
    }finally{cloudBusy=false;renderAudit();renderValidation()}
  }

  function slotLabel(row){
    return [row.principalScheduleClass||row.scheduleClasses?.[0]||'Turma não informada',row.uc,row.campus,row.slotId].map(clean).filter(Boolean).join(' — ');
  }

  function professorLabel(teacher){return clean(teacher.professor)+' — '+clean(teacher.registration)}

  function resolveSlot(){
    const value=clean(elements.slot?.value);
    if(!value)return null;
    const id=slotLabelToId.get(value)||value.match(/([A-Z0-9]+-(?:PRE|DIG|HIB|HB)-D\d-[A-Z0-9]+-T\d+)$/i)?.[1]||value;
    return (scenario.assignments||[]).find(row=>clean(row.slotId)===clean(id))||null;
  }

  function resolveTeacher(){
    const value=clean(elements.professor?.value);
    if(!value)return null;
    const direct=professorLabelToRegistration.get(value);
    if(direct)return teacherByRegistration.get(direct)||null;
    const registration=value.match(/(?:—|-)\s*(\d{5,})\s*$/)?.[1];
    if(registration){
      for(const [key,teacher] of teacherByRegistration)if(registrationsMatch(key,registration))return teacher;
    }
    const matches=(scenario.teachers||[]).filter(row=>row.active&&normalize(row.professor)===normalize(value));
    return matches.length===1?matches[0]:null;
  }

  function candidateEvidence(row,registration){
    const codes=new Set([row.ucCode,...(row.ucCodes||[])].map(value=>clean(value)).filter(Boolean));
    const names=new Set([row.uc,...(row.ucNames||[])].map(value=>normalize(value)).filter(Boolean));
    const matches=(candidatesByRegistration.get(clean(registration))||[]).filter(candidate=>codes.has(clean(candidate.codigoUc))||names.has(normalize(candidate.uc))||names.has(normalize(candidate.declaredUc)));
    if(!matches.length)return {found:false,sameHistory:false,text:'Sem aderência vigente ou histórico conciliado para esta UC'};
    const best=[...matches].sort((a,b)=>Number(Boolean(b.sameUcHistory))-Number(Boolean(a.sameUcHistory))||number(b.scoreAnimaAdjusted)-number(a.scoreAnimaAdjusted))[0];
    return {found:true,sameHistory:matches.some(item=>item.sameUcHistory),text:best.evidencia||best.aderencia||'Aderência vigente conciliada',score:number(best.scoreAnimaAdjusted||best.scoreAnima)};
  }

  function availabilityEvidence(row,registration){
    const profile=profileByRegistration.get(clean(registration));
    const windows=profile?.availability||[];
    if(!windows.length)return {compatible:false,text:'Sem disponibilidade renovada registrada'};
    const requiredDays=days(row),requiredTurns=turns(row);
    if(!requiredDays.length||!requiredTurns.length)return {compatible:false,text:'Dia ou turno oficial não informado'};
    const compatible=requiredDays.every(day=>requiredTurns.every(turn=>windows.some(window=>{
      if(normalize(window.day)!==day||normalize(window.shift)!==turn)return false;
      if(isDigital(row))return true;
      const units=(row.campuses?.length?row.campuses:[row.campus]).map(normalize);
      return units.includes(normalize(window.unit));
    })));
    return {compatible,text:compatible?'Disponibilidade renovada compatível com todos os dias e turnos':'Disponibilidade renovada não cobre todos os dias e turnos oficiais'};
  }

  function conflictEvidence(row,registration){
    const requiredDays=days(row),requiredTurns=turns(row);
    for(const other of scenario.assignments||[]){
      if(!isIndicated(other)||!registrationsMatch(other.registration,registration)||other.slotId===row.slotId)continue;
      const sameDay=requiredDays.find(day=>days(other).includes(day));
      const sameTurn=requiredTurns.find(turn=>turns(other).includes(turn));
      if(sameDay&&sameTurn)return {blocked:true,text:'Choque com '+(other.principalScheduleClass||other.uc)+' em '+sameDay+'/'+sameTurn};
      for(const day of requiredDays){
        const position=DAY_ORDER[day];
        if(requiredTurns.includes('MANHA')){
          const previous=Object.keys(DAY_ORDER).find(key=>DAY_ORDER[key]===position-1);
          if(previous&&days(other).includes(previous)&&turns(other).includes('NOITE'))return {blocked:true,text:'Interjornada entre '+previous+' à noite e '+day+' pela manhã'};
        }
        if(requiredTurns.includes('NOITE')){
          const next=Object.keys(DAY_ORDER).find(key=>DAY_ORDER[key]===position+1);
          if(next&&days(other).includes(next)&&turns(other).includes('MANHA'))return {blocked:true,text:'Interjornada entre '+day+' à noite e '+next+' pela manhã'};
        }
      }
    }
    return {blocked:false,text:'Sem choque ou interjornada no nível dia/turno'};
  }

  function validate(){
    const row=resolveSlot(),teacher=resolveTeacher(),errors=[],warnings=[],confirmations=[];
    const replacing=Boolean(row&&isIndicated(row));
    const previousTeacher=replacing?teacherByRegistration.get(clean(row.registration))||null:null;
    if(!row)errors.push('Selecione uma turma/UC pela lista.');
    else{
      if(!isUnassigned(row)&&!isIndicated(row))errors.push('A linha selecionada não permite indicação ou substituição docente.');
      if(isOutside(row)||number(row.paidCH)<=0)errors.push('O componente está fora do escopo ou não possui CH paga.');
      if(!days(row).length||!turns(row).length)errors.push('O horário oficial não possui dia e turno suficientes para validar a indicação.');
      if(replacing)confirmations.push('Professor atual: '+(row.professor||'não identificado')+' ('+(row.registration||'sem matrícula')+').');
    }
    if(!teacher)errors.push('Selecione um professor pelo nome e matrícula da lista.');
    else if(!teacher.active)errors.push('O professor não está ativo na fotografia docente vigente.');
    if(row&&teacher){
      if(replacing&&registrationsMatch(row.registration,teacher.registration))errors.push('O novo professor é o mesmo que já está indicado nesta turma/UC.');
      const conflict=conflictEvidence(row,teacher.registration);
      if(conflict.blocked)errors.push(conflict.text);else confirmations.push(conflict.text);
      const after=number(teacher.ch2027_1)+number(row.paidCH),maximum=number(teacher.maximumCH)||99;
      if(after>maximum+1e-9)errors.push('A alteração elevaria a CH do novo professor para '+after.toLocaleString('pt-BR')+'h, acima do limite de '+maximum.toLocaleString('pt-BR')+'h.');
      else confirmations.push('CH do novo professor após a alteração: '+after.toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2})+'h de '+maximum.toLocaleString('pt-BR')+'h permitidas.');
      if(replacing&&previousTeacher){
        const previousAfter=Math.max(0,number(previousTeacher.ch2027_1)-number(row.paidCH));
        const message='CH do professor atual após a substituição: '+previousAfter.toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2})+'h.';
        if(previousAfter<=1e-9&&number(previousTeacher.ch2026_2)>0)warnings.push(message+' A troca deixará esse docente com CH zerada.');else confirmations.push(message);
      }
      const adherence=candidateEvidence(row,teacher.registration);
      if(!adherence.found)warnings.push(adherence.text);else confirmations.push(adherence.text);
      const availability=availabilityEvidence(row,teacher.registration);
      if(!availability.compatible)warnings.push(availability.text);else confirmations.push(availability.text);
      if(!isDigital(row)&&normalize(teacher.originCampus)&&!(row.campuses?.length?row.campuses:[row.campus]).map(normalize).includes(normalize(teacher.originCampus)))warnings.push('Campus da aula difere do campus originário do professor.');
    }
    if(!clean(elements.responsible?.value))errors.push('Informe o responsável pela alteração.');
    if(!clean(elements.reason?.value))errors.push('Registre a justificativa da alteração manual.');
    return {row,teacher,previousTeacher,replacing,errors,warnings,confirmations,valid:errors.length===0};
  }

  function renderValidation(){
    lastValidation=validate();
    if(elements.apply)elements.apply.disabled=!lastValidation.valid||cloudBusy;
    if(elements.apply)elements.apply.textContent=cloudBusy?'Aguarde...':lastValidation.replacing?'Confirmar substituição':'Confirmar indicação';
    if(!elements.validation)return;
    const tone=lastValidation.errors.length?'bad':lastValidation.warnings.length?'warn':'ok';
    const action=lastValidation.replacing?'Substituição':'Indicação';
    const title=lastValidation.errors.length?action+' bloqueada':lastValidation.warnings.length?action+' possível com alertas auditáveis':action+' pronta para confirmação';
    const lines=[...lastValidation.errors.map(text=>'<li><b>Bloqueio:</b> '+escapeHtml(text)+'</li>'),...lastValidation.warnings.map(text=>'<li><b>Alerta:</b> '+escapeHtml(text)+'</li>'),...lastValidation.confirmations.map(text=>'<li>'+escapeHtml(text)+'</li>')];
    elements.validation.className='scenario-live-validation '+tone;
    elements.validation.innerHTML='<b>'+title+'</b>'+(lines.length?'<ul>'+lines.join('')+'</ul>':'<p>Selecione a turma e o professor para simular o impacto.</p>');
  }

  function applyEvent(event){
    const row=(scenario.assignments||[]).find(item=>clean(item.slotId)===clean(event.slotId));
    const teacher=teacherByRegistration.get(clean(event.registration));
    if(!row||!teacher)return false;
    const replacing=event.operation==='replace'||Boolean(event.previousRegistration);
    if(replacing){
      if(!isIndicated(row)||!registrationsMatch(row.registration,event.previousRegistration))return false;
    }else if(!isUnassigned(row))return false;
    const evidence=candidateEvidence(row,teacher.registration);
    const availability=availabilityEvidence(row,teacher.registration);
    row.status='Indicado';
    row.reason=(replacing?'SUBSTITUIÇÃO MANUAL EM TEMPO REAL':'INDICAÇÃO MANUAL EM TEMPO REAL')+' — '+event.reason;
    row.professor=teacher.professor;
    row.registration=teacher.registration;
    row.sameUCHistory=evidence.sameHistory;
    row.score=evidence.score||number(teacher.scoreAnima);
    row.evidence=evidence.found?evidence.text:'Decisão manual sem aderência conciliada — validar coordenação acadêmica';
    row.selectionPhase=replacing?'substituição manual em tempo real':'indicação manual em tempo real';
    row.availabilityExceptionTag=availability.compatible?'':'EXCEÇÃO MANUAL — VALIDAR DISPONIBILIDADE 2027/1';
    row.adherenceExceptionTag=evidence.found?'':'EXCEÇÃO MANUAL — VALIDAR ADERÊNCIA 2027/1';
    row.coordinationChoice=teacher.professor;
    row.coordinationDecisionSource='Edição manual no cenário 4';
    row.coordinationStatus=replacing?'Substituição manual provisória':'Indicação manual provisória';
    row.coordinationTag=(replacing?'SUBSTITUIÇÃO':'INDICAÇÃO')+' MANUAL EM TEMPO REAL — AUDITADA';
    row.coordinationImplicitGepetoAcceptance=false;
    row.manualAllocation=true;
    row.manualAllocationAt=event.timestamp;
    row.manualAllocationBy=event.responsible;
    row.manualAllocationReason=event.reason;
    row.manualAllocationWarnings=event.warnings||[];
    row.manualAllocationOperation=replacing?'Substituição':'Indicação';
    row.manualPreviousProfessor=event.previousProfessor||'';
    row.manualPreviousRegistration=event.previousRegistration||'';
    row.manualAllocationHistory=[...(row.manualAllocationHistory||[]),event.id];
    return true;
  }

  function recompute(){
    const stateByRegistration=new Map((scenario.teachers||[]).map(teacher=>[clean(teacher.registration),{ch:0,physicalCH:0,digitalCH:0,count:0,campuses:new Set(),physicalByCampus:{},accepted:0,manual:0}]));
    for(const row of scenario.assignments||[]){
      if(!isIndicated(row)||!clean(row.registration))continue;
      const state=stateByRegistration.get(clean(row.registration));
      if(!state)continue;
      const ch=number(row.paidCH);state.ch+=ch;state.count++;state.accepted++;
      if(row.manualAllocation)state.manual++;
      if(isDigital(row))state.digitalCH+=ch;else{
        state.physicalCH+=ch;
        const campuses=row.campuses?.length?row.campuses:[row.campus];
        for(const campus of campuses.filter(Boolean)){
          state.campuses.add(campus);
          state.physicalByCampus[campus]=(state.physicalByCampus[campus]||0)+ch/Math.max(1,campuses.length);
        }
      }
    }
    for(const teacher of scenario.teachers||[]){
      const registration=clean(teacher.registration),state=stateByRegistration.get(registration)||{ch:0,physicalCH:0,digitalCH:0,count:0,campuses:new Set(),physicalByCampus:{},accepted:0,manual:0};
      teacher.ch2027_1=Number(state.ch.toFixed(6));
      teacher.delta=Number((state.ch-number(teacher.ch2026_2)).toFixed(6));
      teacher.loss=Number(Math.max(0,-teacher.delta).toFixed(6));
      teacher.gain=Number(Math.max(0,teacher.delta).toFixed(6));
      teacher.physicalCH=Number(state.physicalCH.toFixed(6));teacher.digitalCH=Number(state.digitalCH.toFixed(6));teacher.componentCount=state.count;
      teacher.physicalCampuses=[...state.campuses].sort((a,b)=>clean(a).localeCompare(clean(b),'pt-BR'));
      teacher.physicalCHByCampus=Object.fromEntries(Object.entries(state.physicalByCampus).map(([key,value])=>[key,Number(value.toFixed(6))]));
      teacher.coordinationAcceptedCount=state.accepted;teacher.manualAllocationCount=state.manual;
      teacher.journeyMinimumMet=state.ch+1e-9>=number(teacher.minimumCH);
      const origin=normalize(teacher.originCampus),originCH=Object.entries(state.physicalByCampus).filter(([campus])=>normalize(campus)===origin).reduce((total,[,value])=>total+value,0);
      teacher.originCampusMajorityMet=state.physicalCH<=1e-9||originCH+1e-9>=state.physicalCH/2;
      teacher.movementStatus2027_1=teacher.delta< -1e-9?'Redução de CH em 2027/1':teacher.delta>1e-9?'Aumento de CH em 2027/1':'CH preservada em 2027/1';
      if(state.ch>1e-9)teacher.zeroReason='';
      else if(number(teacher.ch2026_2)>0&&events.some(event=>registrationsMatch(event.previousRegistration,registration)))teacher.zeroReason='CH zerada após substituição manual no cenário 4';
      const target=resilienceTarget.get(registration)||0;
      teacher.resilienceCH2027_1=Number(Math.max(0,target-state.ch).toFixed(6));teacher.resiliencePending2027_1=teacher.resilienceCH2027_1>1e-9;
      teacher.resilienceStatus=teacher.resiliencePending2027_1?'CH abaixo da referência do estudo legado':'Sem lacuna no estudo legado';
      const secondTarget=secondReductionTarget.get(registration)||0;
      teacher.twoConsecutiveReductionCH2027_1=Number(Math.max(0,secondTarget-state.ch).toFixed(6));teacher.twoConsecutiveReductions2027_1=teacher.twoConsecutiveReductionCH2027_1>1e-9;
    }
    for(const row of scenario.assignments||[]){
      if(!isIndicated(row))continue;
      const teacher=teacherByRegistration.get(clean(row.registration));
      if(teacher){row.teacherCH2026_2=number(teacher.ch2026_2);row.teacherCH2027_1=number(teacher.ch2027_1)}
    }
    const assignments=scenario.assignments||[],positive=assignments.filter(row=>number(row.paidCH)>0),allocatable=positive.filter(row=>!isOutside(row)),indicated=allocatable.filter(isIndicated),unassigned=allocatable.filter(isUnassigned),active=(scenario.teachers||[]).filter(row=>row.active),zero=active.filter(row=>number(row.ch2027_1)<=1e-9),loss=active.filter(row=>number(row.loss)>1e-9),gain=active.filter(row=>number(row.gain)>1e-9),resilience=active.filter(row=>row.resiliencePending2027_1),second=active.filter(row=>row.twoConsecutiveReductions2027_1);
    const sumCH=rows=>rows.reduce((total,row)=>total+number(row.paidCH),0);
    scenario.summary={...scenario.summary,
      officialPaidCH:sumCH(positive),officialComponentSlots:positive.length,allocatablePaidCH:sumCH(allocatable),allocatableSlots:allocatable.length,
      indicatedPaidCH:sumCH(indicated),indicatedSlots:indicated.length,unindicatedPaidCH:sumCH(unassigned),unindicatedSlots:unassigned.length,
      unindicatedPhysicalCH:sumCH(unassigned.filter(row=>!isDigital(row))),unindicatedDigitalCH:sumCH(unassigned.filter(isDigital)),
      coverageCHPercent:sumCH(allocatable)?100*sumCH(indicated)/sumCH(allocatable):0,coverageSlotPercent:allocatable.length?100*indicated.length/allocatable.length:0,
      activeTeachers:active.length,assignedActiveTeachers:active.length-zero.length,zeroCHActiveTeachers:zero.length,zeroCHWithBaselineTeachers:zero.filter(row=>number(row.ch2026_2)>0).length,zeroCHPercent:active.length?100*zero.length/active.length:0,
      totalLossVs2026_2:loss.reduce((total,row)=>total+number(row.loss),0),teachersWithLoss:loss.length,totalGainVs2026_2:gain.reduce((total,row)=>total+number(row.gain),0),teachersWithGain:gain.length,
      totalResilienceCH2027_1:resilience.reduce((total,row)=>total+number(row.resilienceCH2027_1),0),teachersWithResilience2027_1:resilience.length,
      twoConsecutiveReductionCH2027_1:second.reduce((total,row)=>total+number(row.twoConsecutiveReductionCH2027_1),0),teachersWithTwoConsecutiveReductions2027_1:second.length,
      coordinationAllocated:indicated.length,manualAllocationCount:indicated.filter(row=>row.manualAllocation).length,
      coordinationImplicitGepetoAcceptances:indicated.filter(row=>row.coordinationImplicitGepetoAcceptance).length,
      multiCampusPresentialTeachers:active.filter(row=>(row.physicalCampuses||[]).length>1).length,
    };
  }

  function refreshOptions(){
    slotLabelToId=new Map();
    const editable=(scenario.assignments||[]).filter(row=>(isUnassigned(row)||isIndicated(row))&&number(row.paidCH)>0&&!isOutside(row)).sort((a,b)=>clean(a.campus).localeCompare(clean(b.campus),'pt-BR')||clean(a.principalScheduleClass).localeCompare(clean(b.principalScheduleClass),'pt-BR',{numeric:true}));
    const slotOptions=[];
    for(const row of editable){const label=slotLabel(row);slotLabelToId.set(label,row.slotId);slotOptions.push('<option value="'+escapeHtml(label)+'"></option>')}
    if(elements.slotOptions)elements.slotOptions.innerHTML=slotOptions.join('');
    professorLabelToRegistration=new Map();
    const professorOptions=[];
    for(const teacher of (scenario.teachers||[]).filter(row=>row.active).sort((a,b)=>clean(a.professor).localeCompare(clean(b.professor),'pt-BR'))){const label=professorLabel(teacher);professorLabelToRegistration.set(label,clean(teacher.registration));professorOptions.push('<option value="'+escapeHtml(label)+'"></option>')}
    if(elements.professorOptions)elements.professorOptions.innerHTML=professorOptions.join('');
  }

  function renderAudit(){
    if(elements.undo)elements.undo.disabled=!events.length||cloudBusy;
    if(elements.reset)elements.reset.disabled=!events.length||cloudBusy;
    if(elements.sync)elements.sync.disabled=!cloudEnabled||cloudBusy;
    if(elements.mode){elements.mode.textContent=cloudEnabled?'banco compartilhado · revisão '+serverRevision:'alteração local e reversível';elements.mode.className='pill '+(cloudEnabled?'green':'')}
    if(!elements.audit)return;
    const recent=events.slice(-5).reverse();
    const persistence=cloudEnabled?'Alterações compartilhadas com todos os usuários e preservadas no banco central.':storageAvailable?'Alterações preservadas somente neste navegador.':'O navegador não permitiu persistência; exporte o Excel antes de fechar.';
    elements.audit.innerHTML='<b>'+events.length+' alteração(ões) manual(is) ativa(s) nesta versão</b><span>'+persistence+(cloudMessage?' '+escapeHtml(cloudMessage):'')+'</span>'+(recent.length?'<ol>'+recent.map(event=>'<li><b>'+escapeHtml(event.operation==='replace'?'Substituição':'Indicação')+':</b> '+(event.previousProfessor?escapeHtml(event.previousProfessor)+' → ':'')+'<b>'+escapeHtml(event.professor)+'</b> em '+escapeHtml(event.className||event.slotId)+' · '+escapeHtml(new Date(event.timestamp).toLocaleString('pt-BR'))+'</li>').join('')+'</ol>':'');
  }

  async function applyCurrent(){
    lastValidation=validate();
    if(!lastValidation.valid){renderValidation();return}
    const event={
      id:'MANUAL-'+Date.now(),scenarioVersion:scenario.meta.version,slotId:lastValidation.row.slotId,className:lastValidation.row.principalScheduleClass||lastValidation.row.scheduleClasses?.[0]||'',
      uc:lastValidation.row.uc,campus:lastValidation.row.campus,registration:clean(lastValidation.teacher.registration),professor:lastValidation.teacher.professor,
      operation:lastValidation.replacing?'replace':'assign',previousRegistration:lastValidation.replacing?clean(lastValidation.row.registration):'',previousProfessor:lastValidation.replacing?lastValidation.row.professor:'',
      responsible:clean(elements.responsible.value),reason:clean(elements.reason.value),warnings:lastValidation.warnings,timestamp:new Date().toISOString(),
    };
    if(cloudEnabled){
      const saved=await sendCloudCommand('APPLY',event);
      if(!saved)return;
      elements.slot.value='';elements.professor.value='';elements.reason.value='Alteração manual validada no cenário 4';
      renderValidation();schedulePresencePush();return;
    }
    if(!applyEvent(event))return;
    events.push(event);writeStorage();recompute();refreshOptions();renderAudit();
    elements.slot.value='';elements.professor.value='';elements.reason.value='Alteração manual validada no cenário 4';
    renderValidation();repaint();
  }

  function selectSlot(slotId){
    const row=(scenario.assignments||[]).find(item=>clean(item.slotId)===clean(slotId));
    if(!row)return;
    elements.slot.value=slotLabel(row);elements.professor.value='';renderValidation();schedulePresencePush();elements.panel?.scrollIntoView({behavior:'smooth',block:'start'});elements.professor?.focus();
  }

  function bind(){
    for(const element of [elements.slot,elements.professor,elements.responsible,elements.reason]){
      if(element)element.addEventListener('input',()=>{renderValidation();schedulePresencePush()});
    }
    for(const filterId of ['allocationScenario','scenarioAllocationCampus','scenarioAllocationStatus','scenarioAllocationSearch']){
      const el=document.getElementById(filterId);
      if(el){
        el.addEventListener('change',schedulePresencePush);
        el.addEventListener('input',schedulePresencePush);
      }
    }
    document.addEventListener('click',event=>{
      if(event.target.closest('.nav button[data-view], .bi-page-tab[data-bi-page], [data-bi-quick]')){
        setTimeout(()=>schedulePresencePush(),50);
      }
    });
    elements.apply?.addEventListener('click',applyCurrent);
    elements.undo?.addEventListener('click',async()=>{if(!events.length)return;if(cloudEnabled){await sendCloudCommand('UNDO');return}events.pop();writeStorage();location.reload()});
    elements.reset?.addEventListener('click',async()=>{if(!events.length)return;const question=cloudEnabled?'Reiniciar todas as alterações manuais ativas do cenário 4 para todos os usuários? O histórico de auditoria será preservado.':'Descartar todas as indicações manuais salvas neste navegador para o cenário 4?';if(!confirm(question))return;if(cloudEnabled){await sendCloudCommand('RESET');return}try{localStorage.removeItem(storageKey)}catch(_){}location.reload()});
    elements.sync?.addEventListener('click',()=>syncFromCloud(true));
    document.getElementById('scenarioAllocationBody')?.addEventListener('click',event=>{const button=event.target.closest('[data-live-slot]');if(button)selectSlot(button.dataset.liveSlot)});
  }

  function activate(selectedScenario,onChange){
    currentScenario=selectedScenario;repaint=onChange||repaint;
    if(elements.panel)elements.panel.hidden=selectedScenario!==scenario;
    renderAudit();renderValidation();renderPresence();mirrorRemoteActivity();
    if(cloudEnabled){
      schedulePresencePush();
      if(Date.now()-lastCloudSync>number(cloudConfig.syncIntervalMs||3000))syncFromCloud(true);
    }
  }

  function canEdit(selectedScenario,row){return selectedScenario===scenario&&(isUnassigned(row)||isIndicated(row))&&number(row.paidCH)>0&&!isOutside(row)}

  function actionButton(row){return '<button type="button" class="btn small live-allocation-row-action" data-live-slot="'+escapeHtml(row.slotId)+'">'+(isIndicated(row)?'Trocar professor':'Indicar professor')+'</button>'}

  function worksheet(name,headers,rows){
    const cell=value=>'<Cell'+(typeof value==='number'?' ss:StyleID="Number"':'')+'><Data ss:Type="'+(typeof value==='number'?'Number':'String')+'">'+escapeXml(value)+'</Data></Cell>';
    return '<Worksheet ss:Name="'+escapeXml(name)+'"><Table><Row>'+headers.map(cell).join('')+'</Row>'+rows.map(row=>'<Row>'+row.map(cell).join('')+'</Row>').join('')+'</Table></Worksheet>';
  }

  function exportScenario(selectedScenario){
    if(selectedScenario!==scenario)return false;
    const assignmentHeaders=['Turma mãe','Turmas da junção','Campus','Curso','Turno','UC','Código UC','Modalidade','Dias oficiais','CH paga','Professor','Matrícula','Situação','Motivo','Alteração manual','Tipo da alteração','Professor anterior','Matrícula anterior','Responsável','Data da alteração'];
    const assignmentRows=(scenario.assignments||[]).map(row=>[row.principalScheduleClass||'',(row.scheduleClasses||[]).join(' | '),row.campus||'',(row.courses||[]).join(' | '),(row.turns||[]).join(' | '),row.uc||'',row.ucCode||'',row.modality||'',(row.days||[]).join(' | '),number(row.paidCH),row.professor||'',row.registration||'',row.status||'',row.reason||'',row.manualAllocation?'Sim':'Não',row.manualAllocationOperation||'',row.manualPreviousProfessor||'',row.manualPreviousRegistration||'',row.manualAllocationBy||'',row.manualAllocationAt?new Date(row.manualAllocationAt).toLocaleString('pt-BR'):'']);
    const teacherHeaders=['Professor','Matrícula','Campus originário','Regime','CH 2026/2','CH 2027/1','Variação','Perda','Aumento','CH presencial','CH digital','Componentes','Resilição prevista','CH zerada'];
    const teacherRows=(scenario.teachers||[]).filter(row=>row.active).map(row=>[row.professor||'',row.registration||'',row.originCampus||'',row.regime||'',number(row.ch2026_2),number(row.ch2027_1),number(row.delta),number(row.loss),number(row.gain),number(row.physicalCH),number(row.digitalCH),number(row.componentCount),number(row.resilienceCH2027_1),number(row.ch2027_1)<=0?'Sim':'Não']);
    const auditHeaders=['Data','Responsável','Tipo','Turma mãe','UC','Campus','Professor anterior','Matrícula anterior','Novo professor','Nova matrícula','Justificativa','Alertas'];
    const auditRows=events.map(event=>[new Date(event.timestamp).toLocaleString('pt-BR'),event.responsible,event.operation==='replace'?'Substituição':'Indicação',event.className,event.uc,event.campus,event.previousProfessor||'',event.previousRegistration||'',event.professor,event.registration,event.reason,(event.warnings||[]).join(' | ')]);
    const xml='<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Styles><Style ss:ID="Default"><Alignment ss:Vertical="Center"/><Font ss:FontName="Aptos" ss:Size="10"/></Style><Style ss:ID="Number"><NumberFormat ss:Format="0.00"/></Style></Styles>'+worksheet('Indicações',assignmentHeaders,assignmentRows)+worksheet('CH por professor',teacherHeaders,teacherRows)+worksheet('Auditoria manual',auditHeaders,auditRows)+'</Workbook>';
    downloadBlob('Cenario_4_Alocacao_Coordenacao_2027_1_atualizado.xls','\ufeff'+xml,'application/vnd.ms-excel;charset=utf-8');
    return true;
  }

  readStorage();
  for(const event of events)applyEvent(event);
  recompute();refreshOptions();bind();renderAudit();renderValidation();renderPresence();
  if(cloudEnabled){syncFromCloud(true);setInterval(()=>syncFromCloud(true),Math.max(3000,number(cloudConfig.syncIntervalMs||3000)))}

  return {scenario,activate,canEdit,actionButton,selectSlot,exportScenario,recompute,getEvents:()=>events.slice()};
}

window.GEPETO_LIVE_ALLOCATION={createController};
})();
