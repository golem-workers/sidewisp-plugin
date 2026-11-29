import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeSkillRegistry} from '../src/remediation/native-registry.js';
test('native registry reports the actual Gateway environment with official priority and no embedded credential',()=>{
 assert.equal(nativeSkillRegistry({}),'https://clawhub.ai');assert.equal(nativeSkillRegistry({CLAWHUB_URL:' https://fixture.test/// '}),'https://fixture.test');assert.equal(nativeSkillRegistry({OPENCLAW_CLAWHUB_URL:'https://preferred.test',CLAWHUB_URL:'https://other.test'}),'https://preferred.test');
 for(const url of ['https://secret@example.test','https://example.test?key=private','https://example.test#private','not-a-url'])assert.equal(nativeSkillRegistry({OPENCLAW_CLAWHUB_URL:url}),null);
});
