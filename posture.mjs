import {connect} from 'node:tls';
import {lookup} from 'node:dns/promises';

function certificate(host,port){
  return new Promise((resolve,reject)=>{
    const socket=connect({host,port,servername:host,rejectUnauthorized:true});
    socket.setTimeout(12000,()=>socket.destroy(Error('TLS timeout')));
    socket.once('error',reject);
    socket.once('secureConnect',()=>{
      const cert=socket.getPeerCertificate();socket.end();resolve(cert);
    });
  });
}
export async function postureProbe(t){
  const start=Date.now(),findings=[],warnings=[];let days=null,status=0,dnsMs=null;
  try{
    const url=new URL(t.url);if(url.protocol!=='https:')throw Error('HTTPS required');
    const dnsStart=Date.now();
    const addresses=await Promise.race([lookup(url.hostname,{all:true}),new Promise((_,reject)=>{
      const timer=setTimeout(()=>reject(Error('DNS timeout')),12000);timer.unref();
    })]);
    dnsMs=Date.now()-dnsStart;if(!addresses.length)throw Error('DNS failed');
    const cert=await certificate(url.hostname,Number(url.port)||443);
    const expiry=Date.parse(cert.valid_to);if(!Number.isFinite(expiry))throw Error('Certificate expiry unavailable');
    days=Math.floor((expiry-Date.now())/86400000);
    if(days<7)findings.push('Certificate expires within 7 days');
    else if(days<30)warnings.push('Certificate expires within 30 days');
    const r=await fetch(url,{method:'HEAD',signal:AbortSignal.timeout(15000),headers:{'User-Agent':'Scheduled-Checks/1.0'}});
    status=r.status;if(status>=500)findings.push('HTTP '+status);
    if(t.web){
      for(const header of ['strict-transport-security','content-security-policy','x-content-type-options'])
        if(!r.headers.get(header))warnings.push('Missing '+header);
    }
  }catch{findings.push('DNS, TLS or HTTPS check failed');}
  return {id:t.id,kind:'posture',ok:findings.length===0,status,ms:Date.now()-start,days,dnsMs,findings,warnings};
}
