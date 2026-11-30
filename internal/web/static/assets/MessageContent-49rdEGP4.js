const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/markdownSyntax-sK7VFeQT.js","assets/index-C_bKivW-.js","assets/index-C3le5DDD.css"])))=>i.map(i=>d[i]);
import{h as x,r as p,_ as $,o as C}from"./index-C_bKivW-.js";import{X as A,m as _,o as m}from"./ui-D-N0bQBp.js";/**
 * @license lucide-react v0.487.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const M=[["rect",{width:"8",height:"4",x:"8",y:"2",rx:"1",ry:"1",key:"tgr4d6"}],["path",{d:"M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2",key:"116196"}]],E=x("clipboard",M);/**
 * @license lucide-react v0.487.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const N=[["path",{d:"M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3",key:"11bfej"}]],I=x("command",N);/**
 * @license lucide-react v0.487.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const P=[["path",{d:"M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z",key:"1ffxy3"}],["path",{d:"m21.854 2.147-10.94 10.939",key:"12cjpa"}]],R=x("send",P),S=new Map([["isabelle","Isabelle"],["lean","Lean"],["lean4","Lean 4"],["coq","Coq"],["rocq","Rocq"]]);function b(e){var t,n;return e.length<=1800&&(((t=e.match(/\r\n|\r|\n/g))==null?void 0:t.length)||0)<18?void 0:(((n=e.match(/^(?:[^\r\n]*(?:\r\n|\r|\n)){12}/))==null?void 0:n[0])||e).slice(0,1800).replace(/[\uD800-\uDBFF]$/,"")}function w(e,a,t=!1){return`<pre${t?" data-code-preview":" data-code-full"} class="elegant-scrollbar" tabindex="0" aria-label="${m(a)}"><code>${m(e)}</code></pre>`}function L(e,a,t){const n=S.get(e.language.toLowerCase())||e.language||t.plainCode,l=e.fileName?`${e.fileName} · ${n}`:n,s=b(e.source),f=s!==void 0?`<button type="button" data-code-action="expand" aria-expanded="false">${t.expandCode}</button>`:"",d=e.filePath?`<details class="markdown-code-path">
    <summary>${t.codeFilePath}</summary>
    <div><span>${m(e.filePath)}</span><button type="button" data-code-action="path" aria-live="polite">${t.copy}</button></div>
  </details>`:"";return`<figure class="markdown-code-block" data-code-index="${a}"${s!==void 0?' data-collapsed="true"':""}>
    <figcaption class="markdown-code-toolbar">
      <span>${e.fileName?`<strong>${m(e.fileName)}</strong> `:""}${m(n)}</span>
      <div class="markdown-code-controls">
        <button type="button" data-code-action="wrap" aria-pressed="false">${t.wrapCode}</button>
        ${f}
        <button type="button" data-code-action="copy" aria-live="polite">${t.copy}</button>
      </div>
    </figcaption>
    ${d}
    ${s===void 0?"":w(s,l,!0)}
    ${w(e.source,l)}
  </figure>`}function v(e,a,t){var l;(a==null?void 0:a.wrap)!==void 0&&(e.toggleAttribute("data-wrap",a.wrap),(l=e.querySelector('[data-code-action="wrap"]'))==null||l.setAttribute("aria-pressed",String(a.wrap)));const n=e.querySelector('[data-code-action="expand"]');n&&(a==null?void 0:a.expanded)!==void 0&&(e.toggleAttribute("data-collapsed",!a.expanded),n.setAttribute("aria-expanded",String(a.expanded)),n.textContent=a.expanded?t.collapseCode:t.expandCode)}function j({content:e,t:a}){const t=p.useRef(null),n=p.useRef(new Map),{html:l,blocks:s}=p.useMemo(()=>{const d=[];return{html:A(e,r=>L(r,d.push(r)-1,a)),blocks:d}},[e,a]);p.useLayoutEffect(()=>{var d;(d=t.current)==null||d.querySelectorAll("[data-code-index]").forEach(o=>{v(o,n.current.get(Number(o.dataset.codeIndex)),a)})},[l,a]),p.useEffect(()=>{const d=t.current;if(!d||!s.some(({language:r})=>r))return;let o=!0;return $(async()=>{const{highlightMarkdownCode:r}=await import("./markdownSyntax-sK7VFeQT.js");return{highlightMarkdownCode:r}},__vite__mapDeps([0,1,2])).then(({highlightMarkdownCode:r})=>{if(o)return Promise.all(Array.from(d.querySelectorAll("[data-code-index]"),async u=>{const c=s[Number(u.dataset.codeIndex)];if(c!=null&&c.language)return Promise.all(Array.from(u.querySelectorAll("pre > code"),async i=>{var y;const h=(y=i.parentElement)!=null&&y.hasAttribute("data-code-preview")?b(c.source):c.source;if(h===void 0)return;const g=await r({language:c.language,source:h});g!==void 0&&o&&d.contains(i)&&(i.innerHTML=g)}))}))}).catch(()=>{}),()=>{o=!1}},[s]);async function f(d){const o=d.target.closest("button[data-code-action]"),r=o==null?void 0:o.closest("[data-code-index]");if(!o||!r)return;const u=Number(r.dataset.codeIndex),c=s[u];if(!c)return;if(o.dataset.codeAction==="copy"||o.dataset.codeAction==="path"){const h=o.dataset.codeAction==="path"?c.filePath||"":c.source,g=await _(h).catch(()=>!1);o.textContent=g?a.copied:a.copyCodeFailed;return}const i=n.current.get(u)||{};o.dataset.codeAction==="wrap"&&(i.wrap=!i.wrap),o.dataset.codeAction==="expand"&&(i.expanded=!i.expanded),n.current.set(u,i),v(r,i,a)}return C.jsx("div",{ref:t,onClick:f,className:"markdown-reply text-[14px] leading-relaxed text-foreground",dangerouslySetInnerHTML:{__html:l}})}export{E as C,j as M,R as S,I as a};
