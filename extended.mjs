import {postureProbe} from './posture.mjs';
const day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
async function read(r,max=2000000){
  if(Number(r.headers.get('content-length')||0)>max)throw Error('oversized');
  if(!r.body)return '';
  const reader=r.body.getReader(),chunks=[];let size=0;
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>max){await reader.cancel();throw Error('oversized');}chunks.push(Buffer.from(value));}
  return Buffer.concat(chunks).toString('utf8');
}
async function request(url,options={}){
  const r=await fetch(url,{...options,signal:AbortSignal.timeout(15000),headers:{'User-Agent':'Scheduled-Checks/1.0','Cache-Control':'no-cache',...options.headers}});
  if(!r.ok)throw Error('HTTP '+r.status);return {r,text:await read(r)};
}
export async function extendedProbe(t){
  if(t.kind==='posture')return postureProbe(t);
  const start=Date.now(),findings=[];let ok=true,status=0;
  try{
    const {r,text}=await request(t.url);status=r.status;
    if(t.kind==='journey'){
      if(!/<form\b/i.test(text))findings.push('Form missing');
      if(t.entry){const entry=await request(t.entry);if(!/franchise/i.test(entry.text)||!entry.text.includes('/contact'))findings.push('Franchise entry or contact link missing');}
      if(t.mode==='availability'){
        const origin=new URL(t.url).origin;
        const loc=await request(origin+'/api/v1/locations',{headers:{Origin:origin}});
        const id=JSON.parse(loc.text).items?.find(x=>/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(x.locationId||''))?.locationId;
        if(!id)throw Error('No location');
        const av=await request(origin+'/api/v1/availability',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
          body:JSON.stringify({locationId:id,pickupDate:day(7),returnDate:day(8)})});
        if(typeof JSON.parse(av.text).available!=='boolean')findings.push('Invalid availability response');
      }
    }else if(t.kind==='seo'){
      if(!/<title\b[^>]*>\s*[^<]+<\/title>/i.test(text))findings.push('Title missing');
      if(!/<meta\b[^>]*name=["']description["'][^>]*content=["'][^"']+/i.test(text))findings.push('Description missing');
      if(!/<link\b[^>]*rel=["']canonical["'][^>]*href=["']https:\/\//i.test(text))findings.push('Canonical missing');
      if(/<meta\b[^>]*name=["']robots["'][^>]*content=["'][^"']*noindex/i.test(text)||/noindex/i.test(r.headers.get('x-robots-tag')||''))findings.push('Public page is noindex');
      try{const sm=await request(t.sitemap);if(!/<(?:urlset|sitemapindex)\b/i.test(sm.text))findings.push('Invalid sitemap');}
      catch{findings.push('Sitemap unavailable');}
      const base=new URL(t.url),links=new Set();
      for(const match of text.matchAll(/href\s*=\s*["']([^"'#]+)["']/gi)){
        try{const u=new URL(match[1].replaceAll('&amp;','&'),base);
          if(u.origin!==base.origin||u.search||!/^\/[a-z0-9/_-]*\/?$/i.test(u.pathname)||u.pathname==='/')continue;
          if(/booking|checkout|payment|account|login|logout|manage-/i.test(u.pathname))continue;
          links.add(u.href);if(links.size>=8)break;
        }catch{}
      }
      await Promise.all([...links].map(async href=>{
        try{const link=await fetch(href,{method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(10000),headers:{'User-Agent':'Scheduled-Checks/1.0'}});
          if(link.status===404||link.status===410||link.status>=500)findings.push('Broken link '+new URL(href).pathname+' ('+link.status+')');
        }catch{}
      }));
    }
    ok=findings.length===0;
  }catch(e){ok=false;findings.push(/^HTTP \d+$/.test(e.message)?e.message:'Request or response failed');}
  return {id:t.id,kind:t.kind,ok,status,ms:Date.now()-start,findings};
}
