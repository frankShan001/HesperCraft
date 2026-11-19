'use strict';
// One content source -> repository Markdown + self-contained, offline HTML.
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'../../../../..');
const content=JSON.parse(fs.readFileSync(path.join(__dirname,'user-guide.json'),'utf8'));
const assets=path.join(root,'docs/assets/user-guide');
const output=path.join(root,'local/generated/user-guide');
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
if(process.argv.length>2)throw Error('Usage: node src/public/devtools/scripts/guides/build.cjs');
const imgHtml=im=>{
  const file=path.join(assets,im.file),bytes=fs.readFileSync(file),type=im.file.endsWith('.png')?'image/png':'image/jpeg';
  return `<figure class="${im.phone?'phone':'web'}"><img loading="lazy" alt="${escape(im.alt)}" src="data:${type};base64,${bytes.toString('base64')}"><figcaption>${escape(im.caption)}</figcaption></figure>`;
};
const tableHtml=t=>`<div class="table-wrap"><table><thead><tr>${t.headers.map(x=>`<th>${escape(x)}</th>`).join('')}</tr></thead><tbody>${t.rows.map(row=>`<tr>${row.map(x=>`<td>${escape(x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const proseMarkdown=blocks=>blocks.flatMap(block=>block.kind==='bullets'?[...block.items.map(x=>'- '+x),'']:[block.text,'']);
const proseHtml=blocks=>blocks.map(block=>block.kind==='bullets'?`<ul>${block.items.map(x=>`<li>${escape(x)}</li>`).join('')}</ul>`:`<p>${escape(block.text)}</p>`).join('');
// The offline HTML is stored three directories below the repository root.
function guideLinks(links=[],html=false) {
  return links.map(({label,url})=>{
    const external=url.startsWith('https://');
    if(!external && !/^[a-z0-9-]+\.md$/.test(url))throw Error('E_GUIDE_LINK');
    const target=html && !external ? '../../../docs/'+url : url;
    return html ? `<a href="${escape(target)}">${escape(label)}</a>` : `[${label}](${url})`;
  }).join(' · ');
}
const md=[
  `# ${content.title}`,
  '',
  `> [!NOTE]`,
  `> **${content.subtitle}**  `,
  `> ${content.scope}`,
  `>`,
  `> **相关入口**：${guideLinks(content.links)}`,
  '',
  '### 快速目录',
  '',
  '| 步骤 | 内容 | 操作位置 |',
  '| :---: | :--- | :--- |',
  ...content.sections.map((s,i)=>`| **${i+1}** | [${s.shortTitle}](#${s.title.toLowerCase().replace(/[^\p{L}\p{N}\u4e00-\u9fa5 -]+/gu,'').trim().replace(/\s+/g,'-')}) | \`${s.where}\` |`),
  '',
  '---',
  ''
];
const sections=content.sections.map((section,idx)=>{
  md.push(`## ${section.title}`,'',`> **\`操作位置\`**　${section.where}`,'');
  if(section.actions)md.push(...section.actions.map((x,i)=>`${i+1}. ${x}`),'');
  if(section.prose)md.push(...proseMarkdown(section.prose));
  if(section.table){md.push('| '+section.table.headers.join(' | ')+' |','| '+section.table.headers.map(()=>'---').join(' | ')+' |',...section.table.rows.map(x=>'| '+x.join(' | ')+' |'),'');}
  if(section.commands)md.push('### '+section.commandTitle,'','```sh',section.commands,'```','');
  if(section.note)md.push('> [!TIP]',`> ${section.note}`,'');
  if(section.links?.length)md.push(`**延伸阅读**：${guideLinks(section.links)}`,'');
  for(const im of section.images||[]){
    const w=im.phone?420:640;
    md.push(`<p align="center">`,`  <img src="assets/user-guide/${im.file}" width="${w}" alt="${escape(im.alt)}"><br>`,`  <sub>${im.caption}</sub>`,`</p>`,'');
  }
  if(idx<content.sections.length-1)md.push('---','');
  return `<section id="${section.id}"><p class="where">${escape(section.where)}</p><h2>${escape(section.title)}</h2>${section.actions?`<ol>${section.actions.map(x=>`<li>${escape(x)}</li>`).join('')}</ol>`:''}${proseHtml(section.prose||[])}${section.table?tableHtml(section.table):''}${section.commands?`<details class="commands"><summary>${escape(section.commandTitle)}</summary><pre><code>${escape(section.commands)}</code></pre></details>`:''}${section.note?`<aside class="note">${escape(section.note)}</aside>`:''}${guideLinks(section.links,true)}<div class="figures">${(section.images||[]).map(imgHtml).join('')}</div></section>`;
}).join('');
md.push('---','','> [!NOTE]',`> **截图来源**：${content.footer}`,'');
const html=`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escape(content.title)}</title><style>
:root{font-family:"Segoe UI","Microsoft YaHei",sans-serif;color:#173539;background:#f2f6f5;line-height:1.8;font-size:16px}*{box-sizing:border-box}body{margin:0}a{color:#087c75}main{max-width:1060px;margin:auto;padding:40px 32px 70px}header{padding:36px;border:1px solid #cfe2de;background:linear-gradient(125deg,#fff,#e6f5ef);border-radius:24px}.edition,.where{color:#557773;font-size:13px;letter-spacing:.04em;margin:0 0 8px}h1{font-size:36px;line-height:1.3;margin:10px 0 16px}h2{font-size:25px;line-height:1.4;margin:0 0 18px}.subtitle{font-size:19px;margin:0;color:#355854}.scope{font-size:13px;color:#536d69;margin-top:20px;padding-top:16px;border-top:1px solid #cfe2de}.nav{display:flex;gap:8px;flex-wrap:wrap;margin:22px 0}.nav a{text-decoration:none;background:#fff;border:1px solid #cfe2de;border-radius:20px;padding:6px 13px;font-size:13px}section{padding:30px 34px;margin:22px 0;background:#fff;border:1px solid #d9e4e1;border-radius:20px;scroll-margin-top:20px}section.preparation{background:#fbfdfb}ol,ul{padding-left:24px;margin:0}li{padding-left:4px;margin:10px 0}li,td,.note,.scope{overflow-wrap:anywhere}.note{border-left:3px solid #b98d45;background:#fcf8ee;color:#6b5634;padding:12px 16px;margin:20px 0;font-size:14px}.commands{margin:20px 0;border:1px solid #d6e4e0;border-radius:12px;padding:12px 16px}summary{cursor:pointer;color:#087c75;font-weight:600}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#122e30;color:#eef7f4;padding:20px;border-radius:8px;line-height:1.65;font-size:12px}table{border-collapse:collapse;width:100%;font-size:14px;line-height:1.75}th,td{border-bottom:1px solid #dce7e3;text-align:left;vertical-align:top;padding:12px}th{background:#eef5f2}td:first-child{width:26%;font-weight:600}.table-wrap{margin:20px 0}.figures{display:flex;flex-wrap:wrap;align-items:flex-start;gap:22px;margin-top:22px}.figures:empty{display:none}figure{margin:0;max-width:100%}.web{width:100%}.web img{display:block;max-width:100%;width:auto;max-height:700px;border:1px solid #d6e4e0;border-radius:10px;object-fit:contain;object-position:left}.phone{width:auto;text-align:left}.phone img{width:100%;max-width:530px;border-radius:7px;border:1px solid #e3e6e3;box-shadow:0 6px 24px #1834380a}figcaption{font-size:12px;color:#617873;line-height:1.65;margin-top:10px}.foot{font-size:12px;color:#607671;border-top:1px solid #d3dfdc;padding-top:22px}button.print{float:right;border:1px solid #b8d3ca;background:white;color:#24544a;border-radius:20px;padding:7px 13px;cursor:pointer}@media(max-width:650px){main{padding:16px 12px 40px}header,section{padding:24px 18px}h1{font-size:28px}h2{font-size:23px}.subtitle{font-size:17px}.phone{width:100%}td,th{padding:9px 7px}td:first-child{width:30%}.nav a{font-size:12px;padding:5px 10px}}@media print{@page{size:A4;margin:12mm}body{background:white;font-size:11pt}main{max-width:none;padding:0}header,section{border:0;padding:12px 0;margin:12px 0;border-radius:0;box-shadow:none}h1{font-size:25pt}h2{font-size:17pt}.nav,.print{display:none!important}figure,table,tr,.note{break-inside:avoid}h2{break-after:avoid}.web img{max-height:140mm}.phone img{max-width:50mm}.scope,figcaption{font-size:9pt}details.commands{display:block}details.commands>pre{display:block}a{color:inherit;text-decoration:none}}
</style></head><body><main><header><button class="print" onclick="window.print()">打印 / 保存 PDF</button><p class="edition">${escape(content.edition)}</p><h1>${escape(content.title)}</h1><p class="subtitle">${escape(content.subtitle)}</p><p class="scope">${escape(content.scope)}</p><p>${guideLinks(content.links,true)}</p></header><nav class="nav" aria-label="使用步骤">${content.sections.map(s=>`<a href="#${s.id}">${escape(s.shortTitle)}</a>`).join('')}</nav>${sections}<footer class="foot">${escape(content.footer)}</footer></main><script>let expanded=[];addEventListener("beforeprint",()=>{expanded=[...document.querySelectorAll("details:not([open])")];expanded.forEach(x=>x.open=true)});addEventListener("afterprint",()=>expanded.forEach(x=>x.open=false));</script></body></html>`;
fs.mkdirSync(output,{recursive:true});fs.writeFileSync(path.join(output,'index.html'),html);fs.writeFileSync(path.join(root,'docs/user-guide.md'),md.join('\n'));
console.log(JSON.stringify({html:path.join(output,'index.html'),markdown:path.join(root,'docs/user-guide.md'),screenshots:content.sections.flatMap(x=>x.images||[]).length,bytes:Buffer.byteLength(html)}));
