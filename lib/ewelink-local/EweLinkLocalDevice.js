'use strict';
const { localMsg } = require('../utils/LocalizedMessage');
const Homey=require('homey');
const EweLinkLANClient=require('./EweLinkLANClient');
const { smartParse } = require('../managers/SmartDivisorManager');

class EweLinkLocalDevice extends Homey.Device{
  async onInit(){
    try { require('../metering/EstimatedMeteringFleet').installLater(this); } catch (_e) { /* P3593 estimated metering fallback, optional */ }
    this.log('[EWE] Init eWeLink local device');
    // P3072: onSettings/repair pass the values Homey has not committed yet
    const s=Object.assign({},this.getSettings(),this._pendingSettings||{});
    this._pendingSettings=null;
    this._deviceId=s.device_id||this.getData().id;
    this._apiKey=s.api_key||'';
    this._ip=s.ip||null;
    this._encrypt=s.encrypt!==false;
    this._prevCaps={};

    if(!this._deviceId){this.setUnavailable(localMsg(this, 'missing_device_id', 'Missing device_id')).catch(()=>{});return;}

    this._client=new EweLinkLANClient({homey:this.homey,deviceId:this._deviceId,apiKey:this._apiKey,ip:this._ip,encrypt:this._encrypt,log:this.log.bind(this)});
    this._client.on('connected',()=>{this.setAvailable().catch(()=>{});this.log('[EWE] Online');});
    this._client.on('state-update',(data)=>this._processState(data));
    this._client.on('error',(e)=>{this.log(`[EWE] Error:${e.message}`);this.setUnavailable(localMsg(this, 'disconnected', 'Device disconnected')).catch(()=>{});});
    this._registerCapListeners();
    // v9.0.412 (P92.117): UNIVERSAL button.N UI listeners (eWeLink) -
    // press -> toggle the matching outlet via LAN client.
    this._registerButtonUILocalListeners();
    if(this._ip){try{await this._client.connect();}catch(e){this.log(`[EWE] Init connect fail:${e.message}`);this.setUnavailable(localMsg(this, 'connection_failed', 'Connection failed')).catch(()=>{});}}
    else {this.setUnavailable(localMsg(this, 'no_ip', 'No IP - configure in settings')).catch(()=>{});}
    this.log('[EWE] Init done');
  }

  /**
   * v9.0.412 (P92.117): button.N UI listeners for eWeLink local devices.
   * Press button.N -> toggle outlet N via LAN client (with state tracking).
   */
  _registerButtonUILocalListeners(){
    if(this._buttonUILocalListenersRegistered){return;}
    this._buttonUILocalListenersRegistered=true;
    const caps=(typeof this.getCapabilities==='function'&&this.getCapabilities())||[];
    for(const cap of caps){
      const m=/^button\.(\d+)$/.exec(cap);
      if(!m){continue;}
      const gang=parseInt(m[1],10);
      try{
        this.registerCapabilityListener(cap,async()=>{
          this.log(`[BUTTON-UI] ${cap} pressed (virtual)`);
          try{
            const gangCap=this.hasCapability(`onoff.gang${gang}`)?`onoff.gang${gang}`
              :gang===1&&this.hasCapability('onoff')?'onoff':null;
            if(gangCap&&this._client){
              const current=this.getCapabilityValue(gangCap)===true;
              const outlet=gang===1?undefined:gang;
              await this._client.setSwitch(!current,outlet);
              await this.setCapabilityValue(gangCap,!current).catch(()=>{});
              this._prevCaps[gangCap]=!current;
            }
          }catch(e){this.log('[BUTTON-UI] action failed:',e.message);}
          return true;
        });
      }catch(e){this.log(`[BUTTON-UI] could not register ${cap}: ${e.message}`);}
    }
  }

  get stateMappings(){return{};}

  async _processState(data){
    const m=this.stateMappings;
    for(const[key,cfg]of Object.entries(m)){
      let val=data[key];
      if(val===undefined){continue;}
      if(typeof cfg.transform==='function'){val=cfg.transform(val);}
      // v9.0.40: SmartDivisorManager for eWeLink devices with smartDivisor: true
      else if(cfg.smartDivisor===true&&typeof val==='number'){
        val=smartParse(val, key, {
          manufacturerName: this.getSetting?.('zb_manufacturer_name') || '',
          capability: cfg.capability,
          deviceId: this._deviceId || '',
          protocol: 'wifi',
        });
      }
      else if(cfg.divisor&&typeof val==='number'){val=val/cfg.divisor;}
      if(val!==null&&val!==undefined&&cfg.capability){
        await this.setCapabilityValue(cfg.capability,val).catch(err => this.error(err));
        this.log(`[EWE] ${key} -> ${cfg.capability} = ${val}`);
        this._prevCaps[cfg.capability]=val;
      }
    }
    // Handle switches array
    if(data.switches&&Array.isArray(data.switches)){
      for(const sw of data.switches){
        const cap=m[`switch_${sw.outlet}`];
        if(cap&&cap.capability){
          const v=sw.switch==='on';
          await this.setCapabilityValue(cap.capability,v).catch(err => this.error(err));
          this._prevCaps[cap.capability]=v;
        }
      }
    }
  }

  _registerCapListeners(){
    // Override in subclass
  }

  async onSettings({oldSettings,newSettings,changedKeys}){
    const reconnect=['ip','api_key','device_id','encrypt'];
    if(changedKeys.some(k=>reconnect.includes(k))){
      this.log('[EWE] Settings changed, reconnecting');
      await this.reconnectWithSettings(newSettings);
    }
  }

  /** P3072: drop the LAN client and start again with these settings (repair + settings page). */
  async reconnectWithSettings(settings){
    if(this._client){try{await this._client.destroy();}catch(_e){/* already closed */}this._client=null;}
    this._prevCaps={};
    this._pendingSettings=Object.assign({},settings||{});
    await this.onInit();
  }

  onDiscoveryResult(dr){return dr.id===this._deviceId;}
  async onDiscoveryAvailable(dr){this._onDiscoveryIP(dr);}
  onDiscoveryAddressChanged(dr){this._onDiscoveryIP(dr);}
  onDiscoveryLastSeenChanged(dr){}
  _onDiscoveryIP(dr){
    if(dr.address&&dr.address!==this._ip){
      this.log('[EWE] mDNS IP update:',this._ip,'->',dr.address);
      this._ip=dr.address;
      if(this._client){this._client.updateIP(dr.address);this._client.connect().catch(()=>{});}
      this.setSettings({ip:dr.address}).catch(()=>{});
    }
  }

  /**
   * Mark app command to prevent echo feedback triggering flows
   */
  markAppCommand(gang, value) {
    this._appCommandPending = true;
    if (this._appCommandTimeout) {clearTimeout(this._appCommandTimeout);}
    this._appCommandTimeout = this.homey.setTimeout(() => { if (this._destroyed) {return;} this._appCommandPending = false; }, 2000);
  }

  async onDeleted(){
    try { require('../metering/EstimatedMeteringFleet').uninstall(this); } catch (_e) { /* P3593 */ }
    this.log('[EWE] Deleted');
    if(this._client){await this._client.destroy();}
    if(super.onDeleted){await super.onDeleted();}
  }
}

module.exports = EweLinkLocalDevice;
