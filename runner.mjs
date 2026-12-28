import {incidents} from './alerts.mjs';
import {extendedProbe} from './extended.mjs';
import {updateRollups,burnAlerts,coverageHealth,coverageAlerts} from './service-objectives.mjs';
import {deliverNotifications} from './notifications.mjs';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';

// The repository contains only generic code. Targets and encryption keys are secrets.
try{
  const targets=JSON.parse(process.env.CHECK_TARGETS||'null');
  const key=Buffer.from(process.env.SNAPSHOT_KEY||'','base64url');
  const repo=process.env.GITHUB_REPOSITORY,token=process.env.GH_TOKEN;
  if(!Array.isArray(targets)||!targets.length||key.length!==32||!repo||!token)throw Error();
  const headers={Authorization:'Bearer '+token,Accept:'application/vnd.github+json','User-Agent':'scheduled-check-runner','X-GitHub-Api-Version':'2022-11-28'};
  const base='https://api.github.com/repos/'+repo;
  let response=await fetch(base+'/releases/tags/current',{headers});
  if(response.status===404){
    response=await fetch(base+'/releases',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({tag_name:'current',name:'Current encrypted snapshot',body:'Authenticated encrypted data.',prerelease:true})});
  }
  if(!response.ok)throw Error();
  const release=await response.json();
  const assets=(release.assets||[]).filter(a=>/^snapshot-[ab]\.bin$/.test(a.name)).sort((a,b)=>b.created_at.localeCompare(a.created_at));
  let previous={history:[]};
  for(const asset of assets){
    try{
      const r=await fetch(base+'/releases/assets/'+asset.id,{headers:{...headers,Accept:'application/octet-stream'}});
      if(!r.ok)continue;
      const bytes=Buffer.from(await r.arrayBuffer()),dec=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
      dec.setAuthTag(bytes.subarray(-16));
      previous=JSON.parse(gunzipSync(Buffer.concat([dec.update(bytes.subarray(12,-16)),dec.final()])).toString());
      break;
    }catch{}
  }
  if(assets.length&&!previous.checkedAt)throw Error();
  // Two staggered schedules reduce gaps when a GitHub schedule is delayed.
  if(process.env.GITHUB_EVENT_NAME==='schedule'&&Date.now()-previous.checkedAt<270000){
    console.log('A recent snapshot is already available.');process.exit(0);
  }
  const checkedAt=Date.now();
  const results=await Promise.all(targets.filter(t=>!["journey","seo","posture"].includes(t.kind)).map(async t=>{
    const start=Date.now();let status=0,ok=false,release='';
    try{
      const r=await fetch(t.url,{signal:AbortSignal.timeout(15000),headers:{'User-Agent':'Scheduled-Checks/1.0','Cache-Control':'no-cache',...(t.origin?{Origin:t.origin}:{})}});
      status=r.status;ok=r.ok;
      if(t.kind==='protected-api'){const d=await r.json();ok=r.status===401&&d.error?.code==='unauthorized';}
      else if(t.kind==='api'){const d=await r.json();ok=ok&&d.status==='ok'&&(!t.environment||d.environment===t.environment);if(/^[a-f0-9]{40}$/.test(d.release?.commit||''))release=d.release.commit;}
      else await r.body?.cancel();
    }catch{ok=false;}
    return {id:t.id,status,ok,ms:Date.now()-start,release};
  }));
  const extras={...(previous.extras||{})};
  for(const kind of ['journey','seo','posture']){
    const interval=kind==='journey'?15*60000:12*3600000;
    if(!extras[kind]||checkedAt-extras[kind].at>=interval){
      const values=await Promise.all(targets.filter(t=>t.kind===kind).map(extendedProbe));
      if(values.length)extras[kind]={at:checkedAt,results:values,
        history:[...(extras[kind]?.history||[]),{at:checkedAt,results:values}].filter(x=>x.at>checkedAt-48*3600000)};
    }
  }
  const history=[...(previous.history||[]),{at:checkedAt,results}].filter(x=>x.at>checkedAt-48*3600000);
  const rollups=updateRollups(previous.rollups,previous.rollups?[{at:checkedAt,results}]:history,checkedAt);
  const burn=burnAlerts({history},checkedAt,Object.fromEntries(targets.filter(t=>t.objective).map(t=>[t.id,t.objective])));
  const quality=coverageAlerts(coverageHealth({history,rollups},targets.filter(t=>!['journey','seo','posture'].includes(t.kind)).map(t=>t.id),checkedAt),previous.coverageAlerts);
  const qualityChanges=[
    ...Object.keys(quality).filter(id=>!previous.coverageAlerts?.[id]).map(id=>({id,at:checkedAt,state:'open',reason:'monitoring-coverage'})),
    ...Object.keys(previous.coverageAlerts||{}).filter(id=>!quality[id]).map(id=>({id,at:checkedAt,state:'recovered',reason:'monitoring-coverage'}))
  ];
  const changes=incidents({history,extras}).events.filter(e=>e.at===checkedAt);
  const burnChanges=Object.entries(burn).filter(([id,level])=>previous.burn?.[id]!==level)
    .map(([id,level])=>({id,at:checkedAt,state:'burn-alert',reason:level}));
  const events=[...changes,...burnChanges,...qualityChanges].map(e=>({...e,id:e.id,eventId:[e.id,e.at,e.state,e.reason].join(':')}));
  // Use the event identity for retry deduplication while retaining the service ID.
  const notification=await deliverNotifications(previous.notification,events.map(e=>({...e,service:e.id,id:e.eventId})),process.env,checkedAt);
  const plain=gzipSync(Buffer.from(JSON.stringify({checkedAt,results,history,extras,rollups,burn,coverageAlerts:quality,notification})));
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  const encrypted=Buffer.concat([iv,cipher.update(plain),cipher.final(),cipher.getAuthTag()]);
  const name=assets[0]?.name==='snapshot-a.bin'?'snapshot-b.bin':'snapshot-a.bin';
  const old=assets.find(a=>a.name===name);
  if(old){const r=await fetch(base+'/releases/assets/'+old.id,{method:'DELETE',headers});if(!r.ok)throw Error();}
  const upload=await fetch('https://uploads.github.com/repos/'+repo+'/releases/'+release.id+'/assets?name='+name,
    {method:'POST',headers:{...headers,'Content-Type':'application/octet-stream'},body:encrypted});
  if(!upload.ok)throw Error();
  console.log('Encrypted snapshot published.');
  const opened=changes.filter(e=>e.state==='open');
  const newBurn=Object.entries(burn).some(([id,level])=>previous.burn?.[id]!==level);
  if(opened.length||newBurn||qualityChanges.some(e=>e.state==='open')||notification.pending.length){console.error('A monitoring incident, error-budget burn alert, coverage gap or notification delivery needs attention. Review the restricted operations dashboard.');process.exitCode=1;}
}catch{console.error('Scheduled check failed. Inspect configuration and service availability.');process.exitCode=1;}
