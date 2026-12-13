import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {chromium} from '@playwright/test';

test('点选不触发原页面操作，地址去掉参数，不采集表单值', async () => {
  const bundle = await build({entryPoints:['src/browser-reference.ts'],bundle:true,write:false,globalName:'picker'});
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage();
    await page.setContent('<iframe data-sidebar-browser-frame="iframe" width="320" height="230"></iframe>');
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    await page.frames()[1].setContent('<button id="pick" onclick="document.body.remove()">Hello</button><input value="SECRET">');
    await page.evaluate(() => { window.result = picker.pickElement(); });
    await page.mouse.click(30, 30);
    const result = await page.evaluate(() => window.result);
    assert.match(result.text, /#pick/);
    assert.match(result.text, /font-size/);
    assert.doesNotMatch(result.text, /SECRET|onclick/);
    assert.equal(await page.frames()[1].locator('button').count(), 1);
    assert.equal(await page.evaluate(() => picker.pageAddress('https://user:pass@example.test/ok?a=key#x')), 'https://example.test/ok');
    await page.evaluate(() => { window.result = picker.pickElement(); });
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => window.result), null);
  } finally { await browser.close(); }
});
