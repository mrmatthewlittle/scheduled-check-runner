// One observation per five-minute UTC slot. Gaps remain gaps.
export const SLOT_MS=300000;
const DAY=86400000;
const bounds=[100,250,500,1000,2000,3000,5000,10000,15000,Infinity];
export const DEFAULT_TARGET=0.999;

export function updateRollups(previous,history,now) {
  const rollups=structuredClone(previous||{});
  for(const h of [...history].sort((a,b)=>a.at-b.at)){
    if(!Number.isFinite(h.at)||h.at>now||h.at<now-35*DAY)continue;
    const slot=Math.floor(h.at/SLOT_MS),day=new Date(h.at).toISOString().slice(0,10);
    for(const r of h.results||[]){
      if(!r.id||typeof r.ok!=='boolean')continue;
      const s=rollups[r.id]??={firstSlot:slot,lastSlot:-1,days:{}};
      if(slot<=s.lastSlot)continue;
      const d=s.days[day]??={count:0,failed:0,latency:Array(bounds.length).fill(0)};
      d.count++;if(!r.ok)d.failed++;
      if(Number.isFinite(r.ms)&&r.ms>=0)d.latency[bounds.findIndex(b=>r.ms<=b)]++;
      s.lastSlot=slot;
    }
  }
  const cutoff=new Date(now-35*DAY).toISOString().slice(0,10);
  for(const s of Object.values(rollups))for(const day of Object.keys(s.days))if(day<cutoff)delete s.days[day];
  return rollups;
}

function targetFor(target,id){
  const value=typeof target==='number'?target:target?.[id]??DEFAULT_TARGET;
  if(!(value>0&&value<1))throw Error('Invalid availability objective');
  return value;
}
export function objectiveReport(snapshot,now=Date.now(),targets=DEFAULT_TARGET){
  return Object.entries(snapshot?.rollups||{}).map(([id,s])=>{
    const target=targetFor(targets,id);
    // Only complete UTC days plus the current day are available in daily rollups.
    const today=new Date(now).toISOString().slice(0,10);
    const start=Math.floor(now/DAY)*DAY-29*DAY;
    const first=Math.max(s.firstSlot,Math.ceil(start/SLOT_MS));
    const expected=Math.max(1,Math.floor(now/SLOT_MS)-first+1);
    let count=0,failed=0;const latency=Array(bounds.length).fill(0);
    for(const [day,d] of Object.entries(s.days)){
      if(day<new Date(start).toISOString().slice(0,10)||day>today)continue;
      count+=d.count;failed+=d.failed;d.latency.forEach((n,i)=>latency[i]+=n);
    }
    const percentile=p=>{
      const n=latency.reduce((a,b)=>a+b,0);if(!n)return null;
      let seen=0;for(let i=0;i<bounds.length;i++){seen+=latency[i];if(seen>=Math.ceil(n*p))return Number.isFinite(bounds[i])?bounds[i]:'>15000';}
      return null;
    };
    return {id,target,count,failed,coverage:Math.min(1,count/expected),availability:count?1-failed/count:null,
      remaining:count?1-(failed/count)/(1-target):null,p50:percentile(.5),p95:percentile(.95),p99:percentile(.99),
      firstAt:s.firstSlot*SLOT_MS,lastAt:s.lastSlot*SLOT_MS};
  });
}

export function burnAlerts(snapshot,now=Date.now(),targets=DEFAULT_TARGET){
  const history=snapshot?.history||[],out={};
  for(const id of new Set(history.flatMap(h=>(h.results||[]).map(r=>r.id)))){
    const target=targetFor(targets,id);
    const window=hours=>{
      const slots=new Map();
      for(const h of history)if(h.at>now-hours*3600000&&h.at<=now){
        const r=h.results?.find(x=>x.id===id);if(r)slots.set(Math.floor(h.at/SLOT_MS),r);
      }
      const count=slots.size,failed=[...slots.values()].filter(r=>!r.ok).length;
      return {count,failed,rate:failed/Math.max(1,count)/(1-target)};
    };
    const one=window(1),six=window(6),day=window(24);
    const enough=(w,h)=>w.count>=Math.ceil(h*12*.8);
    if(enough(one,1)&&enough(six,6)&&one.failed>=3&&one.rate>=14.4&&six.rate>=14.4)out[id]='fast';
    else if(enough(six,6)&&enough(day,24)&&six.failed>=3&&six.rate>=6&&day.rate>=6)out[id]='slow';
  }
  return out;
}

// Missing observations are a monitoring fault, even when observed requests pass.
export function coverageHealth(snapshot,ids,now=Date.now()){
  const slot=Math.floor(now/SLOT_MS);
  const history=(snapshot?.history||[]).filter(h=>h.at<=now&&Math.floor(h.at/SLOT_MS)>slot-12);
  return Object.fromEntries(ids.map(id=>{
    const rollup=snapshot?.rollups?.[id];
    const slots=new Set();let first=rollup?rollup.firstSlot*SLOT_MS:Infinity,last=rollup?rollup.lastSlot*SLOT_MS:0;
    for(const h of snapshot?.history||[]){
      if(h.at>now||!h.results?.some(r=>r.id===id))continue;
      first=Math.min(first,h.at);last=Math.max(last,h.at);
    }
    for(const h of history)if(h.results?.some(r=>r.id===id))slots.add(Math.floor(h.at/SLOT_MS));
    const mature=Number.isFinite(first)&&now-first>=3600000;
    return [id,{mature,coverage:Math.min(1,slots.size/12),lastAt:last||null,
      stale:!last||now-last>12*60000}];
  }));
}
export function coverageAlerts(health,previous={}){
  const out={};
  for(const [id,h] of Object.entries(health)){
    if(h.mature&&(h.coverage<.8||h.stale||(previous[id]&&h.coverage<.9)))out[id]=true;
  }
  return out;
}
