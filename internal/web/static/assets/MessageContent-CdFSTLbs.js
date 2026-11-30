const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/markdownSyntax-F-EE1xZl.js","assets/index-BUjq5f38.js","assets/index-KlwHA6y8.css"])))=>i.map(i=>d[i]);
import{D as v,af as p,_ as $,a0 as C}from"./index-BUjq5f38.js";import{X as A,m as _,o as g}from"./ui-D0qbkZRs.js";/**
 * @license lucide-react v0.487.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const P=[["rect",{width:"8",height:"4",x:"8",y:"2",rx:"1",ry:"1",key:"tgr4d6"}],["path",{d:"M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2",key:"116196"}]],k=v("clipboard",P);/**
 * @license lucide-react v0.487.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const M=[["path",{d:"M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z",key:"1ffxy3"}],["path",{d:"m21.854 2.147-10.94 10.939",key:"12cjpa"}]],E=v("send",M),N=new Map([["isabelle","Isabelle"],["lean","Lean"],["lean4","Lean 4"],["coq","Coq"],["rocq","Rocq"]]);function b(e){var a,n;return e.length<=1800&&(((a=e.match(/\r\n|\r|\n/g))==null?void 0:a.length)||0)<18?void 0:(((n=e.match(/^(?:[^\r\n]*(?:\r\n|\r|\n)){12}/))==null?void 0:n[0])||e).slice(0,1800).replace(/[\uD800-\uDBFF]$/,"")}function y(e,t,a=!1){return`<pre${a?" data-code-preview":" data-code-full"} class="elegant-scrollbar" tabindex="0" aria-label="${g(t)}"><code>${g(e)}</code></pre>`}function S(e,t,a){const n=N.get(e.language.toLowerCase())||e.language||a.plainCode,l=e.fileName?`${e.fileName} · ${n}`:n,s=b(e.source),m=s!==void 0?`<button type="button" data-code-action="expand" aria-expanded="false">${a.expandCode}</button>`:"",d=e.filePath?`<details class="markdown-code-path">
    <summary>${a.codeFilePath}</summary>
    <div><span>${g(e.filePath)}</span><button type="button" data-code-action="path" aria-live="polite">${a.copy}</button></div>
  </details>`:"";return`<figure class="markdown-code-block" data-code-index="${t}"${s!==void 0?' data-collapsed="true"':""}>
    <figcaption class="markdown-code-toolbar">
      <span>${e.fileName?`<strong>${g(e.fileName)}</strong> `:""}${g(n)}</span>
      <div class="markdown-code-controls">
        <button type="button" data-code-action="wrap" aria-pressed="false">${a.wrapCode}</button>
        ${m}
        <button type="button" data-code-action="copy" aria-live="polite">${a.copy}</button>
      </div>
    </figcaption>
    ${d}
    ${s===void 0?"":y(s,l,!0)}
    ${y(e.source,l)}
  </figure>`}function w(e,t,a){var l;(t==null?void 0:t.wrap)!==void 0&&(e.toggleAttribute("data-wrap",t.wrap),(l=e.querySelector('[data-code-action="wrap"]'))==null||l.setAttribute("aria-pressed",String(t.wrap)));const n=e.querySelector('[data-code-action="expand"]');n&&(t==null?void 0:t.expanded)!==void 0&&(e.toggleAttribute("data-collapsed",!t.expanded),n.setAttribute("aria-expanded",String(t.expanded)),n.textContent=t.expanded?a.collapseCode:a.expandCode)}function I({content:e,t}){const a=p.useRef(null),n=p.useRef(new Map),{html:l,blocks:s}=p.useMemo(()=>{const d=[];return{html:A(e,r=>S(r,d.push(r)-1,t)),blocks:d}},[e,t]);p.useLayoutEffect(()=>{var d;(d=a.current)==null||d.querySelectorAll("[data-code-index]").forEach(o=>{w(o,n.current.get(Number(o.dataset.codeIndex)),t)})},[l,t]),p.useEffect(()=>{const d=a.current;if(!d||!s.some(({language:r})=>r))return;let o=!0;return $(async()=>{const{highlightMarkdownCode:r}=await import("./markdownSyntax-F-EE1xZl.js");return{highlightMarkdownCode:r}},__vite__mapDeps([0,1,2])).then(({highlightMarkdownCode:r})=>{if(o)return Promise.all(Array.from(d.querySelectorAll("[data-code-index]"),async u=>{const c=s[Number(u.dataset.codeIndex)];if(c!=null&&c.language)return Promise.all(Array.from(u.querySelectorAll("pre > code"),async i=>{var x;const f=(x=i.parentElement)!=null&&x.hasAttribute("data-code-preview")?b(c.source):c.source;if(f===void 0)return;const h=await r({language:c.language,source:f});h!==void 0&&o&&d.contains(i)&&(i.innerHTML=h)}))}))}).catch(()=>{}),()=>{o=!1}},[s]);async function m(d){const o=d.target.closest("button[data-code-action]"),r=o==null?void 0:o.closest("[data-code-index]");if(!o||!r)return;const u=Number(r.dataset.codeIndex),c=s[u];if(!c)return;if(o.dataset.codeAction==="copy"||o.dataset.codeAction==="path"){const f=o.dataset.codeAction==="path"?c.filePath||"":c.source,h=await _(f).catch(()=>!1);o.textContent=h?t.copied:t.copyCodeFailed;return}const i=n.current.get(u)||{};o.dataset.codeAction==="wrap"&&(i.wrap=!i.wrap),o.dataset.codeAction==="expand"&&(i.expanded=!i.expanded),n.current.set(u,i),w(r,i,t)}return C.jsx("div",{ref:a,onClick:m,className:"markdown-reply text-[14px] leading-relaxed text-foreground",dangerouslySetInnerHTML:{__html:l}})}export{k as C,I as M,E as S};
