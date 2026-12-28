export function incidents(snapshot){
  const series=[...(snapshot?.history||[]).map(h=>({...h,kind:'availability'})),
    ...Object.entries(snapshot?.extras||{}).flatMap(([kind,v])=>(v.history||[]).map(h=>({...h,kind})))].sort((a,b)=>a.at-b.at);
  const state={},events=[];
  for(const h of series)for(const r of h.results||[]){
    const s=state[r.id]??={id:r.id,open:false,bad:0,good:0,slow:0};
    const bad=!r.ok,slow=h.kind==='availability'&&r.ms>3000;
    s.bad=bad?s.bad+1:0;s.slow=!bad&&slow?s.slow+1:0;s.good=!bad&&!slow?s.good+1:0;
    const reason=s.bad>=2?'failure':s.slow>=3?'slow':null;
    if(reason&&!s.open){s.open=true;s.reason=reason;s.since=h.at;events.push({id:r.id,at:h.at,state:'open',reason});}
    else if(s.open&&s.good>=2){s.open=false;events.push({id:r.id,at:h.at,state:'recovered',reason:s.reason});}
    s.last=h.at;
  }
  return {open:Object.values(state).filter(s=>s.open),events:events.sort((a,b)=>b.at-a.at).slice(0,100)};
}
