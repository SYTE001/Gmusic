// Bake the tagged V1 vector painter without a browser or a runtime JavaScript dependency.
// From the repository root with frontend dev dependencies installed: node native/scripts/build-intro.cjs
const { buildSync } = require("esbuild");
const { JSDOM } = require("jsdom");
const { deflateSync } = require("node:zlib");
const { writeFileSync } = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const bundle = buildSync({entryPoints:[path.join(root,"src/components/intro/animation.ts")],bundle:true,format:"cjs",write:false});
const document = new JSDOM().window.document;
const mod = {exports:{}};
new Function("module","document",bundle.outputFiles[0].text)(mod,document);
const element = tag => document.createElementNS("http://www.w3.org/2000/svg",tag);
const stage = element("g"), art = element("g"), svg = element("svg");
svg.setAttribute("xmlns","http://www.w3.org/2000/svg");
svg.setAttribute("viewBox","-960 -540 1920 1080");
svg.setAttribute("width","1920");
svg.setAttribute("height","1080");
svg.append(stage,art);
const paint=mod.exports.createIntro(stage,art);
const frames=[];
for (let i=0;i<=240;i++) {
  paint(i);
  frames.push(svg.outerHTML);
}
writeFileSync(path.join(root,"native/ui/intro.svgzpack"),deflateSync(frames.join(String.fromCharCode(0)),{level:9}));
