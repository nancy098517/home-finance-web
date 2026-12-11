// Cloudflare Workers: Bank of Taiwan spot buying FX reference, manually requested.
// No credentials, no financial account data. Read-only public endpoint.
const ORIGIN='https://nancy098517.github.io';
const SOURCE='https://rate.bot.com.tw/xrt/flcsv/0/day';
const allowed=['USD','JPY','EUR','GBP','AUD','CAD','CHF','SGD','HKD','CNY','NZD','ZAR','SEK','THB','KRW'];
function reply(body,status=200){
 return new Response(JSON.stringify(body),{status,headers:{
  'Content-Type':'application/json; charset=utf-8',
  'Access-Control-Allow-Origin':ORIGIN,
  'Access-Control-Allow-Methods':'GET, OPTIONS',
  'Cache-Control':'no-store',
  'X-Content-Type-Options':'nosniff'
 }});
}
export default {
 async fetch(request){
  if(request.method==='OPTIONS')return reply({},200);
  if(request.method!=='GET')return reply({error:'Only GET supported'},405);
  if(new URL(request.url).pathname!=='/rates')return reply({error:'Not found'},404);
  try{
   const upstream=await fetch(SOURCE,{headers:{'Accept':'text/csv,text/plain,*/*'},signal:AbortSignal.timeout(12000)});
   if(!upstream.ok)throw Error('臺銀回應 HTTP '+upstream.status);
   const bytes=await upstream.arrayBuffer();
   let csv=new TextDecoder('utf-8').decode(bytes);
   if(csv.includes('\uFFFD'))csv=new TextDecoder('big5').decode(bytes);
   const rates={TWD:1};
   for(const line of csv.split(/\r?\n/)){
    const cells=line.replace(/^\uFEFF/,'').split(',').map(v=>v.trim().replace(/^"|"$/g,''));
    const match=(cells[0]||'').match(/\b(USD|JPY|EUR|GBP|AUD|CAD|CHF|SGD|HKD|CNY|NZD|ZAR|SEK|THB|KRW)\b/i);
    if(!match)continue;
    const code=match[1].toUpperCase();
    // BOT CSV layout: currency, cash buying, cash selling, spot buying, spot selling, ...
    const buy=Number(cells[3]);
    if(allowed.includes(code)&&Number.isFinite(buy)&&buy>0)rates[code]=buy;
   }
   if(!(rates.USD>10&&rates.USD<100&&rates.JPY>0.01&&rates.JPY<2))throw Error('臺銀 CSV 格式未通過驗證');
   return reply({source:'Bank of Taiwan',basis:'spot_buy',sourceUrl:SOURCE,fetchedAt:new Date().toISOString(),rates});
  }catch(e){return reply({error:'臺銀匯率查詢失敗',detail:String(e.message||e)},502);}
 }
};