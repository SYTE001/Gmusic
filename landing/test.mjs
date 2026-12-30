import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {configure} from './release.mjs'
const html = readFileSync(new URL('site/index.html', import.meta.url),'utf8')
const base = 'https://github.com/SYTE001/Gmusic/releases/download/v2.0.0/'
const url = base + 'GMusic-2.0.0-x64-setup.exe'
const fixture = {version:'2.0.0', verifiedPublicNativeV2:true, url}
assert.equal(configure(html,null).match(/href="#availability"/g).length,1)
assert.match(html, /href="#showcase">[\s\S]*?See GMusic in action/)
const mark = 'assets/brand/logo-mark.png'
assert.ok(html.includes('<img src="' + mark + '" alt="GMusic" width="192" height="173">'))
assert.ok(html.includes('<link rel="icon" type="image/png" href="' + mark + '">'))
assert.equal(html.match(/assets\/brand\//g).length,2)
assert.equal(createHash('sha256').update(readFileSync(new URL('site/' + mark, import.meta.url))).digest('hex'),
  'e3cf87539ccaa184abf1525b948c1ea0bc42109840be220cb996ebbde56379de')
assert.equal(html.match(/class="card"/g).length,9)
assert.equal(html.match(/class="screen /g).length,5)
assert.equal(html.match(/loading="lazy"/g).length,5)
for (const [,id] of html.matchAll(/href="#([\w-]+)"/g)) {
  assert.ok(html.includes('id="'+id+'"') || html.includes('id='+id+' '), id)
}
const ready = configure(html,fixture)
assert.ok(!ready.includes('See GMusic in action') && !ready.includes('Release status'))
assert.ok(ready.includes('href="#showcase" class=link'))
assert.equal(ready.split(url).length,3)
assert.ok(ready.includes('Download for Windows') && !ready.includes('isn’t available'))
assert.ok(configure(html,{...fixture,url:url.replace('-setup.exe','.msi')}).includes('Windows (MSI)'))
for (const change of [{draft:true},{prerelease:true},{verifiedPublicNativeV2:false},{version:'1.2.0'},{version:'2.0.0-rc'},
  {url:url+'?token=expired'},{url:url.replace('github.com','example.org')},
  {url:url.replace('x64','arm64')},{url:url.replace('-setup','')},{checksum:'https://example.org'}]) {
  assert.throws(() => configure(html,{...fixture,...change}))
}
console.log('Release fallback, setup, MSI and ten rejection cases passed')
