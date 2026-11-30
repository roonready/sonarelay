import { message as runtimeMessage } from '../../shared/messages';
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import { interfaces } from '../network/interfaces';
import { receiverController, type ReceiverController } from '../receivers/controller';
import { readVolume } from '../receivers/volume';
import { AudioEngine } from './audio-engine';
import type { AudioSource } from './audio-source';
import { AirplayOutput } from '../airplay2/output';
import { LiveServer } from '../media-server/live-server';
import { Controller } from '../dlna/controller';
import type { RendererDevice, LiveState, PlaybackCommand } from '../../shared/types';
import { playbackError, playbackLog } from '../runtime/playback-log';
export class LiveSession extends EventEmitter {
 private source?:AudioSource;
 private streamTitle='SonaRelay Live';
 private engine?:AudioEngine;
 private server?:LiveServer;
 private airplay?:AirplayOutput;
 private controller?:ReceiverController;
 private timer?:NodeJS.Timeout;
 private url='';
 private connected=false;
 private commandBusy=false;
 private volumeSupported=false;
 private lastInput=Date.now();
 private checkingPlayback=false;
 private awaitingPlayback=false;
 private playbackRevision=0;
 private playbackStartedAt=0;
 private lastLogState='';
 private lastLogAt=0;
 private recovery?: { attempts: number; deadline: number };
 private recoveryTask?: Promise<void>;
 private encodedBytesAtHttpError?: number;
 private async checkPlayback(){
  if(!this.awaitingPlayback||!this.connected||this.commandBusy||this.checkingPlayback||this.state.playbackReady)return;
  const id=this.state.sessionId,revision=this.playbackRevision,controller=this.controller,output=this.airplay;
  this.checkingPlayback=true;
  try{
   if(output){
    // AirPlay reports clock exchanges, not a speaker playback status. Include
    // the sender's two-second RTP presentation lead in its readiness estimate.
    if(output.isPlaying&&output.packets>0&&output.timingExchanges>0&&Date.now()-this.playbackStartedAt>=2000)this.state.playbackReady=true;
   }else if(controller){
    const info=await controller.transport();
    if(!this.state.active||this.state.sessionId!==id||this.commandBusy||revision!==this.playbackRevision)return;
    const status=String(info.CurrentTransportState??runtimeMessage('runtime026'));
    const streamResumed=this.encodedBytesAtHttpError===undefined||
     (this.server?.encodedBytes??0)>this.encodedBytesAtHttpError;
    this.state.playbackReady=status==='PLAYING'&&info.PlaybackReady!==false&&(this.server?.connections??0)>0&&streamResumed;
    if(!this.recovery||this.state.playbackReady)this.state.status=status;
   }
   if(this.state.playbackReady){
    this.awaitingPlayback=false;
    if(this.recovery||this.encodedBytesAtHttpError!==undefined){
     this.recovery=undefined;this.encodedBytesAtHttpError=undefined;this.state.error='';
     playbackLog('relay.recovered',{sessionId:id});
    }
   }
   if(this.state.active&&this.state.sessionId===id)this.publish();
  }catch{/* Retry readiness; a failed status query is not a Play acknowledgement. */}
  finally{this.checkingPlayback=false;}
 }
 private recoverHttp(now: number){
  const {server,controller}=this;
  if(!server||!controller||!this.connected||this.commandBusy||this.recoveryTask)return;
  if(!this.recovery){
   if(server.connections||!server.requests||(!this.awaitingPlayback&&!this.state.playbackReady))return;
   this.playbackRevision++;
   this.state.playbackReady=false;
   this.awaitingPlayback=true;
   this.recovery={attempts:0,deadline:now+2000};
   this.state.status=runtimeMessage('relay.reconnecting');
   this.state.error='';
   playbackLog('relay.httpLost',{sessionId:this.state.sessionId});
   return;
  }
  const recovery=this.recovery;
  if(now<recovery.deadline)return;
  if(recovery.attempts>=2){void this.fail(runtimeMessage('relay.reconnectFailed'));return;}
  const id=this.state.sessionId,revision=++this.playbackRevision;
  const current=()=>this.state.active&&this.state.sessionId===id&&this.playbackRevision===revision;
  recovery.attempts++;
  playbackLog('relay.reconnectAttempt',{sessionId:id,attempt:recovery.attempts});
  this.recoveryTask=(async()=>{
   try{
    await controller.stop().catch(()=>{});
    if(!current())return;
    server.disconnect();
    await controller.setUri(this.url,this.streamTitle,undefined,this.state.encoding==='mp3'?'audio/mpeg':'audio/flac');
    if(current())await controller.play();
   }catch(error){playbackLog('relay.reconnectError',{sessionId:id,error:playbackError(error)});}
   finally{recovery.deadline=Date.now()+8000;}
  })().finally(()=>{this.recoveryTask=undefined;});
 }
 state:LiveState={volume:null,sessionId:'',deviceId:'',active:false,connected:false,status:runtimeMessage('runtime027'),error:'',sampleRate:0,pcmBytes:0,encodedBytes:0,connections:0,httpRequests:0};
 constructor(private selectedAddress:()=>string){super();}
 private publish(){
  if(this.engine)this.state.pcmBytes=this.engine.bytes;
  if(this.server){this.state.connections=this.server.connections;this.state.httpRequests=this.server.requests;this.state.encodedBytes=this.server.encodedBytes;}
  if(this.airplay){this.state.packets=this.airplay.packets;this.state.timingExchanges=this.airplay.timingExchanges;this.state.underruns=this.airplay.underruns;}
  const {sessionId,active,connected,playbackReady,status,error,connections,pcmBytes,encodedBytes,httpRequests,packets,timingExchanges,underruns}=this.state;
  const summary={sessionId,active,connected,playbackReady,status:playbackError(status),error:playbackError(error),connections};
  const key=JSON.stringify(summary);
  const now=Date.now();
  if(key!==this.lastLogState || (active && now-this.lastLogAt>=30000)){
   playbackLog('relay.state',{...summary,pcmBytes,encodedBytes,httpRequests,packets,timingExchanges,underruns,
    lastPcmAgeMs:this.engine?.lastDataAt ? now-this.engine.lastDataAt : undefined});
   this.lastLogState=key;this.lastLogAt=now;
  }
  this.emit('state',{...this.state});
 }
 async begin(device:RendererDevice,address:string,sampleRate:number,input:{source:AudioSource;title:string}):Promise<LiveState>{
  if(this.commandBusy)throw new Error(runtimeMessage('runtime028'));
  await this.stop();
  const controller = device.protocol === 'airplay2' ? undefined : receiverController(device,address);
  const encoding = device.protocol === 'airplay2' ? 'alac'
   : device.protocol === 'cast' ? 'mp3'
   : controller instanceof Controller ? await controller.liveEncoding() : 'flac';
  const source=input.source;
  this.streamTitle=input.title;
  const engine=new AudioEngine(source,{sampleRate,channels:2,bitDepth:16});
  const server=new LiveServer();
  this.source=source;this.engine=engine;this.server=device.protocol==='airplay2'?undefined:server;this.controller=controller;
  this.volumeSupported=!!(device.capabilities?.includes('SetVolume')||device.services?.some(service=>service.actions.includes('SetVolume')));
  if(device.protocol==='airplay2')this.airplay=new AirplayOutput(device,address);
  this.state={playbackReady:false,encoding,volume:null,sessionId:randomBytes(16).toString('hex'),deviceId:device.id,active:true,connected:false,status:runtimeMessage('runtime029', {p0: encoding.toUpperCase()}),error:'',sampleRate,pcmBytes:0,encodedBytes:0,connections:0,httpRequests:0};
  playbackLog('relay.begin',{sessionId:this.state.sessionId,protocol:device.protocol,encoding,sampleRate});
  try {
   await engine.start();
   if(this.airplay){const output=this.airplay;output.on('failure',message=>{if(this.airplay===output)void this.fail(message);});await output.prepare(engine,this.streamTitle);}
   else this.url=await server.start(address,device.ip,engine,encoding==='alac'?'flac':encoding);
   server.on('client-error',message=>{
    this.encodedBytesAtHttpError=server.encodedBytes;
    if(this.state.playbackReady){
     this.playbackRevision++;this.state.playbackReady=false;this.awaitingPlayback=true;
     this.state.status=runtimeMessage('relay.reconnecting');
    }
    this.state.error=message;this.publish();
   });
   server.on('server-error',message=>{void this.fail(message);});
   this.lastInput=Date.now();
   this.timer=setInterval(()=>{
    if(!this.state.active)return;
    if(this.selectedAddress()!==address||!interfaces().some(i=>i.address===address)){void this.fail(runtimeMessage('runtime030'));return;}
    if(Date.now()-(this.engine?.lastDataAt??this.lastInput)>8000){void this.fail(runtimeMessage('runtime031'));return;}
    this.recoverHttp(Date.now());
    if(this.state.active){this.publish();if(!this.recoveryTask)void this.checkPlayback();}
   },1000);
   this.publish();return {...this.state};
  }catch(error){playbackLog('relay.beginError',{sessionId:this.state.sessionId,error:playbackError(error)});await this.stop();throw error;}
 }
 async connect(sessionId:string){
  if(this.commandBusy)throw new Error(runtimeMessage('runtime034'));
  if(!this.state.active||sessionId!==this.state.sessionId)throw new Error(runtimeMessage('runtime032'));
  if(this.connected)return {...this.state};
  this.commandBusy=true;
  const controller=this.controller!,id=this.state.sessionId;
  const ensureActive=()=>{if(!this.state.active||this.state.sessionId!==id)throw new Error(runtimeMessage('runtime035'));};
  try{
   if(!this.engine?.bytes)throw new Error(runtimeMessage('runtime036'));
   if(this.volumeSupported){
    const output=this.airplay??controller;
    try{
     const volume=readVolume((await output.volume()).CurrentVolume);ensureActive();
     this.state.volume=volume;
    }catch{throw new Error('volume.unavailable');}
   }
   if(this.airplay){const output=this.airplay;await output.play();this.playbackStartedAt=Date.now();ensureActive();this.connected=true;this.awaitingPlayback=true;this.state.connected=true;this.state.status=runtimeMessage('runtime037');this.publish();return {...this.state};}
   await controller.setUri(this.url,this.streamTitle,undefined,this.state.encoding==='mp3'?'audio/mpeg':'audio/flac');ensureActive();
   await controller.play();ensureActive();
   this.connected=true;this.awaitingPlayback=true;this.state.connected=true;this.state.status=runtimeMessage('runtime038', {p0: (this.state.encoding??'flac').toUpperCase()});this.publish();return {...this.state};
  }catch(error){if(this.state.active&&this.state.sessionId===id)await this.fail((error as Error).message);throw error;}
  finally{this.commandBusy=false;}
 }
 async volume(value?:number){
  if(!this.state.active||(!this.controller&&!this.airplay))throw new Error('volume.unavailable');
  if(this.commandBusy)throw new Error(runtimeMessage('runtime040'));
  if(value!==undefined&&(!Number.isFinite(value)||value<0||value>100))throw new Error('volume.invalid');
  const id=this.state.sessionId,output=(this.airplay??this.controller)!;
  const ensureCurrent=()=>{if(!this.state.active||this.state.sessionId!==id||(this.airplay??this.controller)!==output)throw new Error(runtimeMessage('runtime035'));};
  this.commandBusy=true;
  try{
   if(value!==undefined){await output.volume(value);ensureCurrent();}
   const response=await output.volume();
   ensureCurrent();
   const current=readVolume(response.CurrentVolume);
   this.state.volume=current;this.publish();return current;
  }catch(error){if(value!==undefined&&this.state.active&&this.state.sessionId===id&&(this.airplay??this.controller)===output){this.state.volume=null;this.publish();}throw error;
  }finally{this.commandBusy=false;}
 }
 async command(command:PlaybackCommand,value?:number){
  if(!this.state.active||(!this.controller&&!this.airplay))throw new Error(runtimeMessage('runtime039'));
  if(this.commandBusy)throw new Error(runtimeMessage('runtime040'));
  this.commandBusy=true;
  if(command==='play'||command==='pause'){
   this.playbackRevision++;this.awaitingPlayback=command==='play';this.recovery=undefined;
  }
  try{
   if(command==='stop'){await this.stop();return {...this.state};}
   if(this.recoveryTask){
    const id=this.state.sessionId;
    await this.recoveryTask;
    if(!this.state.active||id!==this.state.sessionId)throw new Error(runtimeMessage('runtime035'));
   }
   if(this.airplay){
    if(command==='pause'){this.state.playbackReady=false;this.airplay.pause();}
    if(command==='play'){this.state.playbackReady=false;await this.airplay.play();this.playbackStartedAt=Date.now();}
    if(command==='volume'){if(typeof value!=='number')throw new Error(runtimeMessage('runtime012'));await this.airplay.volume(value);this.state.volume=value;}
    this.state.status=this.airplay.isPlaying?runtimeMessage('runtime041'):runtimeMessage('runtime042');this.publish();return {...this.state};
   }
   if(command==='pause'){this.state.playbackReady=false;await this.controller!.pause();}
   if(command==='play'){
    this.state.playbackReady=false;
    // Reconnect at the current PCM position after receiver pause; no stale queue.
    await this.controller!.stop();this.server!.disconnect();
    await this.controller!.setUri(this.url,this.streamTitle,undefined,this.state.encoding==='mp3'?'audio/mpeg':'audio/flac');
    await this.controller!.play();
   }
   if(command==='volume'){
    if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>100)throw new Error(runtimeMessage('runtime012'));
    await this.controller!.volume(value);this.state.volume=value;
   }
   const info=await this.controller!.transport();this.state.status=String(info.CurrentTransportState??runtimeMessage('runtime043'));this.publish();return {...this.state};
  }catch(error){this.state.error=(error as Error).message;this.publish();throw error;}
  finally{this.commandBusy=false;}
 }
 private async fail(message:string){
  playbackLog('relay.failure',{sessionId:this.state.sessionId,error:playbackError(message),
   lastPcmAgeMs:this.engine?.lastDataAt ? Date.now()-this.engine.lastDataAt : undefined});
  await this.stop();this.state.error=message;this.state.status=runtimeMessage('runtime044');this.publish();
 }
 async stop(){
  if(this.timer)clearInterval(this.timer);this.timer=undefined;
  this.playbackRevision++;this.awaitingPlayback=false;this.recovery=undefined;this.encodedBytesAtHttpError=undefined;this.state.error='';
  this.state.active=false;this.state.playbackReady=false;this.state.connected=false;this.connected=false;
  const controller=this.controller,server=this.server,engine=this.engine,airplay=this.airplay;this.airplay=undefined;
  this.controller=undefined;this.server=undefined;this.engine=undefined;this.source=undefined;
  // Release HTTP and FFmpeg even if the receiver no longer answers SOAP.
  await airplay?.stop();await server?.close();await engine?.stop();
  await this.recoveryTask;
  if(controller)await controller.stop().catch(()=>{});
  this.state.connections=0;this.state.status=runtimeMessage('runtime027');this.publish();
 }
}
