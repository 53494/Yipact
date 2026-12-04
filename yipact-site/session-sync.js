// Each browser reads the same meeting from Sites D1. Compare snapshots to keep the UI stable between changes.
export class SessionSocket {
  constructor({onEvent,onStatusChange}) {
    this.onEvent=onEvent;this.onStatusChange=onStatusChange;
    this.task=null;this.code=null;this.timer=null;this.last="";
  }
  connect(code) {
    if(this.code===code)return;
    this.disconnect();this.code=code;this.onStatusChange("connecting");
    this.poll(code);
  }
  async poll(code) {
    if(this.code!==code)return;
    let delay=document.hidden?4000:1500;
    try {
      const res=await fetch("/api/meetings/"+encodeURIComponent(code),{headers:{"X-Client-Id":getClientId()},cache:"no-store"});
      if(this.code!==code)return;
      if(res.status===403||res.status===404){this.onEvent("meeting.ended",{code});this.disconnect();return;}
      if(!res.ok)throw Error();
      const snapshot=await res.json();if(this.code!==code)return;
      if(!this.connected){this.connected=true;this.onStatusChange("connected");}
      const current=JSON.stringify(snapshot);
      if(current!==this.last){this.last=current;this.onEvent("session.snapshot",snapshot);}
      if(!this.task&&snapshot.messages.some(m=>m.translation_status==="translating")){
        const pending=apiRequest("/api/sessions/"+code+"/process",{method:"POST"}).catch(()=>{});
        this.task=pending;
        pending.finally(()=>{if(this.task===pending)this.task=null;});
      }
    } catch {if(this.code===code){this.connected=false;this.onStatusChange("reconnecting");delay=4000;}}
    if(this.code===code)this.timer=setTimeout(()=>this.poll(code),delay);
  }
  disconnect(){
    clearTimeout(this.timer);this.timer=null;this.code=null;this.task=null;this.last="";this.connected=false;this.onStatusChange("idle");
  }
}

