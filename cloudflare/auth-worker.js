// 家計小屋會員 API — staging only. D1 binding: DB.
// Deployment requires reviewed invitation trigger and rate limiting.
const ORIGIN = 'https://nancy098517.github.io';
const ITERATIONS = 310000;
const encoder = new TextEncoder();
const hex = a => Array.from(a, b => b.toString(16).padStart(2, '0')).join('');
const fromHex = s => new Uint8Array(s.match(/.{2}/g).map(x => parseInt(x, 16)));
const randomHex = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async s => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(s))));
async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(new Uint8Array(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:fromHex(salt),iterations}, key, 256)));
}
function sameHex(a,b) {
  if (!/^[0-9a-f]{64}$/.test(a || '') || !/^[0-9a-f]{64}$/.test(b || '')) return false;
  let v=0; for(let i=0;i<64;i++) v|=a.charCodeAt(i)^b.charCodeAt(i); return v===0;
}
function headers(req) {
  return req.headers.get('Origin')===ORIGIN
    ? {'Access-Control-Allow-Origin':ORIGIN,'Access-Control-Allow-Headers':'Content-Type, Authorization','Access-Control-Allow-Methods':'GET, POST, OPTIONS','Vary':'Origin'} : {};
}
function response(obj,status=200,h={}) {
  return new Response(JSON.stringify(obj),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...h}});
}
async function readBody(req) {
  if(!req.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) throw new Error('INVALID_JSON');
  if(Number(req.headers.get('Content-Length')||0)>8192) throw new Error('INVALID_JSON');
  const raw=await req.text();
  if(raw.length>8192) throw new Error('INVALID_JSON');
  const obj=JSON.parse(raw);
  if(!obj || typeof obj!=='object' || Array.isArray(obj)) throw new Error('INVALID_JSON');
  return obj;
}
const emailOf = s => typeof s==='string' ? s.trim().toLowerCase() : '';
const validEmail = s => s.length<=254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
async function getUser(req,env) {
  const auth=req.headers.get('Authorization')||'';
  if(!/^Bearer [0-9a-f]{64}$/.test(auth)) return null;
  const tokenHash=await sha256(auth.slice(7));
  return env.DB.prepare(`SELECT u.id,u.email_normalized,u.display_name,u.role,s.id AS session_id
    FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=? AND s.revoked_at IS NULL
    AND s.expires_at>datetime('now') AND u.disabled_at IS NULL`).bind(tokenHash).first();
}
async function limit(env,kind,ip,email) {
  const key=await sha256(`${kind}|${ip}|${email}`);
  const row=await env.DB.prepare('SELECT attempts,window_start FROM auth_rate_limits WHERE id=?').bind(key).first();
  return {key,blocked:!!(row && Date.now()-Date.parse(row.window_start+'Z')<900000 && row.attempts>=8)};
}
async function fail(env,key) {
  await env.DB.prepare(`INSERT INTO auth_rate_limits(id,attempts,window_start)
    VALUES(?,1,datetime('now'))
    ON CONFLICT(id) DO UPDATE SET
      attempts=CASE WHEN window_start<datetime('now','-15 minutes') THEN 1 ELSE attempts+1 END,
      window_start=CASE WHEN window_start<datetime('now','-15 minutes') THEN datetime('now') ELSE window_start END`).bind(key).run();
}
async function clear(env,key) {await env.DB.prepare('DELETE FROM auth_rate_limits WHERE id=?').bind(key).run();}
export default {
  async fetch(req,env) {
    const path=new URL(req.url).pathname.replace(/\/$/,'')||'/';
    const h=headers(req), origin=req.headers.get('Origin');
    if(req.method==='OPTIONS') return origin===ORIGIN ? new Response(null,{status:204,headers:h}) : response({error:'Origin not allowed'},403);
    if(origin && origin!==ORIGIN) return response({error:'Origin not allowed'},403);
    if(path==='/health' && req.method==='GET') {
      try {await env.DB.prepare('SELECT 1').first(); return response({status:'ok'},200,h);}
      catch {return response({error:'Database unavailable'},503,h);}
    }
    if(path==='/' && req.method==='GET') return response({service:'Home Finance API',status:'running'},200,h);
    try {
      if(path==='/auth/register' && req.method==='POST') {
        const data=await readBody(req), email=emailOf(data.email), password=data.password;
        const name=typeof data.display_name==='string' ? data.display_name.trim() : '';
        const invite=data.invitation_code;
        if(!validEmail(email)||typeof password!=='string'||password.length<12||password.length>128
          ||name.length<1||name.length>60||typeof invite!=='string'||invite.length<24||invite.length>256)
          return response({error:'Invalid registration details'},400,h);
        const ip=req.headers.get('CF-Connecting-IP')||'unknown', l=await limit(env,'register',ip,email);
        if(l.blocked) return response({error:'Too many attempts'},429,h);
        const invitation=await env.DB.prepare(`SELECT id,role FROM invitation_codes WHERE code_hash=?
          AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>datetime('now'))
          AND used_count<max_uses`).bind(await sha256(invite.trim())).first();
        if(!invitation || invitation.role!=='member') {
          await fail(env,l.key); return response({error:'Invalid invitation code'},400,h);
        }
        const salt=randomHex(16),hash=await pbkdf2(password,salt,ITERATIONS);
        const id=crypto.randomUUID(),book=crypto.randomUUID();
        try {
          await env.DB.batch([
            env.DB.prepare('UPDATE invitation_codes SET used_count=used_count+1 WHERE id=?').bind(invitation.id),
            env.DB.prepare(`INSERT INTO users(id,email_normalized,password_hash,password_salt,password_iterations,display_name,role)
              VALUES(?,?,?,?,?,?,'member')`).bind(id,email,hash,salt,ITERATIONS,name),
            env.DB.prepare("INSERT INTO books(id,user_id,book_name,base_currency) VALUES(?,?,'我的帳本','TWD')").bind(book,id)
          ]);
        } catch {
          await fail(env,l.key); return response({error:'Registration failed'},409,h);
        }
        await clear(env,l.key);
        return response({ok:true,message:'Registration successful. Please sign in.'},201,h);
      }
      if(path==='/auth/login' && req.method==='POST') {
        const data=await readBody(req),email=emailOf(data.email),password=data.password;
        if(!validEmail(email)||typeof password!=='string'||password.length>128) return response({error:'Invalid credentials'},401,h);
        const ip=req.headers.get('CF-Connecting-IP')||'unknown', l=await limit(env,'login',ip,email);
        if(l.blocked) return response({error:'Too many attempts'},429,h);
        const user=await env.DB.prepare(`SELECT id,email_normalized,display_name,role,password_hash,password_salt,password_iterations
          FROM users WHERE email_normalized=? AND disabled_at IS NULL`).bind(email).first();
        const computed=await pbkdf2(password,user?.password_salt||'00000000000000000000000000000000',user?.password_iterations||ITERATIONS);
        if(!user||!sameHex(computed,user.password_hash)) {
          await fail(env,l.key); return response({error:'Invalid credentials'},401,h);
        }
        await clear(env,l.key);
        const token=randomHex(32),tokenHash=await sha256(token);
        await env.DB.prepare(`INSERT INTO sessions(id,user_id,token_hash,created_at,expires_at)
          VALUES(?,?,?,datetime('now'),datetime('now','+7 days'))`).bind(crypto.randomUUID(),user.id,tokenHash).run();
        return response({token,expires_in_seconds:604800,user:{id:user.id,email:user.email_normalized,display_name:user.display_name,role:user.role}},200,h);
      }
      if(path==='/auth/me' && req.method==='GET') {
        const user=await getUser(req,env);
        if(!user) return response({error:'Unauthorized'},401,h);
        const books=await env.DB.prepare('SELECT id,book_name,base_currency FROM books WHERE user_id=? ORDER BY created_at').bind(user.id).all();
        return response({user:{id:user.id,email:user.email_normalized,display_name:user.display_name,role:user.role},books:books.results},200,h);
      }
      if(path==='/auth/logout' && req.method==='POST') {
        const user=await getUser(req,env);
        if(!user) return response({error:'Unauthorized'},401,h);
        await env.DB.prepare("UPDATE sessions SET revoked_at=datetime('now') WHERE id=?").bind(user.session_id).run();
        return response({ok:true},200,h);
      }
      return response({error:'Not found'},404,h);
    } catch(e) {
      if(e?.message==='INVALID_JSON'||e instanceof SyntaxError) return response({error:'Invalid JSON request'},400,h);
      return response({error:'Request failed'},500,h);
    }
  }
};