// Netlify Function: official Bank of Taiwan spot buying reference rates.
// Deploy this function on Netlify; GitHub Pages cannot execute it.
exports.handler = async function(event) {
  const headers = {
    'Access-Control-Allow-Origin': 'https://nancy098517.github.io',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store'
  };
  if (event.httpMethod === 'OPTIONS') return {statusCode:204,headers,body:''};
  if (event.httpMethod !== 'GET') return {statusCode:405,headers,body:JSON.stringify({error:'Method not allowed'})};
  try {
    const source = 'https://rate.bot.com.tw/xrt/flcsv/0/day';
    const response = await fetch(source,{headers:{'User-Agent':'HomeFinanceReferenceRate/1.0','Accept':'text/csv,text/plain,*/*'},signal:AbortSignal.timeout(12000)});
    if (!response.ok) throw new Error('BOT HTTP '+response.status);
    const bytes = await response.arrayBuffer();
    const csv = new TextDecoder('big5').decode(bytes).replace(/^\uFEFF/,'');
    const lines = csv.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    const records = [];
    for(const line of lines) {
      const cells = line.split(',').map(x=>x.trim().replace(/^"|"$/g,''));
      const code = (cells[0]||'').match(/\b(USD|JPY|EUR|GBP|AUD|CAD|CHF|SGD|HKD|CNY|NZD|ZAR|SEK|THB|KRW)\b/i);
      if (!code) continue;
      // BOT official daily CSV columns: currency, cash buy, cash sell, spot buy, spot sell, ...
      const rate = Number(cells[3]);
      if (!Number.isFinite(rate)||rate<=0) continue;
      records.push([code[1].toUpperCase(),rate]);
    }
    const rates = Object.fromEntries(records);
    if (!(rates.USD>0) || !(rates.JPY>0)) throw new Error('Unexpected BOT CSV format; refused to publish unverified rates');
    rates.TWD=1;
    return {statusCode:200,headers:{...headers,'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify({source:'Bank of Taiwan',basis:'spot_buy',sourceUrl:source,fetchedAt:new Date().toISOString(),rates})};
  } catch(e) {
    return {statusCode:502,headers:{...headers,'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify({error:'無法取得或驗證臺銀牌告匯率',detail:String(e.message||e)})};
  }
};