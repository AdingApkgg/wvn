import React,{StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {CdnSettings} from '../src/accounts/cdn-settings';
import {ResourceDownloads,useResourceDownloads} from '../src/player/resource-downloads';
import '../src/styles.css';
import '../src/ui-system.css';
import '../src/dashboard.css';
import '../src/kumo.css';
import '../src/template.css';
import '../src/ons/reader.css';

function Player(){
 const downloads=useResourceDownloads({origin:location.origin,pilot:window.pilot,onFile:()=>{}});
 window.downloads=downloads;
 return <ResourceDownloads downloads={downloads} running={false}/>;
}
const account={me:{user:{id:'synthetic'}},api:{
 dashCdn:async()=>window.settings,
 dashSetCdn:async({body})=>{
   const {credentials,...settings}=body;
   if(credentials.length!==1||credentials[0].secret!=='synthetic-only'||credentials[0].keyId!=='dummy')throw Error('credential input missing');
   window.saved={...settings,credentialedIds:[credentials[0].id],canEncrypt:true,revision:1};
   return window.saved;
 }
}};
createRoot(document.getElementById('app')).render(<StrictMode>{window.pilot?<Player/>:<CdnSettings account={account}/>}</StrictMode>);
