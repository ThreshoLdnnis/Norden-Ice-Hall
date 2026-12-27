/**
 * node tools/build-offline.mjs [path/to/three.module.min.js] [output.html]
 * Requires Node 18+ only for this packaging step. The page itself has no build step.
 */
import {readFile, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';

const dir=fileURLToPath(new URL('../',import.meta.url));
const read=path=>readFile(resolve(dir,path));
const source=async path=>(await read(path)).toString('utf8').replaceAll('\r\n','\n');
const url='https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js';
const data=(mime,buf)=>'data:'+mime+';base64,'+buf.toString('base64');
const output=process.argv[3]?resolve(process.argv[3]):resolve(dir,'Norden-Ice-Hall.html');
async function download(){
  const res=await fetch(url);
  if(!res.ok)throw Error('Three.js '+res.status);
  return Buffer.from(await res.arrayBuffer());
}
const engine=process.argv[2]?await readFile(process.argv[2]):await download();
if(createHash('sha256').update(engine).digest('hex')!=='08fd7545d13d2c7fb65ab691530a802dafefd638596501854f267d0fb13c39e7') {
  throw Error('Expected the exact Three.js r170 minified ES module');
}
let html=await source('index.html');
const css=await source('style.css');
const js=await source('arena.js');
html=html.replace(/  <link rel="preload".*?\n/g,'')
  .replace('<link rel="stylesheet" href="style.css">',()=>'<style>'+css+'</style>')
  .replace('<script type="module" src="arena.js"></script>',()=>'<script type="module">'+js+'</script>')
  .replace(url,data('text/javascript',engine));
const assets=['bebas-neue.woff2','instrument-sans.woff2','ice-snow.webp','spruces.webp','overview.webp','overview-upright.webp'];
for(const f of assets){
  const mime=f.endsWith('.woff2')?'font/woff2':'image/webp';
  html=html.replaceAll('assets/'+f,data(mime,await read('assets/'+f)));
}
const files=['three-LICENSE.txt','bebas-neue-OFL.txt','instrument-sans-OFL.txt'];
const notices=await Promise.all(files.map(f=>source('assets/'+f)));
html=html.replace('</head>',()=>'<!--\n'+notices.join('\n')+'\n-->\n</head>');
await writeFile(output,html);
console.log('Bundled '+output);
