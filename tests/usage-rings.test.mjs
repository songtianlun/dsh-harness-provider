import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import { chromium } from '@playwright/test';

// Render the real components without adding test-only exports to the plugin.
test('quota remaining and context used have opposite arcs but the same scarcity colors', async () => {
 const require=createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
 const React=require('react'), {renderToStaticMarkup}=require('react-dom/server');
 const source=await readFile('src/client.tsx','utf8');
 const bundle=await build({stdin:{contents:source+'\nexport {QuotaChip,ContextRing,styles};',resolveDir:resolve('src'),loader:'tsx'},bundle:true,write:false,platform:'node',format:'cjs',jsx:'automatic',external:['react','react/jsx-runtime','react-dom','@deepseek-ai/dsh-client-ui-primitives']});
 const module={exports:{}};
 runInNewContext(bundle.outputFiles[0].text,{module,exports:module.exports,require});
 const {QuotaChip,ContextRing,styles}=module.exports;
 const browser=await chromium.launch({headless:true});
 try {
  const page=await browser.newPage();
  for(const used of [0,9,69.9,70,89.9,90,91,100]){
   const quota=renderToStaticMarkup(React.createElement(QuotaChip,{quota:{kind:'windows',source:'test',plan:null,windows:[{id:'five_hour',label:'5h',usedPercent:used,resetsAt:null}]},t:key=>key}));
   const context=renderToStaticMarkup(React.createElement(ContextRing,{usage:{contextUsedTokens:used*10,contextWindowTokens:1000,totalTokens:null},t:key=>key}));
   await page.setContent(`<style>:root{--dsw-alias-state-success-primary:#16a34a;--dsw-alias-state-warn-primary:#f59e0b;--dsw-alias-state-error-primary:#dc2626}${styles}</style>${quota}${context}`);
   const expected=used>=90?'rgb(220, 38, 38)':used>=70?'rgb(245, 158, 11)':'rgb(22, 163, 74)';
   const rings=await page.locator('.hp-fill').evaluateAll(nodes=>nodes.map(node=>({color:getComputedStyle(node).stroke,offset:Number(node.getAttribute('stroke-dashoffset'))})));
   assert.deepEqual(rings.map(ring=>ring.color),[expected,expected],`used ${used}%, remaining ${100-used}%`);
   const circumference=2*Math.PI*5.5;
   assert.ok(Math.abs(rings[0].offset-circumference*used/100)<1e-8);
   assert.ok(Math.abs(rings[1].offset-circumference*(1-used/100))<1e-8);
   // Empty arcs retain a faint state-colored track, including exhausted quota.
   assert.deepEqual(await page.locator('.hp-track').evaluateAll(nodes=>nodes.map(node=>getComputedStyle(node).stroke)),[expected,expected]);
  }
  // The context reading sits under the composer like the host's: ring plus percentage.
  assert.match(renderToStaticMarkup(React.createElement(ContextRing,{usage:{contextUsedTokens:200,contextWindowTokens:1000,totalTokens:null},t:key=>key})),/<span>20%<\/span>/);
  // A DSH native session's host ring (no tier classes) takes the same colors from its aria-label, in either locale.
  const host=label=>`<button aria-label="${label}"><svg viewBox="0 0 14 14"><circle class="track" cx="7" cy="7" r="5.5"></circle><circle class="fill" cx="7" cy="7" r="5.5"></circle></svg><span>x</span></button>`;
  const cases=[['上下文已用 20%','rgb(22, 163, 74)'],['上下文已用 69%','rgb(22, 163, 74)'],['上下文已用 70%','rgb(245, 158, 11)'],['89% of context used','rgb(245, 158, 11)'],['上下文已用 90%','rgb(220, 38, 38)'],['100% of context used','rgb(220, 38, 38)']];
  await page.setContent(`<style>:root{--dsw-alias-state-success-primary:#16a34a;--dsw-alias-state-warn-primary:#f59e0b;--dsw-alias-state-error-primary:#dc2626}.track{stroke:gray}.fill{stroke:gray}${styles}</style>${cases.map(([label])=>host(label)).join('')}<button aria-label="Send"><svg><circle class="fill"></circle></svg></button>`);
  const fills=await page.locator('circle.fill').evaluateAll(nodes=>nodes.map(node=>getComputedStyle(node).stroke));
  assert.deepEqual(fills,[...cases.map(([,color])=>color),'rgb(128, 128, 128)'],'other buttons keep their own stroke');
  assert.deepEqual(await page.locator('circle.track').evaluateAll(nodes=>nodes.map(node=>getComputedStyle(node).strokeOpacity)),cases.map(()=>'0.2'));
  // The ring matches the percentage printed beside it, not a per-model window that only the panel lists.
  const mixed=renderToStaticMarkup(React.createElement(QuotaChip,{quota:{kind:'windows',source:'test',plan:null,windows:[{id:'five_hour',label:'5h',usedPercent:1,resetsAt:null},{id:'product:opus',label:'Opus',usedPercent:40,resetsAt:null}]},t:key=>key}));
  assert.match(mixed, /window\.five_hour <\/span>99%/);
  assert.match(mixed,new RegExp(`stroke-dashoffset="${2*Math.PI*5.5/100}"`));
 } finally {await browser.close();}
});

test('插件浮层沿用宿主菜单材质：半透明底色配背景模糊，背后文字不透出', async () => {
 const source=await readFile('src/client.tsx','utf8');
 const floating=[...source.matchAll(/^\.(hp-[\w-]+)\{([^}]*)\}/gm)].filter(([,,body])=>/position:absolute/.test(body)&&/background:var\(--dsw-specific-menu\)/.test(body));
 assert.deepEqual(floating.map(([,name])=>name).sort(),['hp-menu','hp-panel','hp-secret']);
 for (const [,name,body] of floating) assert.match(body,/(?:^|;)backdrop-filter:var\(--dsw-menu-backdrop-filter\)/,name+' 应带宿主菜单背景模糊');
});

test('设置页下拉框与带单位数字框按画布尺寸，说明常驻，恢复默认不换行，开关在窄屏同行且触控区不小于 44px', async () => {
 const source=await readFile('src/client.tsx','utf8');
 const bundle=await build({stdin:{contents:source+'\nexport {styles};',resolveDir:resolve('src'),loader:'tsx'},bundle:true,write:false,platform:'node',format:'cjs',jsx:'automatic',external:['react','react/jsx-runtime','react-dom','@deepseek-ai/dsh-client-ui-primitives']});
 const module={exports:{}};
 runInNewContext(bundle.outputFiles[0].text,{module,exports:module.exports,require:createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'))});
 const browser=await chromium.launch({headless:true});
 try {
  const page=await browser.newPage();
  const copy=(title)=>`<div class="hp-set-copy"><div class="hp-set-title"><span>${title}</span><button class="hp-set-reset">恢复默认</button></div><div class="hp-set-hint">新会话未选择时使用的 Harness。</div></div>`;
  await page.setContent(`<style>body{font-size:16px}${module.exports.styles}</style><div class="hp-set" style="width:560px"><div class="hp-set-card">
   <div class="hp-set-row">${copy('新会话默认 Harness')}<div class="hp-set-control"><button class="hp-set-select"><span>沿用上次选择</span></button></div></div>
   <div class="hp-set-row">${copy('空闲回收')}<div class="hp-set-control"><span class="hp-set-unit"><input class="hp-set-number" value="60"><span>秒</span></span></div></div>
   <div class="hp-set-row hp-set-wide" id="wide">${copy('派发默认模型')}<div class="hp-set-control"><div style="width:420px;height:28px"></div></div></div>
   <div class="hp-set-row hp-set-wide" id="text">${copy('进展反馈说明')}<div class="hp-set-control"><textarea rows="6">说明</textarea></div></div></div></div>
   <div class="hp-set" style="width:300px"><div class="hp-set-card"><div class="hp-set-row" id="toggle">${copy('注入进展反馈说明')}<div class="hp-set-control"><button class="hp-switch" role="switch" aria-checked="true"><span class="hp-switch-thumb"></span></button></div></div></div></div>`);
  const select=await page.locator('.hp-set-select').evaluate(node=>node.offsetWidth);
  assert.ok(select>=180&&select<260,`下拉框宽 ${select}px`);
  const unit=await page.locator('.hp-set-unit').evaluate(node=>({width:node.offsetWidth,align:getComputedStyle(node.querySelector('input')).textAlign,suffix:node.lastElementChild.textContent}));
  assert.deepEqual(unit,{width:140,align:'right',suffix:'秒'});
  const hint=await page.locator('#wide .hp-set-hint').evaluate(node=>getComputedStyle(node).display);
  assert.notEqual(hint,'none','说明应常驻在标题下方');
  const heights=await page.locator('#wide .hp-set-title,#wide .hp-set-reset').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().height));
  for (const height of heights) assert.ok(height<=20,`文字换行，高 ${height}px`);
  const overflow=await page.locator('#wide').evaluate(row=>row.querySelector('.hp-set-control').getBoundingClientRect().right-row.getBoundingClientRect().right);
  assert.ok(overflow<=0,`控件溢出 ${overflow}px`);
  const firstRow=await page.locator('.hp-set-row').first().evaluate(row=>row.querySelector('.hp-set-control').getBoundingClientRect().top<row.querySelector('.hp-set-copy').getBoundingClientRect().bottom);
  assert.ok(firstRow,'空间足够时控件应与标题同行');
  const textarea=await page.locator('#text').evaluate(row=>[row.querySelector('textarea').getBoundingClientRect(),row.getBoundingClientRect()].map(box=>[box.left,box.width]));
  assert.deepEqual(textarea[0],textarea[1],'宽行输入框应占满整行');
  const toggle=await page.locator('#toggle').evaluate(row=>{const s=row.querySelector('.hp-switch').getBoundingClientRect(),c=row.querySelector('.hp-set-copy').getBoundingClientRect();
   return {sameLine:s.top<c.bottom&&s.left>=c.right,hit:[s.top-8,s.bottom+8].every(y=>document.elementFromPoint(s.left+s.width/2,y)?.closest('.hp-switch'))};});
  assert.ok(toggle.sameLine,'窄屏下开关应与标题同行');
  assert.ok(toggle.hit,'开关上下应各有 8px 以上的触控区');
 } finally {await browser.close();}
});

test('输入提示条在宽屏和窄屏下与输入框顶边直线段等长', async () => {
 const require=createRequire(resolve('node_modules/@deepseek-ai/dsh-client-ui-skill/package.json'));
 const bundle=await build({stdin:{contents:await readFile('src/client.tsx','utf8')+'\nexport {styles};',resolveDir:resolve('src'),loader:'tsx'},bundle:true,write:false,platform:'node',format:'cjs',jsx:'automatic',external:['react','react/jsx-runtime','react-dom','@deepseek-ai/dsh-client-ui-primitives']});
 const module={exports:{}};
 runInNewContext(bundle.outputFiles[0].text,{module,exports:module.exports,require});
 const hostCss=await readFile('node_modules/@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/InputBar.module.css','utf8');
 const browser=await chromium.launch({headless:true});
 try {
  const page=await browser.newPage();
  for(const width of [375,1440]){
   await page.setViewportSize({width,height:600});
   await page.setContent(`<style>:root{--dsh-composer-side-clearance:16px;--dsh-composer-card-max-width:780px;--dsw-radius-panel:28px}${hostCss}${module.exports.styles}</style><div data-composer-seat><div class="root"><div class="notice" role="status">已创建委派会话</div><div class="card" data-composer-card>输入框</div></div></div>`);
   const bounds=await page.locator('[role=status],[data-composer-card]').evaluateAll(nodes=>nodes.map(node=>{const {left,right}=node.getBoundingClientRect();return {left,right};}));
   assert.deepEqual(bounds[0],{left:bounds[1].left+28,right:bounds[1].right-28},`${width}px 下提示条与输入框顶边直线段等长`);
  }
 } finally {await browser.close();}
});
