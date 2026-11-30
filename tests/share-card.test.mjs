import {test} from 'node:test';import assert from 'node:assert/strict';
import {shareCardSVG,canonicalInvitationURL} from '../public/share-card.js';import {templates} from '../public/templates/index.js';
test('QR exports admit only clean public HTTPS invitation links and escape untrusted text',()=>{
 for(const url of ['http://example.test/i/slug','https://localhost/i/slug','https://127.0.0.1/i/slug','https://[::1]/i/slug','https://example.test/i/slug?pin=1234','https://example.test/i/slug#token=secret','https://name:password@example.test/i/slug','javascript:alert(1)','https://example.test/admin'])assert.throws(()=>canonicalInvitationURL(url));
 const svg=shareCardSVG({title:'<script>alert("test")</script>'},'https://invite.example.test/i/synthetic',templates[0]);assert.ok(!svg.includes('<script>'));assert.ok(svg.includes('&lt;script&gt;'));assert.ok(!svg.includes('href='));
 const privateCard=shareCardSVG({title:'PRIVATE CUSTOMER NAME',privacy:'pin'},'https://invite.example.test/i/private',templates[0]);assert.ok(!privateCard.includes('PRIVATE CUSTOMER NAME'));
 assert.ok(!shareCardSVG({},'https://invite.example.test/i/slug',templates[0],{brand:false}).includes('WARAQ /'));
 assert.equal(new Set(templates.map(t=>shareCardSVG({},'https://invite.example.test/i/'+t.id,t))).size,80);
});
