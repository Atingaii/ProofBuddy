import{b4 as u,cE as i,aF as p,al as h}from"./index-B84RN1MH.js";/**
 * @license lucide-react v0.487.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const k=[["circle",{cx:"8",cy:"8",r:"6",key:"3yglwk"}],["path",{d:"M18.09 10.37A6 6 0 1 1 10.34 18",key:"t5s6rm"}],["path",{d:"M7 6h1v4",key:"1obek4"}],["path",{d:"m16.71 13.88.7.71-2.82 2.82",key:"1rbuyh"}]],v=u("coins",k);/**
 * @license lucide-react v0.487.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const g=[["path",{d:"M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z",key:"zw3jo"}],["path",{d:"M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12",key:"1wduqc"}],["path",{d:"M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17",key:"kqbvx6"}]],M=u("layers",g);/**
 * @license lucide-react v0.487.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const b=[["rect",{width:"20",height:"14",x:"2",y:"3",rx:"2",key:"48i651"}],["line",{x1:"8",x2:"16",y1:"21",y2:"21",key:"1svkeh"}],["line",{x1:"12",x2:"12",y1:"17",y2:"21",key:"vw1qmm"}]],N=u("monitor",b);function q(t,s,o=2){const a=typeof t=="number"?t:typeof t=="string"&&t.trim()!==""?Number(t):NaN;if(!Number.isFinite(a)||a<0)return"—";const r=s===!0;return!r&&a===0?"—":`$${a.toFixed(o)}${r?"":"*"}`}function w(t,s,o,a){const[r,f]=i.useState(0),[l,c]=i.useState({key:t,data:null,loading:!0,error:""}),y=i.useCallback(()=>f(n=>n+1),[]);return i.useEffect(()=>{let n=!0;c({key:t,data:null,loading:!0,error:""});const d=p(s);return d.promise.then(e=>{n&&c({key:t,data:e,loading:!1,error:""})},e=>{const m=e instanceof h||e instanceof Error&&"status"in e&&e.status===504;n&&c({key:t,data:null,loading:!1,error:m?a:e instanceof Error?e.message:o})}),()=>{n=!1,d.cancel()}},[t,s,r,o,a]),{...l.key===t?l:{data:null,loading:!0,error:""},reload:y}}export{v as C,M as L,N as M,q as f,w as u};
