import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOrigins,parseJob,objectKey } from '../src/job.js';
const origins=parseOrigins('https://example.com,https://cdn.example.com');
const valid={jobId:'job_1',url:'https://example.com/'};
test('defaults and deterministic key',()=>{const j=parseJob(valid,origins);assert.equal(j.width,1280);assert.equal(objectKey(j),objectKey(parseJob(JSON.stringify(valid),origins)));assert.notEqual(objectKey(j),objectKey(parseJob({...valid,width:800},origins)))});
test('deny invalid URL and origin',()=>{for(const url of ['http://example.com','https://example.com.evil.test','https://user@example.com','https://example.com:8443','http://169.254.169.254','file:///etc/passwd','https://127.0.0.1','https://[::1]'])assert.throws(()=>parseJob({...valid,url},origins));});
test('deny invalid size and extra fields',()=>{for(const extra of [{width:0},{height:10000},{width:1920,height:1080,deviceScaleFactor:2},{jobId:'../a'},{fullPage:true},{deviceScaleFactor:3}])assert.throws(()=>parseJob({...valid,...extra},origins));});
test('origin config required',()=>{for(const origin of ['', 'https://example.com/foo','http://example.com','https://127.0.0.1'])assert.throws(()=>parseOrigins(origin));});
