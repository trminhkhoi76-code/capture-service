import { writeFile } from 'node:fs/promises';
import { render } from '../src/ipc.js';
const url=process.argv[2] || 'https://example.com/';
const image=await render({jobId:'smoke',url,width:1280,height:720,deviceScaleFactor:1});
await writeFile('smoke.png',image);
console.log('smoke.png: '+image.length+' bytes');
