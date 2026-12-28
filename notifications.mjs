import {createHmac} from 'node:crypto';

// The endpoint and signing key are supplied through Actions secrets.
export async function deliverNotifications(previous,events,env,now,fetcher=fetch){
  const url=env.ALERT_WEBHOOK_URL,key=env.ALERT_WEBHOOK_SECRET;
  if(!url||!key)return {configured:false,pending:[],lastDeliveredAt:previous?.lastDeliveredAt||null};
  let endpoint;try{endpoint=new URL(url);}catch{return {configured:false,pending:[],lastDeliveredAt:null};}
  if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password)return {configured:false,pending:[],lastDeliveredAt:null};
  const queue=[...new Map([...(previous?.pending||[]),...events].map(e=>[e.id,e])).values()].slice(-100);
  let lastDeliveredAt=previous?.lastDeliveredAt||null;
  if(queue.length){
    const body=JSON.stringify({source:'tlig-operations',events:queue});
    try{
      const signature=createHmac('sha256',key).update(body).digest('hex');
      const r=await fetcher(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
        headers:{'Content-Type':'application/json','X-TLIG-Signature':'sha256='+signature},body});
      if(r.ok)return {configured:true,pending:[],lastDeliveredAt:now};
    }catch{}
  }
  return {configured:true,pending:queue,lastDeliveredAt};
}
