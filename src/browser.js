import http from 'node:http';
import { chmod } from 'node:fs/promises';
import { chromium } from 'playwright';
import { parseJob, captureOrigins, allowedUrl } from './job.js';
import { waitForVideoFrames } from './media.js';
import { prepareFullPage, screenshotFullPage } from './full-page.js';

const origins = captureOrigins(process.env);
const socket = process.env.CAPTURE_SOCKET || '/run/capture-browser/renderer.sock';
const env = Object.fromEntries(['PATH','HOME','LANG','LC_ALL','TZ','TMPDIR','PLAYWRIGHT_BROWSERS_PATH'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
let browser, busy = false, count = 0, stopping = false;
const log = (event, extra={}) => console.log(JSON.stringify({event,...extra}));

async function getBrowser() {
  if (browser?.isConnected()) return browser;
  browser = await chromium.launch({
    headless:true, chromiumSandbox:true, timeout:15000, env,
    proxy:{server:'http://127.0.0.1:3180',bypass:'<-loopback>'}, args:['--disable-quic'],
  });
  count = 0;
  log('browser_started',{version:browser.version()});
  return browser;
}

async function capture(job) {
  const started = Date.now();
  const deadlineAt = performance.now() + 60000;
  const deadline = setTimeout(()=>{log('capture_deadline');process.exit(1)},60000);
  let context;
  try {
    const b = await getBrowser();
    context = await b.newContext({viewport:{width:job.width,height:job.height},deviceScaleFactor:job.deviceScaleFactor,serviceWorkers:'block',acceptDownloads:false,reducedMotion:'reduce'});
    await context.route('**/*', async route => {
      try { allowedUrl(route.request().url(),origins); } catch { return route.abort(); }
      return route.continue();
    });
    // No WebSocket connections in this lab.
    await context.routeWebSocket('**/*', ws => ws.close());
    const page = await context.newPage();
    const response = await page.goto(job.url,{waitUntil:'domcontentloaded',timeout:20000});
    if (!response || response.status()>=400) throw new Error('Navigation failed');
    allowedUrl(page.url(),origins);
    const pageHeight = await prepareFullPage(page, job);
    const videoBudget = Math.min(12000, deadlineAt - performance.now() - 9000);
    if (videoBudget <= 0) throw new Error('Capture time budget exceeded');
    const videoStatus = await waitForVideoFrames(page, { pageHeight, timeoutMs: videoBudget });
    const screenshotBudget = Math.min(12000, deadlineAt - performance.now() - 1000);
    if (screenshotBudget <= 0) throw new Error('Capture time budget exceeded');
    const image = await screenshotFullPage(page, job, pageHeight, screenshotBudget);
    allowedUrl(page.url(),origins);
    if (image.length>20*1024*1024) throw new Error('Output too large');
    log('capture_ok',{jobId:job.jobId,durationMs:Date.now()-started,bytes:image.length,videoStatus});
    return {image,videoStatus};
  } finally {
    try {
      await context?.close();
      if (++count>=30 || !browser?.isConnected()) { await browser?.close(); browser=undefined; }
    } finally { clearTimeout(deadline); }
  }
}

const server = http.createServer({requestTimeout:10000,headersTimeout:5000},async(req,res)=>{
  if (req.method==='GET' && req.url==='/health') {res.end(stopping?'stopping':'ok');return;}
  if (req.method!=='POST' || req.url!=='/capture') {res.writeHead(404).end();return;}
  if (busy || stopping) {res.writeHead(503).end();return;}
  busy=true;
  const requestDeadline=setTimeout(()=>req.destroy(),10000);
  try {
    let size=0; const chunks=[];
    for await (const chunk of req) {
      size+=chunk.length;
      if(size>8192) {req.destroy();return;}
      chunks.push(chunk);
    }
    clearTimeout(requestDeadline);
    const job=parseJob(Buffer.concat(chunks).toString('utf8'),origins);
    const {image,videoStatus}=await capture(job);
    res.writeHead(200,{'content-type':'image/png','content-length':image.length,'x-capture-video-status':videoStatus}).end(image);
  } catch(err) {
    log('capture_failed',{error:err.name});
    if(!res.destroyed) res.writeHead(422).end('Capture failed');
  } finally {clearTimeout(requestDeadline);busy=false;}
});
server.on('error', err=>{log('server_error',{error:err.code});process.exit(1)});
await getBrowser(); // fail closed if sandbox cannot launch
server.listen(socket,async()=>{
  try {await chmod(socket,0o660);log('ready');}
  catch {process.exit(1);}
});
for(const signal of ['SIGTERM','SIGINT']) process.on(signal,()=>{
  if(stopping)return;
  stopping=true;
  server.close(async()=>{try{await browser?.close();process.exit(0)}catch{process.exit(1)}});
  setTimeout(()=>process.exit(1),60000).unref();
});
