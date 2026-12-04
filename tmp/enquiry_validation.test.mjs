import test from 'node:test';
import assert from 'node:assert/strict';
import {validateEnquiry,enquiryEmail,handleEnquiry} from '../functions/lib/enquiry.js';
import {onRequest} from '../functions/api/[[path]].js';

const data=()=>({name:'QA Tester',email:'qa@example.com',phone:'+1 403 555 0100',company:'Test Company',companyUrl:'https://example.com',region:'Canada',services:['Cloud & IT Services'],requestId:crypto.randomUUID(),fax:''});
const request=(input=data(),headers={},method='POST')=>new Request('https://tekscaleup.com/api/enquiry',{method,headers:{Origin:'https://tekscaleup.com','Content-Type':'application/json','X-Enquiry-Request':'1',...headers},...(method==='POST'?{body:JSON.stringify(input)}:{})});
function environment(attempts=1){return {RESEND_API_KEY:'test-only-not-a-live-key',DB:{prepare(sql){return {bind(){return this},async run(){return {}},async all(){return {results:[{payload:JSON.stringify({title:'Cloud & IT Services'})}]}}}},async batch(){return [{results:[{attempts}]},{results:[{attempts:1}]},{}]}}};}

test('requires contact fields, safe URLs, known region and published services',()=>{
 assert.equal(validateEnquiry(data()).phone,'+1 403 555 0100');
 for(const overrides of [{email:'not-an-email'},{email:'a@example.com\r\nBcc: evil@example.com'},{name:''},{company:''},{phone:'abc123'},{companyUrl:'javascript:alert(1)'},{companyUrl:'https://user:password@example.com'},{region:'Unknown'},{services:[]},{services:['ERP']},{requestId:'abc'}])assert.throws(()=>validateEnquiry({...data(),...overrides}));
 assert.equal(validateEnquiry({...data(),companyUrl:''}).companyUrl,'');
});
test('email has a fixed recipient and sender, visitor Reply-To and escaped HTML',()=>{
 const payload=enquiryEmail(validateEnquiry({...data(),company:'<img src=x onerror=alert(1)>'}));
 assert.deepEqual(payload.to,['contact@tekscaleup.com']);assert.equal(payload.reply_to,'qa@example.com');assert.match(payload.from,/@tekscaleup.com>/);assert.ok(!payload.html.includes('<img'));assert.match(payload.html,/&lt;img/);assert.match(payload.text,/Phone Number:/);
});
test('rejects cross-origin, wrong method and oversized input before sending',async()=>{
 let calls=0;const send=async()=>{calls++;throw Error()};
 assert.equal((await handleEnquiry(request(data(),{Origin:'https://evil.example'}),environment(),send)).status,403);
 assert.equal((await handleEnquiry(request(data(),{},'GET'),environment(),send)).status,405);
 assert.equal((await handleEnquiry(request({...data(),company:'x'.repeat(13000)}),environment(),send)).status,413);
 assert.equal(calls,0);
});
test('configuration failure and honeypot do not call the email provider',async()=>{
 let calls=0;const send=async()=>{calls++};
 assert.equal((await handleEnquiry(request(),{},send)).status,503);
 assert.equal((await handleEnquiry(request({...data(),fax:'spam'}),environment(),send)).status,200);
 assert.equal(calls,0);
});
test('uses provider idempotency and confirms only an accepted email',async()=>{
 const input=data();let captured;
 const response=await handleEnquiry(request(input),environment(),async(url,options)=>{captured={url,options};return Response.json({id:'test-email-id'})});
 assert.equal(response.status,200);assert.deepEqual(await response.json(),{sent:true});
 assert.equal(captured.url,'https://api.resend.com/emails');assert.equal(captured.options.headers['Idempotency-Key'],'enquiry/'+input.requestId);assert.equal(JSON.parse(captured.options.body).reply_to,input.email);
});
test('provider rejection or failure never returns a false success or secret',async()=>{
 for(const send of [async()=>Response.json({message:'secret diagnostic'},{status:403}),async()=>{throw Error('secret diagnostic')},async()=>Response.json({})]){
  const response=await handleEnquiry(request(),environment(),send);assert.equal(response.status,502);const body=await response.text();assert.ok(!body.includes('secret diagnostic'));assert.ok(!body.includes('sent":true'));
 }
});
test('rate limit blocks before provider call',async()=>{
 let calls=0;const response=await handleEnquiry(request(),environment(6),async()=>{calls++});assert.equal(response.status,429);assert.ok(response.headers.get('Retry-After'));assert.equal(calls,0);
});
test('public enquiry route is separate from admin authentication',async()=>{
 const response=await onRequest({request:request(),env:{}});assert.equal(response.status,503);assert.match((await response.json()).error,/temporarily unavailable/);
});
