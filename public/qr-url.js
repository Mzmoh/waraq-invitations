export function canonicalInvitationURL(value){
 let u;try{u=new URL(value);}catch{throw Error('مشاركة QR تتطلب رابط دعوة HTTPS عامًا مضبوطًا.');}if(u.href.length>1024||u.protocol!=='https:'||u.username||u.password||u.search||u.hash||!/^\/i\/[A-Za-z0-9_-]+$/.test(u.pathname)||u.hostname==='localhost'||u.hostname.endsWith('.localhost')||u.hostname.endsWith('.local')||u.hostname.includes(':')||/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname))throw Error('مشاركة QR تتطلب رابط دعوة HTTPS عامًا مضبوطًا؛ روابط المعاينة المحلية غير صالحة.');return u.href;
}
