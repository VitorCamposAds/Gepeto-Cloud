(function(){
'use strict';

const SESSION_KEY='oficina_gepeto_live_session_id_v1';

function clean(value){return String(value??'').trim()}
function normalize(value){return clean(value).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().replace(/\s+/g,' ').trim()}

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

const sessionId=getSessionId();
const cloudConfig=window.GEPETO_CLOUD_CONFIG||{};
const cloudEnabled=Boolean(cloudConfig.enabled&&cloudConfig.apiBase);
const apiBase=clean(cloudConfig.apiBase).replace(/\/$/,'');

if(!cloudEnabled)return;

let applyingRemote=false;
let lastLocalInteractionAt=0;
let lastActionPayload=null;
let lastAppliedSig='';
let pushTimer=null;

function markLocalInteraction(){
  if(applyingRemote)return;
  lastLocalInteractionAt=Date.now();
}

function getSelectorForElement(el){
  if(!el||el.nodeType!==1)return '';
  if(el.id)return '#'+CSS.escape(el.id);
  if(el.dataset?.view)return '.nav button[data-view="'+el.dataset.view.replace(/"/g,'')+'"]';
  if(el.dataset?.biPage!=null)return '.bi-page-tab[data-bi-page="'+String(el.dataset.biPage).replace(/"/g,'')+'"]';
  if(el.dataset?.biQuick!=null)return '[data-bi-quick="'+String(el.dataset.biQuick).replace(/"/g,'')+'"]';
  return '';
}

function currentActiveView(){
  const activeNav=document.querySelector('.nav button.active');
  if(activeNav?.dataset?.view)return clean(activeNav.dataset.view);
  const activeView=document.querySelector('.view.active');
  return clean(activeView?.id||'');
}

function currentBiPage(){
  const activeTab=document.querySelector('.bi-page-tab.active');
  return activeTab?.dataset?.biPage!=null?clean(activeTab.dataset.biPage):'';
}

function buildSnapshot(extra={}){
  return {
    sessionId,
    scenarioVersion:window.GEPETO_SCENARIO_VERSION||'2027_1',
    actor:clean(document.getElementById('scenario4LiveResponsible')?.value)||'Usuário online',
    activeView:currentActiveView(),
    biPage:currentBiPage(),
    scenarioSelect:clean(document.getElementById('allocationScenario')?.value),
    campusFilter:clean(document.getElementById('scenarioAllocationCampus')?.value),
    statusFilter:clean(document.getElementById('scenarioAllocationStatus')?.value),
    searchQuery:clean(document.getElementById('scenarioAllocationSearch')?.value),
    draftSlotLabel:clean(document.getElementById('scenario4LiveSlot')?.value),
    draftProfessorLabel:clean(document.getElementById('scenario4LiveProfessor')?.value),
    ...extra
  };
}

async function sendPresence(extra={}){
  if(applyingRemote)return;
  try{
    const payload=buildSnapshot(extra);
    const res=await fetch(apiBase+'/scenario4/presence',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify(payload)
    });
    if(!res.ok)return;
    const data=await res.json().catch(()=>null);
    if(Array.isArray(data?.presence))applyRemoteSessions(data.presence);
  }catch(_){}
}

function schedulePresence(extra={}){
  if(applyingRemote)return;
  if(extra.actionType){
    lastActionPayload={...extra,actionAt:Date.now()};
  }
  clearTimeout(pushTimer);
  pushTimer=setTimeout(()=>{
    const pendingAction=lastActionPayload;
    lastActionPayload=null;
    sendPresence(pendingAction||{});
  },120);
}

function hasActiveTypingOrDraft(){
  if(Date.now()-lastLocalInteractionAt<2500)return true;
  const active=document.activeElement;
  if(active&&(active.tagName==='INPUT'||active.tagName==='TEXTAREA'||active.tagName==='SELECT'))return true;
  return false;
}

function applyRemoteSessions(sessions){
  if(!Array.isArray(sessions))return;
  const others=sessions.filter(s=>s&&s.sessionId&&s.sessionId!==sessionId);
  if(!others.length)return;
  const leader=others[0];

  const sig=[
    leader.sessionId,
    leader.updatedAt||'',
    leader.activeView||'',
    leader.biPage||'',
    leader.scenarioSelect||'',
    leader.campusFilter||'',
    leader.statusFilter||'',
    leader.searchQuery||'',
    leader.draftSlotLabel||'',
    leader.draftProfessorLabel||'',
    leader.actionType||'',
    leader.actionSelector||'',
    leader.actionValue||'',
    leader.actionAt||''
  ].join('|');

  if(sig===lastAppliedSig)return;
  lastAppliedSig=sig;

  applyingRemote=true;
  try{
    if(clean(leader.activeView)&&currentActiveView()!==clean(leader.activeView)){
      const navBtn=document.querySelector('.nav button[data-view="'+clean(leader.activeView).replace(/"/g,'')+'"]');
      if(navBtn)navBtn.click();
    }

    if(clean(leader.biPage)&&currentBiPage()!==clean(leader.biPage)){
      const biTab=document.querySelector('.bi-page-tab[data-bi-page="'+clean(leader.biPage).replace(/"/g,'')+'"]');
      if(biTab)biTab.click();
    }

    const scenarioSel=document.getElementById('allocationScenario');
    if(scenarioSel&&clean(leader.scenarioSelect)&&scenarioSel.value!==clean(leader.scenarioSelect)){
      scenarioSel.value=clean(leader.scenarioSelect);
      scenarioSel.dispatchEvent(new Event('change',{bubbles:true}));
    }

    if(leader.actionType==='click'&&clean(leader.actionSelector)){
      const target=document.querySelector(leader.actionSelector);
      if(target&&!target.closest('.nav')&&!target.classList.contains('bi-page-tab')){
        target.click();
      }
    }

    if(!hasActiveTypingOrDraft()){
      const setField=(id,val,evt='input')=>{
        const el=document.getElementById(id);
        if(!el||val===undefined)return;
        if(el.tagName==='SELECT'){
          const targetVal=clean(val);
          const opt=!targetVal?el.options[0]:[...el.options].find(o=>normalize(o.value)===normalize(targetVal)||o.value===targetVal);
          if(opt&&el.value!==opt.value){
            el.value=opt.value;
            el.dispatchEvent(new Event('change',{bubbles:true}));
          }
        }else if(el.value!==String(val)){
          el.value=String(val);
          el.dispatchEvent(new Event(evt,{bubbles:true}));
        }
      };

      setField('scenarioAllocationCampus',leader.campusFilter,'change');
      setField('scenarioAllocationStatus',leader.statusFilter,'change');
      setField('scenarioAllocationSearch',leader.searchQuery,'input');
      setField('scenario4LiveSlot',leader.draftSlotLabel,'input');
      setField('scenario4LiveProfessor',leader.draftProfessorLabel,'input');
    }
  }finally{
    setTimeout(()=>{applyingRemote=false;},60);
  }
}

document.addEventListener('click',event=>{
  if(applyingRemote)return;
  const el=event.target.closest('button, a, [data-view], [data-bi-page], [data-bi-quick]');
  if(!el)return;
  markLocalInteraction();
  const selector=getSelectorForElement(el);
  schedulePresence(selector?{actionType:'click',actionSelector:selector}:{});
},true);

document.addEventListener('change',event=>{
  if(applyingRemote)return;
  markLocalInteraction();
  const el=event.target;
  const selector=getSelectorForElement(el);
  schedulePresence(selector?{actionType:'change',actionSelector:selector,actionValue:el.value}:{});
},true);

document.addEventListener('input',event=>{
  if(applyingRemote)return;
  markLocalInteraction();
  const el=event.target;
  const selector=getSelectorForElement(el);
  schedulePresence(selector?{actionType:'input',actionSelector:selector,actionValue:el.value}:{});
},true);

setInterval(()=>{
  if(document.hidden||applyingRemote)return;
  sendPresence();
},2500);

setTimeout(()=>sendPresence(),500);
})();
