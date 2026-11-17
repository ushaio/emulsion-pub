package main

// 通用默认取数表达式（未单独适配的平台用它）：头像(og:image/avatar) → $CONFIG.user → $CONFIG.nick
// → localStorage/sessionStorage → 常见选择器 → 头像同级文本。
const defaultProfileExpr = `(function(){try{
var img=document.querySelector('header img,[class*="avatar"] img,img[class*="avatar"]');
var avatar=img?img.src:'';
if(!avatar){var m=document.querySelector('meta[property="og:image"]');if(m)avatar=m.content||''}
try{if(typeof $CONFIG!=='undefined'&&$CONFIG&&$CONFIG.user){var u=$CONFIG.user;var un=u.screen_name||u.nick||u.name||'';if(un)return JSON.stringify({name:String(un).slice(0,48),avatar:(u.avatar_large||u.avatar_hd||avatar||''),id:u.idstr?('uid:'+u.idstr):(location.pathname||'')});}}catch(e){}
try{if(typeof $CONFIG!=='undefined'&&$CONFIG){var cn=$CONFIG.nick||$CONFIG.screen_name||$CONFIG.name||'';if(cn)return JSON.stringify({name:String(cn).slice(0,48),avatar:avatar||'',id:$CONFIG.uid?('uid:'+$CONFIG.uid):(location.pathname||'')});}}catch(e){}
function scanObj(o){ if(!o||typeof o!=='object')return ''; for(var k in o){ if(!Object.prototype.hasOwnProperty.call(o,k))continue; var v=o[k]; if(typeof v==='string' && /^(nick|nickname|nick_name|nickName|userName|user_name|displayName|name|screen_name)$/i.test(k) && v && v.length<40 && !/^https?:/.test(v)) return v; if(v&&typeof v==='object'){var r=scanObj(v); if(r)return r;} } return ''; }
try{var stores=[localStorage,sessionStorage];for(var si=0;si<stores.length;si++){var s=stores[si];for(var i=0;i<s.length;i++){var k=s.key(i); if(!/user|account|profile|login|creator/i.test(k))continue; var val=s.getItem(k)||''; if(val.length>4000)continue; try{var o=JSON.parse(val); var r=scanObj(o); if(r)return JSON.stringify({name:r.slice(0,48),avatar:avatar||'',id:location.pathname||''});}catch(e){}} }}catch(e){}
function q(s){var e=document.querySelector(s);return e?(e.textContent||'').trim():''}
var name=q('.gn_name')||q('[class*="nickname"]')||q('.user-name')||q('.nickname')||q('[class*="userName"]')||q('[class*="nickName"]')||q('[class*="user-name"]');
if(!name){var av=document.querySelector('img[class*="avatar"]');if(av&&av.parentElement){var pt=(av.parentElement.textContent||'').replace(/\s+/g,' ').trim();if(pt&&pt.length<40)name=pt}}
return JSON.stringify({name:(name||'').slice(0,48),avatar:avatar||'',id:location.pathname||''});
}catch(e){return '{}'}})()`
