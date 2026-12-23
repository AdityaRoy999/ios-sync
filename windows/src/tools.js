const toolCommand=(key,enabled=false)=>window.ipc.postMessage(JSON.stringify({op:"tools",key,enabled}));
const toolBox=$("toolbox"),meters=new Map();
let audioCtx,playAt=0,remoteTimeout,held=false,remoteOn=false;
let toolResize;
function resetToolHeight(){
  toolResize?.cancel();
  toolResize = null;
}
toolBox.addEventListener("close", resetToolHeight);
window.addEventListener("resize", resetToolHeight);
reduced.addEventListener("change", resetToolHeight);
function pane(id){
 if (!$(id).hidden) return;
 // Sample the current animated height before switching to the new natural layout.
 const from = toolBox.offsetHeight;
 resetToolHeight();
 toolBox.scrollTop = 0;
 document.querySelectorAll(".toolPane").forEach(p=>p.hidden=p.id!==id);
 document.querySelectorAll("[data-pane]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.pane===id)));
 const to = toolBox.offsetHeight;
 if (toolBox.open && !reduced.matches && from && from !== to) {
   toolResize = toolBox.animate(
     [{height: from+"px", overflow:"hidden"}, {height: to+"px", overflow:"hidden"}],
     {duration: 260, easing: "cubic-bezier(.22,.72,.22,1)"}
   );
   toolResize.onfinish = event => {
     if (event.target === toolResize) toolResize = null;
   };
 }
 sheetMotion($(id),p=>"translateY("+4*(1-p)+"px)",175,.7);
}
document.querySelectorAll("[data-pane]").forEach(b=>b.onclick=()=>pane(b.dataset.pane));
let pendingPane=null;
function showToolPane(id,message){
 if(!online||document.querySelector("dialog[open]:not(#toolbox)")){
   notice(message);
   return;
 }
 if(!toolBox.open) $("toolsOpen").click();
 pane(id);
 $("toolState").textContent=message;
}
function requirePhone(action){
 if(online&&!idle){action();return}
 if(online){
   $("toolState").textContent="Reopen Luma on iPhone to resume";
   return;
 }
 pendingPane=document.querySelector(".toolPane:not([hidden])")?.id || "connectPane";
 closeToolbox();
 $("pair").click();
}
$("toolsOpen").onclick=()=>{
 $("toolPair").disabled=online;
 $("toolState").textContent=online?"Connected to iPhone":"Pair your iPhone to share";
 present(toolBox);
};
function closeToolbox(){
 resetToolHeight();
 toolBox.close();
}
toolBox.addEventListener("cancel", resetToolHeight);
$("closeTools").onclick=closeToolbox;
$("toolPair").onclick=()=>requirePhone(()=>{});
$("pairing").addEventListener("close",()=>{
 const id=pendingPane;
 pendingPane=null;
 if(id&&online)showToolPane(id,"Connected · Choose an action");
});
$("pushClip").onclick=()=>requirePhone(()=>toolCommand("share"));
$("takeClip").onclick=()=>toolCommand("copy");
$("allowRemote").onclick=()=>requirePhone(()=>toolCommand("remote",!remoteOn));
$("pauseBulk").onclick=()=>requirePhone(()=>toolCommand("pause",!held));
$("scanDup").onclick=()=>{
 $("scanDup").disabled=true;$("dups").textContent="Comparing files…";toolCommand("duplicates");
};
$("fullLive").onclick=()=>$("studio").requestFullscreen().catch(()=>notice("Full screen unavailable"));
function muteLive(){
 if(audioCtx)audioCtx.close();
 audioCtx=null;playAt=0;$("audioOn").textContent="Listen to microphone";
}
$("audioOn").onclick=()=>{
 if(!online||idle)return requirePhone(()=>{});
 if(audioCtx){muteLive();$("toolState").textContent="Microphone muted";return}
 audioCtx=new AudioContext();
 $("toolState").textContent="Listening · Start Microphone stream on iPhone";
 audioCtx.resume().catch(()=>{muteLive();$("toolState").textContent="Audio unavailable. Check Windows sound settings."});$("audioOn").textContent="Mute microphone";
};
toolBox.addEventListener("close",()=>{
 if(remoteOn)toolCommand("remote",false);
 personal=[];$("recordFilter").value="";$("personList").replaceChildren();
 muteLive();$("liveFrame").removeAttribute("src");$("liveFrame").hidden=true;
});
function streamAudio(v){
 if(!audioCtx||!toolBox.open||$("livePane").hidden)return;
 if($("toolState").textContent!=="Playing iPhone audio")$("toolState").textContent="Playing iPhone audio";
 const rate=Number(v.rate);
 if(rate<8000||rate>96000||!Number.isFinite(rate))return;
 const raw=Uint8Array.from(atob(v.samples),c=>c.charCodeAt(0));
 if(raw.length%4||!raw.length)return;
 const samples=new Float32Array(raw.buffer);
 const b=audioCtx.createBuffer(1,samples.length,rate);
 b.copyToChannel(samples,0);
 const src=audioCtx.createBufferSource();src.buffer=b;src.connect(audioCtx.destination);
 if(playAt>audioCtx.currentTime+.45)return;
 playAt=Math.max(playAt,audioCtx.currentTime+.035);src.start(playAt);playAt+=b.duration;
}
function meter(v){
 let m=meters.get(v.meter),now=performance.now();
 if(!m||m.done||v.moved<m.n){
  if(!meters.size)$("rates").replaceChildren();
  m?.row.remove();
  const row=document.createElement("div"),title=document.createElement("strong"),bar=document.createElement("progress"),detail=document.createElement("p");
  title.textContent=(v.inbound?"Receiving · ":"Sending · ")+v.label;
  row.append(title,detail,bar);$("rates").prepend(row);
  m={row,bar,detail,time:now,n:v.moved};meters.set(v.meter,m);
 }
 const dt=(now-m.time)/1000;
 if(dt>.3){
  m.speed=(v.moved-m.n)/dt;m.time=now;m.n=v.moved;
 }
 const speed=m.speed;
 m.bar.max=v.total;m.bar.value=v.moved;
 m.detail.textContent=(v.moved/1048576).toFixed(1)+" / "+(v.total/1048576).toFixed(1)+" MiB"+
 (v.moved===v.total?" · Finalizing":speed?" · "+(speed/1048576).toFixed(1)+" MiB/s · "+Math.ceil((v.total-v.moved)/speed)+" s left":"");
 if(meters.size>100)for(const [id,item] of meters)if(item.done){item.row.remove();meters.delete(id);break}
}
function toolEvent(v){
 if(v.workspace){
  if(v.workspace==="remote"){
    showToolPane("connectPane",remoteOn?"Remote is enabled":"iPhone remote · Choose Allow to begin");
  }else{
    const mic=v.workspace==="mic";
    $("liveHelp").textContent=mic?"Microphone connected. Choose Listen to microphone.":"Waiting for the first frame…";
    showToolPane("livePane",mic?"Microphone connected":"Video connected");
  }
  return true;
 }
 if(v.control&& !toolBox.open){toolCommand("remote",false);return true}
 if(v.meter){meter(v);return true}
 if(v.completedMedia)toolEvent({transfer:v.completedMedia,result:"Saved on iPhone"});
 if(v.result||v.saved||v.failed){
  const m=meters.get(v.transfer||v.saved||v.failed);
  if(m){m.done=true;m.detail.textContent=v.result||(v.failed?"Failed":"Saved")}
 }
 if(v.idle && remoteOn)toolCommand("remote",false);
 if(v.offline||v.expired||v.qr){
   $("toolPair").disabled=false;
   meters.clear();$("rates").textContent="No large transfers this session";
   $("clipText").textContent="Send text or an image, then tap Receive clipboard on iPhone.";
   $("takeClip").disabled=true;
   toolEvent({control:false});toolEvent({paused:false});toolEvent({liveStop:true});
   $("toolState").textContent="Pair your iPhone to share";
 }
 if(v.toolStatus){
   $("toolState").textContent=v.toolStatus;
   if(v.toolStatus==="Copied to Windows")$("takeClip").disabled=true;
   return true
 }
 if(v.clip!==undefined){
    $("clipText").textContent=v.clip;
    $("takeClip").disabled=false;
    if(toolBox.open&&online)showToolPane("connectPane","From iPhone · Choose Copy received");
 }
 if(v.result==="Saved in Downloads"&&/^(Contacts( \(\d+\))?\.vcf|Calendar( \(\d+\))?\.ics)$/i.test(v.name||"")){
   showToolPane("recordsPane","Export saved · Choose Load latest");
 }
 if(v.control!==undefined){
   remoteOn=v.control;clearTimeout(remoteTimeout);
   $("allowRemote").classList.toggle("active",remoteOn);
   $("allowRemote").textContent=remoteOn?"Revoke":"Allow";
   if(remoteOn)remoteTimeout=setTimeout(()=>toolCommand("remote",false),600000);
   return true;
 }
 if(v.paused!==undefined){held=v.paused;$("pauseBulk").textContent=held?"Resume":"Pause";return true}
 if(v.records){readPersonal(v.records);return true}
 if(v.duplicates){
  $("scanDup").disabled=false;
  $("dups").textContent=v.duplicates.length+" duplicate groups · "+v.skipped+" skipped";
  for(const files of v.duplicates){const row=document.createElement("div");row.textContent=files.join("\n");$("dups").append(row)}
  return true;
 }
 if(v.frame){
   if(toolBox.open&&!$("livePane").hidden){$("liveFrame").src="data:image/jpeg;base64,"+v.frame;$("liveFrame").hidden=false}
   return true;
 }
 if(v.samples){streamAudio(v);return true}
 if(v.liveStop){$("liveHelp").textContent="Start Camera stream or Mirror Luma in iPhone Tools.";
   if(toolBox.open&&!$("livePane").hidden)$("toolState").textContent="Stream stopped";
   muteLive();$("liveFrame").hidden=true;$("liveFrame").removeAttribute("src");return true}
 return false;
}
let personal=[];
$("readRecords").onclick=()=>toolCommand("records");
function readPersonal(files){
 personal=[];
 if(!toolBox.open)return;
 for(const file of files){
   const blocks=file.replace(/\r?\n[ \t]/g,"").split(/BEGIN:(?:VCARD|VEVENT)\r?\n/i).slice(1);
   for(const block of blocks){
     const fields={};
     for(const line of block.split(/\r?\n/)){
       if(line.startsWith("END:"))break;
       const at=line.indexOf(":");
       if(at<=0)continue;
       const key=line.slice(0,at).split(";")[0].split(".").pop().toUpperCase();
       const value=line.slice(at+1).replace(/\\([,;\\n])/g,(_,k)=>k==="n"?" ":k);
       (fields[key]??=[]).push(value);
     }
     const date=(value)=>value?.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/,(_,y,m,d,h,i,s)=>new Date(Date.UTC(+y,+m-1,+d,+h,+i,+s)).toLocaleString());
     if(fields.DTSTART)personal.push({name:fields.SUMMARY?.[0]||"Event",info:[date(fields.DTSTART[0]),date(fields.DTEND?.[0])].filter(Boolean).join(" – "),order:"1"+fields.DTSTART[0]});
     else if(fields.FN||fields.TEL||fields.EMAIL)personal.push({name:fields.FN?.[0]||"Contact",info:[...(fields.TEL||[]),...(fields.EMAIL||[])].join(" · "),order:"0"+(fields.FN?.[0]||"")});
   }
 }
 personal.sort((a,b)=>a.order.localeCompare(b.order));
 showPeople();
}
function showPeople(){
 const query=$("recordFilter").value.trim().toLowerCase(),list=$("personList");
 const results=personal.filter(v=>(v.name+" "+v.info).toLowerCase().includes(query));
 list.textContent=!personal.length?"No records loaded. On iPhone, open Tools and export contacts or calendar first.":results.length+" results";
 let at=0;
 function page(){
  for(const item of results.slice(at,at+80)){
    const row=document.createElement("div"),name=document.createElement("strong"),details=document.createElement("p");
    name.textContent=item.name;details.textContent=item.info;row.append(name,details);list.append(row);
  }
  at+=80;
  if(at<results.length){
   const more=document.createElement("button");more.textContent="Show more";more.onclick=()=>{more.remove();page()};list.append(more);
  }
 }
 page();
}
$("recordFilter").oninput=showPeople;
$("routeLive").onclick=async()=>{
 try{
  if(!online||idle)return requirePhone(()=>{});
  if(!audioCtx)$("audioOn").click();
  if(!navigator.mediaDevices?.selectAudioOutput||!audioCtx.setSinkId)throw Error();
  const output=await navigator.mediaDevices.selectAudioOutput();
  await audioCtx.setSinkId(output.deviceId);
  $("toolState").textContent=output.label||"Output changed";
 }catch{$("toolState").textContent="Choose Luma output in Windows Volume mixer"}
};
