import { message as runtimeMessage } from '../../shared/messages';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { AudioEngine } from '../audio/audio-engine';
import { audioEncoder, ffmpegPath } from '../audio/flac-encoder';
import { mediaCorsHeaders } from './cors';
import { playbackLog } from '../runtime/playback-log';
export class LiveServer extends EventEmitter {
 private server?:http.Server;
 private clients=new Set<(reason:string)=>void>();
 requests=0;
 encodedBytes=0;
 get connections(){return this.clients.size;}
 async start(address:string,receiverIp:string,engine:AudioEngine,encoding:'flac'|'mp3'='flac'):Promise<string>{
  ffmpegPath();
  const token=randomBytes(16).toString('hex');
  const server=http.createServer((request,response)=>{
   if(request.socket.remoteAddress!==receiverIp||request.url!==`/${token}.${encoding}`){response.writeHead(404).end();return;}
   for(const [key,value] of Object.entries(mediaCorsHeaders()))response.setHeader(key,value);
   if(request.method==='OPTIONS'){response.writeHead(204).end();return;}
   if(!['GET','HEAD'].includes(request.method??'')){response.writeHead(405,{Allow:'GET, HEAD'}).end();return;}
   if(request.headers.range && request.headers.range!=='bytes=0-'){response.writeHead(416).end();return;}
   if(this.clients.size>=4 && request.method==='GET'){response.writeHead(503,{'Retry-After':'1'}).end();return;}
   response.useChunkedEncodingByDefault=encoding==='mp3';
   response.writeHead(200,{'Content-Type':encoding==='mp3'?'audio/mpeg':'audio/flac','Accept-Ranges':'none','Cache-Control':'no-store',Connection:'close','transferMode.dlna.org':'Streaming','contentFeatures.dlna.org':'DLNA.ORG_OP=00;DLNA.ORG_CI=0'});
   if(request.method==='HEAD'){response.end();return;}
   const streamRequest=++this.requests;
   const encoder=audioEncoder(engine.format,encoding);let closed=false,stderr='',queueLevel=0;
   const bytesPerSecond=engine.format.sampleRate*4;
   let blockedAt: number | undefined;
   let reportedBackpressure=false;
   const close=(reason:string)=>{
    if(closed)return;closed=true;engine.off('pcm',write);this.clients.delete(close);
    playbackLog('relay.httpClosed',{encoding,request:streamRequest,reason,
     blockedMs:blockedAt===undefined?undefined:Math.round(performance.now()-blockedAt)});
    clearInterval(check);encoder.stdout.unpipe(response);encoder.stdin.destroy();encoder.kill();response.destroy();
   };
   const fail=(message:string,reason:string)=>{
    playbackLog('relay.httpStreamError',{
     encoding, request:streamRequest, encoderInputBytes:encoder.stdin.writableLength,
     encoderOutputBytes:encoder.stdout.readableLength, httpPendingBytes:response.writableLength,
     socketPendingBytes:response.socket?.writableLength,
    });
    this.emit('client-error',message);close(reason);
   };
   const write=(pcm:Buffer)=>{
    if(closed)return;
    const queued=encoder.stdin.writableLength;
    if(queued>bytesPerSecond*2){fail(runtimeMessage('runtime126'),'encoder-input-overflow');return;}
    encoder.stdin.write(pcm);
    const pending=encoder.stdin.writableLength;
    const level=Math.floor(pending/(bytesPerSecond/2));
    if(level>queueLevel)playbackLog('relay.encoderQueue',{
     encoding,request:streamRequest,pcmBytes:pcm.length,encoderInputBytes:pending,
     queueMs:Math.round(pending*1000/bytesPerSecond),encodedBytes:this.encodedBytes,
    });
    queueLevel=level;
   };
   encoder.on('error',error=>{if(!closed)fail(`FFmpeg: ${error.message}`,'encoder-error');});
   encoder.stdin.on('error',error=>{if(!closed)fail(`FFmpeg stdin: ${error.message}`,'encoder-stdin-error');});
   encoder.stdout.on('error',error=>{if(!closed)fail(`FFmpeg stdout: ${error.message}`,'encoder-stdout-error');});
   encoder.stderr.on('data',data=>{stderr=(stderr+data.toString()).slice(-2000);});
   encoder.on('exit',code=>{if(!closed)fail(runtimeMessage('runtime127', {p0: code, p1: stderr}),'encoder-exit');});
   encoder.stdout.on('data',(data:Buffer)=>{this.encodedBytes+=data.length;});
   encoder.stdout.pipe(response);
   // Observe after pipe's data listener has called response.write().
   encoder.stdout.on('data',()=>{
    if(closed||blockedAt!==undefined||!response.writableNeedDrain)return;
    blockedAt=performance.now();
    if(!reportedBackpressure)playbackLog('relay.httpBackpressure',{
     encoding,request:streamRequest,httpPendingBytes:response.writableLength,
     socketPendingBytes:response.socket?.writableLength,
    });
   });
   response.on('drain',()=>{
    if(blockedAt===undefined)return;
    if(!reportedBackpressure)playbackLog('relay.httpDrain',{
     encoding,request:streamRequest,blockedMs:Math.round(performance.now()-blockedAt),
    });
    reportedBackpressure=true;blockedAt=undefined;
   });
   const check=setInterval(()=>{if(response.writableLength>1024*1024)fail(runtimeMessage('runtime128'),'http-output-overflow');},1000);
   response.on('close',()=>close('response-close'));
   response.on('error',()=>close('response-error'));
   this.clients.add(close);engine.on('pcm',write);
   const initial=engine.snapshot();if(initial.length)write(initial);
  });
  this.server=server;server.maxConnections=8;server.headersTimeout=10000;server.requestTimeout=0;server.timeout=0;
  await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,address,()=>{server.off('error',reject);resolve();});});
  server.on('error',error=>this.emit('server-error',error.message));
  const info=server.address();if(!info||typeof info==='string')throw new Error(runtimeMessage('runtime129'));
  return `http://${address}:${info.port}/${token}.${encoding}`;
 }
 disconnect(){for(const close of [...this.clients])close('server-disconnect');}
 async close(){
  this.disconnect();
  const server=this.server;this.server=undefined;
  if(server){server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
 }
}
