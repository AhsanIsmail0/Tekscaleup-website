const encoder = new TextEncoder();
const regions = new Set(['Canada','United States','Pakistan','Japan','United Kingdom','Europe','Middle East','Asia Pacific','Africa','Latin America & Caribbean','Other']);
const fallbackServices = ['Startup & Scaleup Services','AI & Connected Technology','Cloud & IT Services','Design & Branding'];
const reply = (data,status=200,headers={}) => new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});
const failure = 'We could not send your enquiry. Please try again or email contact@tekscaleup.com.';

export function validateEnquiry(input, allowedServices=fallbackServices) {
 if(!input || typeof input!=='object' || Array.isArray(input))throw Error('Please check the form fields.');
 const field=(key,label,max,required=true)=>{
  const value=input[key];
  if(value===undefined&&!required)return '';
  if(typeof value!=='string'||value.length>max||/[\x00-\x1f\x7f]/.test(value))throw Error('Please enter a valid '+label+'.');
  const clean=value.trim();
  if(required&&!clean)throw Error('Please enter your '+label+'.');
  return clean;
 };
 const name=field('name','full name',120),email=field('email','email address',254),phone=field('phone','phone number',40),company=field('company','company name',160),companyUrl=field('companyUrl','company URL',500,false),region=field('region','region',80);
 if(!/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(email))throw Error('Please enter a valid email address.');
 if(!/^[+\d\s().-]+$/.test(phone)||phone.replace(/\D/g,'').length<7||phone.replace(/\D/g,'').length>15)throw Error('Please enter a valid phone number, including the country code.');
 if(companyUrl){let url;try{url=new URL(companyUrl)}catch{throw Error('Please enter a full company URL, such as https://yourcompany.com.');}if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw Error('Please enter a valid company URL.');}
 if(!regions.has(region))throw Error('Please select a region.');
 if(!Array.isArray(input.services)||!input.services.length||input.services.length>20||input.services.some(service=>typeof service!=='string'||!allowedServices.includes(service)))throw Error('Please select a valid service.');
 if(typeof input.requestId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.requestId))throw Error('Please reload the page and try again.');
 return {name,email,phone,company,companyUrl,region,services:[...new Set(input.services)],requestId:input.requestId};
}

export function enquiryEmail(data) {
 const fields=[['Full Name',data.name],['Email',data.email],['Phone Number',data.phone],['Company Name',data.company],['Company URL',data.companyUrl||'Not provided'],['Region',data.region],['Services',data.services.join(', ')]];
 const escape=value=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 return {from:'TekScaleUp Website <enquiries@tekscaleup.com>',to:['contact@tekscaleup.com'],reply_to:data.email,subject:'Website enquiry: '+data.company,
  text:'New TekScaleUp website enquiry\n\n'+fields.map(([name,value])=>name+': '+value).join('\n')+'\n\nReply to this email to contact the enquirer.',
  html:'<h1>New website enquiry</h1><table>'+fields.map(([name,value])=>'<tr><th align="left" style="padding:8px 16px 8px 0;vertical-align:top">'+name+'</th><td style="padding:8px 0">'+escape(value)+'</td></tr>').join('')+'</table><p>Reply to this email to contact the enquirer.</p>'};
}

export async function handleEnquiry(request,env,send=fetch) {
 const origin=new URL(request.url).origin;
 if(request.method!=='POST')return reply({error:'Method not allowed.'},405,{Allow:'POST'});
 if(request.headers.get('Origin')!==origin||request.headers.get('X-Enquiry-Request')!=='1')return reply({error:'Invalid request origin.'},403);
 if(!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type')||''))return reply({error:'Please submit the website form.'},415);
 if(Number(request.headers.get('Content-Length'))>12000)return reply({error:'The enquiry is too large.'},413);
 let input;try{const raw=await request.text();if(encoder.encode(raw).length>12000)return reply({error:'The enquiry is too large.'},413);input=JSON.parse(raw)}catch{return reply({error:'Please check the form fields.'},400)}
 // Filled only by automated submissions. Never forward it to email or retain it.
 if(input?.fax)return reply({sent:true});
 if(typeof env.RESEND_API_KEY!=='string'||!env.RESEND_API_KEY.trim()||!env.DB)return reply({error:'The enquiry form is temporarily unavailable. Please email contact@tekscaleup.com.'},503);
 try{
  const rows=await env.DB.prepare("SELECT payload FROM content WHERE type='services' AND status='published'").all();
  const available=rows.results.map(row=>JSON.parse(row.payload).title);
  let data;try{data=validateEnquiry(input,available.length?available:fallbackServices)}catch(error){return reply({error:error.message},400)}
  // Atomic D1 counters survive separate Worker instances. Store only a keyed IP hash.
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS enquiry_limits (bucket TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires INTEGER NOT NULL)').run();
  const now=Math.floor(Date.now()/1000),hour=Math.floor(now/3600),day=Math.floor(now/86400);
  const key=await crypto.subtle.importKey('raw',encoder.encode(env.RESEND_API_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const hash=[...new Uint8Array(await crypto.subtle.sign('HMAC',key,encoder.encode(request.headers.get('CF-Connecting-IP')||'unknown')))].map(n=>n.toString(16).padStart(2,'0')).join('');
  const counts=await env.DB.batch([
   env.DB.prepare('INSERT INTO enquiry_limits(bucket,attempts,expires) VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts').bind('ip:'+hash+':'+hour,now+7200),
   env.DB.prepare('INSERT INTO enquiry_limits(bucket,attempts,expires) VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 RETURNING attempts').bind('day:'+day,now+172800),
   env.DB.prepare('DELETE FROM enquiry_limits WHERE expires < ?').bind(now)
  ]);
  if(counts[0].results[0].attempts>5||counts[1].results[0].attempts>90)return reply({error:'Too many enquiries. Please try again later or email contact@tekscaleup.com.'},429,{'Retry-After':String(3600-now%3600)});
  // The idempotency key remains the same when the browser retries an uncertain send.
  const response=await send('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+env.RESEND_API_KEY.trim(),'Content-Type':'application/json','Idempotency-Key':'enquiry/'+data.requestId},body:JSON.stringify(enquiryEmail(data)),signal:AbortSignal.timeout(12000)});
  const result=await response.json();
  if(!response.ok||typeof result.id!=='string'){console.error('Enquiry email rejected:',response.status);return reply({error:failure},502)}
  return reply({sent:true});
 }catch{console.error('Enquiry could not be processed.');return reply({error:failure},502)}
}
