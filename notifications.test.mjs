import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {deliverNotifications} from './notifications.mjs';
import {updateRollups,objectiveReport,burnAlerts,SLOT_MS} from './service-objectives.mjs';

test('notifications are signed, retried and deduplicated',async()=>{
  const env={ALERT_WEBHOOK_URL:'https://example.com/alerts',ALERT_WEBHOOK_SECRET:'test-key'};
  const event={id:'event-1',service:'api',state:'open'};
  const failed=await deliverNotifications(null,[event],env,1,async()=>new Response(null,{status:503}));
  assert.equal(failed.pending.length,1);
  const delivered=await deliverNotifications(failed,[event],env,2,async(_url,opts)=>{
    assert.equal(JSON.parse(opts.body).events.length,1);
    assert.equal(opts.headers['X-TLIG-Signature'],'sha256='+createHmac('sha256','test-key').update(opts.body).digest('hex'));
    return new Response(null,{status:204});
  });
  assert.deepEqual(delivered.pending,[]);assert.equal(delivered.lastDeliveredAt,2);
  assert.equal((await deliverNotifications(null,[event],{},1)).configured,false);
});
test('shared objectives handle missing slots and multi-window alerts',()=>{
  const now=Date.UTC(2026,11,28,12);
  const history=Array.from({length:288},(_,i)=>({at:now-(287-i)*SLOT_MS,results:[{id:'api',ok:i<284,ms:100}]}));
  assert.equal(burnAlerts({history},now).api,'fast');
  assert.equal(objectiveReport({rollups:updateRollups(null,history,now)},now)[0].count,288);
});
