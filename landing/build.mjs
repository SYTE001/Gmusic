import {readFileSync, writeFileSync, copyFileSync, mkdirSync, rmSync, existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {createHash} from 'node:crypto'
import {configure} from './release.mjs'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
const html = configure(readFileSync('site/index.html', 'utf8'), JSON.parse(readFileSync('release.json')))
const offline = existsSync('../web-offline') ? '../web-offline' : 'evidence/web-offline'
const covers = ['running','hana-no-oto','bloom','freefall','vera','sound','orbit','meadow','sundown']
const files = [
  'styles.css', 'motion.js',
  'assets/brand/logo-mark.png',
  ...['home','library','playlist','lyrics','island-compact'].map(name => 'assets/screens/' + name + '.webp'),
  'assets/fonts/DMSans_400Regular.ttf', 'assets/fonts/DMSans_700Bold.ttf', 'assets/fonts/OFL.txt',
  ...covers.map(name => 'assets/covers/' + name + '.webp')
]
const retired = ['404.html','service-worker.js']
for (const name of [...files.map(f => 'site/' + f), ...retired.map(f => offline + '/' + f)]) {
  if (!existsSync(name)) throw Error('Missing ' + name)
}
// Only permit the pinned main snapshots when reviewing a sparse checkout.
if (offline !== '../web-offline') {
  const hashes = [
    'f929bf387e42f757e9c6f4e9da0f7d6ebd6f901f05dc2316029c447d7e3f2461',
    '425658562a10fdeb3212442351acd14cfa788d2b5bfbc878c10b4e8e9cdd307d'
  ]
  retired.forEach((name, i) => {
    const bytes = readFileSync(offline + '/' + name)
    if (createHash('sha256').update(bytes).digest('hex') !== hashes[i]) throw Error('Unexpected snapshot ' + name)
  })
}
rmSync('dist', {recursive:true, force:true})
for (const dir of ['covers','fonts','brand','screens']) mkdirSync('dist/assets/' + dir, {recursive:true})
for (const name of files) copyFileSync('site/' + name, 'dist/' + name)
for (const name of retired) copyFileSync(offline + '/' + name, 'dist/' + name)
writeFileSync('dist/index.html', html)
console.log('Built landing/dist using', offline)
