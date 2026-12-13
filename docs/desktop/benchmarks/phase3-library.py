import http.server, threading, json, statistics
from playwright.sync_api import sync_playwright
class Server(http.server.SimpleHTTPRequestHandler):
 def log_message(self,*args): pass
 def __init__(self,*args,**kwargs): super().__init__(*args,directory="dist",**kwargs)
 def do_GET(self):
  if self.path.split("?")[0] in ["/","/library","/settings"]: self.path="/index.html"
  super().do_GET()
server=http.server.ThreadingHTTPServer(("127.0.0.1",0),Server)
threading.Thread(target=server.serve_forever,daemon=True).start()
url=f"http://127.0.0.1:{server.server_port}"
with sync_playwright() as p:
 b=p.chromium.launch(channel="chrome")
 for n in [500,2000,10000]:
  ctx=b.new_context(viewport={"width":1280,"height":800},service_workers="block")
  ctx.route("https://**/*",lambda route:route.abort())
  page=ctx.new_page()
  page.add_init_script("""window.found={};new MutationObserver(()=>{
   if (!found.rows && document.querySelector('[aria-label=Songs] [role=listitem]')) found.rows=performance.now();
   if (!found.overlay && document.querySelector('.intro-splash')) found.overlay=performance.now();
   if (found.overlay && !found.ready && !document.querySelector('.intro-splash')) found.ready=performance.now();
  }).observe(document,{childList:true,subtree:true})""")
  page.goto(url+"/library")
  page.get_by_text("Your library is empty").wait_for()
  page.evaluate("""async n=>{
   const [{name}]=await indexedDB.databases();
   const db=await new Promise(resolve=>{const r=indexedDB.open(name);r.onsuccess=()=>resolve(r.result)});
   await new Promise((resolve,reject)=>{
    const tx=db.transaction('tracks','readwrite');tx.oncomplete=resolve;tx.onerror=reject;
    for(let i=0;i<n;i++)tx.objectStore('tracks').put({id:'t'+i,title:'Fixture '+i+(i%100===0?' accent marker':''),artist:'Artist '+i%80,album:'Album '+i%200,
       trackNumber:i%12,durationMs:180000,fileName:'Track '+i+'.wav',fileSize:16044,mimeType:'audio/wav',
       addedAt:n-i,lastPlayedAt:null,playCount:i%3,isLiked:i%7===0,availability:'available',accessMode:'stored-copy'});
   });
   sessionStorage.removeItem('gmusic:intro-splash-seen');
   if(window.location.search.includes("off"))localStorage.setItem("lm-startup-animation","off");
  }""",n)
  page.reload()
  rows=page.locator('[aria-label=Songs] [role=listitem]')
  rows.first.wait_for()
  page.locator('.intro-splash').wait_for(state='detached',timeout=8000)
  initial=rows.count()
  startup=page.evaluate('found')
  cdp=ctx.new_cdp_session(page)
  cdp.send('HeapProfiler.collectGarbage')
  heap1=cdp.send('Runtime.getHeapUsage')['usedSize']
  scroll=page.evaluate("""async()=> {
    const main=document.querySelector('#main-content');
    const counts=[],times=[];
    for (let i=0;i<34;i++){
      const start=performance.now();
      main.scrollTop=(i<24?1:(i-24)/9)*(main.scrollHeight-main.clientHeight);
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      times.push(performance.now()-start);
      counts.push(document.querySelectorAll('[aria-label=Songs] [role=listitem]').length);
    }
    return {rows:Math.max(...counts),p95:times.sort((a,b)=>a-b)[32],max:Math.max(...times)};
  }""")
  cdp.send('HeapProfiler.collectGarbage')
  heap2=cdp.send('Runtime.getHeapUsage')['usedSize']
  q=page.get_by_role('searchbox',name='Filter songs')
  timings=[]
  for query in ['accent marker','album 11','artist 6','accent mar','album 43']:
   q.evaluate("el=>{window.searchStart=performance.now();el.scrollIntoView()}")
   q.fill(query)
   timings.append(page.evaluate("async()=>{await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));return performance.now()-searchStart}"))
  ctx.unroute_all(behavior="wait")
  print(json.dumps(dict(n=n,initial=initial,scroll=scroll,startup=startup,heapInitial=round(heap1/1048576,1),heapScrolled=round(heap2/1048576,1),searchMedian=round(statistics.median(timings),1))),flush=True)
  ctx.close()
 b.close()
