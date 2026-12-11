import http from 'node:http';

export class CaptureRejected extends Error {}

export async function render(job, socket) {
  return (await renderWithStatus(job, socket)).image;
}

export function renderWithStatus(job, socket=process.env.CAPTURE_SOCKET || '/run/capture-browser/renderer.sock') {
  return new Promise((resolve,reject)=>{
    const body=JSON.stringify(job);
    const req=http.request({socketPath:socket,path:'/capture',method:'POST',headers:{'content-type':'application/json','content-length':Buffer.byteLength(body)},signal:AbortSignal.timeout(65000)},res=>{
      if(res.statusCode===422){res.resume();reject(new CaptureRejected('Website could not be captured'));return;}
      if(res.statusCode!==200 || res.headers['content-type']!=='image/png'){res.resume();reject(new Error('Renderer HTTP '+res.statusCode));return;}
      let size=0; const chunks=[];
      res.on('data',chunk=>{size+=chunk.length;if(size>20*1024*1024){res.destroy(new Error('Image too large'));return;}chunks.push(chunk)});
      res.on('error',reject);
      res.on('end',()=>{
        const image=Buffer.concat(chunks);
        if(image.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'){reject(new Error('Invalid PNG'));return;}
        const status=res.headers['x-capture-video-status'];
        const videoStatus=['ready','timeout','no-video'].includes(status) ? status : undefined;
        resolve({image,videoStatus});
      });
    });
    req.on('error',reject);
    req.end(body);
  });
}
