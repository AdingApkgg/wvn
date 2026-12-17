"""Bounded proxy downloads of reviewed provider images; manifest import remains a separate step."""
import urllib.request,urllib.parse,json,pathlib,os,concurrent.futures,time,subprocess
ROOT=pathlib.Path(__file__).resolve().parents[1];MEDIA=ROOT/'media';MEDIA.mkdir(exist_ok=True)
PROXY=os.environ.get('HTTPS_PROXY') or os.environ.get('https_proxy') or 'http://127.0.0.1:11090'
OFFICIAL=json.loads((ROOT/'data/metadata-official-sources.json').read_text()).values()
REVIEWED_REFERRERS={url:s['url'] for s in OFFICIAL for url in s['images']}
REVIEWED=set(REVIEWED_REFERRERS)
PINNED={r['sourceUrl']:r for r in json.loads((ROOT/'data/cover-review-20261114.json').read_text())['records'] if r['selected']}
def verify_reviewed(url,raw):
 record=PINNED.get(url)
 if record:
  import hashlib
  if len(raw)!=record['bytes'] or hashlib.sha256(raw).hexdigest()!=record['sha256']:
   raise ValueError('Image differs from reviewed bytes; independent review required')
def trusted(url):
 u=urllib.parse.urlsplit(url)
 return u.scheme=='https' and not u.username and not u.password and not u.port and (u.hostname in ['t.vndb.org','lain.bgm.tv'] or url in REVIEWED)
class Redirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,req,fp,code,msg,headers,newurl):
  if not trusted(newurl):raise ValueError('Untrusted image redirect')
  return super().redirect_request(req,fp,code,msg,headers,newurl)
def download(image):
 url=image['sourceUrl'];target=pathlib.Path(image['url']);name=target.stem;preferred=target.suffix.lstrip('.').lower()
 if not trusted(url):return url,None,'Untrusted source'
 exts=[preferred,*[e for e in ('webp','jpg','png') if e!=preferred]] if preferred in ('jpg','png','webp') else ['webp','jpg','png']
 for ext in exts:
  file=MEDIA/(name+'.'+ext)
  if file.exists() and file.stat().st_size>0:
   try:verify_reviewed(url,file.read_bytes())
   except ValueError as error:return url,None,str(error)
   return url,'/media/'+file.name,None
 for attempt in range(2):
  try:
   if url in REVIEWED:
    # Some publisher CDNs require curl's TLS stack. Keep verification enabled;
    # do not follow redirects away from the exact reviewed asset URL.
    referrer=REVIEWED_REFERRERS[url]
    raw=subprocess.run(['curl','--silent','--show-error','--fail','--max-time','35','--max-filesize',str(3*1024*1024),'--proto','=https','--proxy',PROXY,'--user-agent','WG-Catalog-Metadata/0.1','--referer',referrer,url],check=True,capture_output=True,timeout=40).stdout
   else:
    op=urllib.request.build_opener(urllib.request.ProxyHandler({'http':PROXY,'https':PROXY}),Redirect())
    with op.open(urllib.request.Request(url,headers={'User-Agent':'WG-Catalog-Metadata/0.1 (https://wg.saop.cc)'}),timeout=35) as res:
     raw=res.read(3*1024*1024+1)
   if len(raw)>3*1024*1024:raise ValueError('Image exceeds 3 MiB')
   verify_reviewed(url,raw)
   ext='jpg' if raw.startswith(b'\xff\xd8\xff') else 'png' if raw.startswith(b'\x89PNG\r\n\x1a\n') else 'webp' if len(raw)>=16 and raw[:4]==b'RIFF' and raw[8:12]==b'WEBP' and raw[12:16] in (b'VP8 ',b'VP8L',b'VP8X') else None
   if not ext:raise ValueError('Unsupported image bytes')
   file=MEDIA/(name+'.'+ext);file.write_bytes(raw);return url,'/media/'+file.name,None
  except Exception as e:
   if attempt: return url,None,str(e)
   time.sleep(1)
def main():
 doc=json.loads((ROOT/'data/metadata-plan.json').read_text());images={}
 for w in doc['works']:
  for i in ([w['cover']] if w['cover'] else [])+w['screenshots']:images[i['sourceUrl']]=i
 results={};errors=[]
 with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
  for n,(url,path,error) in enumerate(pool.map(download,images.values()),1):
   results[url]=path
   if error:errors.append({'sourceUrl':url,'error':error})
   if n%20==0:print('media',n,'/',len(images),flush=True)
 for w in doc['works']:
  def cached(i):
   if i and results.get(i['sourceUrl']):return {**i,'url':results[i['sourceUrl']]}
   return None
  had=w['cover'];w['cover']=cached(had);w['screenshots']=[c for i in w['screenshots'] if (c:=cached(i))]
  if had and not w['cover']:w['warnings'].append('封面缓存失败，暂用占位图。')
 (ROOT/'data/metadata.json').write_text(json.dumps(doc,ensure_ascii=False,indent=2)+'\n')
 report={'generatedAt':doc['fetchedAt'],'works':len(doc['works']),'covers':sum(bool(w['cover']) for w in doc['works']),'screenshots':sum(len(w['screenshots']) for w in doc['works']),'descriptions':sum(bool(w['description']) for w in doc['works']),'taggedWorks':sum(bool(w['tags']) for w in doc['works']),'images':len(images),'downloaded':sum(bool(p) for p in results.values()),'errors':errors}
 (ROOT/'data/metadata-media-report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n');print(json.dumps(report,ensure_ascii=False),flush=True)
if __name__=='__main__':main()
