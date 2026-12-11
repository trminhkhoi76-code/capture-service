import { SQSClient, ReceiveMessageCommand, DeleteMessageCommand } from '@aws-sdk/client-sqs';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseJob, captureOrigins, objectKey } from './job.js';
import { CaptureRejected, renderWithStatus } from './ipc.js';

const origins=captureOrigins(process.env);
const {AWS_REGION:region,SQS_QUEUE_URL:queue,S3_BUCKET:bucket}=process.env;
if(!region || !queue || !bucket) throw new Error('Missing AWS_REGION, SQS_QUEUE_URL or S3_BUCKET');
if(new URL(queue).protocol!=='https:') throw new Error('Queue URL must use HTTPS');
const sqs=new SQSClient({region,maxAttempts:2});
const s3=new S3Client({region:process.env.S3_REGION || region,maxAttempts:2});
let stopping=false;
const poll=new AbortController();
const log=(event,extra={})=>console.log(JSON.stringify({event,...extra}));
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{stopping=true;poll.abort();log('draining')});
async function processMessage(message) {
  const start=Date.now();
  const job=parseJob(message.Body,origins);
  let key=objectKey(job);
  let result;
  let videoStatus;
  let contentType='image/png';
  try {
    ({image:result,videoStatus}=await renderWithStatus(job));
  } catch(err) {
    if (!(err instanceof CaptureRejected)) throw err;
    key=key.replace(/\.png$/, '.failed');
    result=Buffer.alloc(0);
    contentType='application/octet-stream';
  }
  try {
    await s3.send(new PutObjectCommand({
      Bucket:bucket,Key:key,Body:result,ContentType:contentType,IfNoneMatch:'*',ServerSideEncryption:'AES256',
      Metadata:videoStatus ? {'video-status':videoStatus} : undefined,
    }),{abortSignal:AbortSignal.timeout(25000)});
  } catch(err) {
    if(err.$metadata?.httpStatusCode!==412)throw err;
    log('duplicate_output',{jobId:job.jobId});
  }
  await sqs.send(new DeleteMessageCommand({QueueUrl:queue,ReceiptHandle:message.ReceiptHandle}),{abortSignal:AbortSignal.timeout(15000)});
  log('job_done',{jobId:job.jobId,key,durationMs:Date.now()-start,videoStatus});
}
let failures=0;
while(!stopping){
  try {
    const response=await sqs.send(new ReceiveMessageCommand({QueueUrl:queue,WaitTimeSeconds:20,MaxNumberOfMessages:1,VisibilityTimeout:180}),{abortSignal:AbortSignal.any([poll.signal,AbortSignal.timeout(35000)])});
    failures=0;
    for(const message of response.Messages || []){
      if(stopping)break;
      try{await processMessage(message)}catch(err){log('job_failed',{messageId:message.MessageId,error:err.name});}
    }
  } catch(err){
    if(stopping)break;
    log('poll_failed',{error:err.name});
    await sleep(Math.min(30000,1000*2**Math.min(++failures,5)));
  }
}
sqs.destroy();s3.destroy();
