import { getStore } from "../server/runtime.ts";
import { contentGateEnabled, getContentAccess } from "../content/access.server.ts";
import { projectWork } from "../content/policy.ts";
import type { ReleaseDate } from "./types.ts";

export async function calendarDates(request:Request){
  const store=getStore();
  const [all,dates,access]=await Promise.all([
    store.list(),store.versionDates(),contentGateEnabled()?getContentAccess(request):null
  ]);
  const items:ReleaseDate[]=[];
  for(const work of all){
    const visible=access?projectWork(work,access):work;
    if(!visible)continue;
    const release=visible.metadata?.released;
    for(const v of visible.versions){
      if("contentRestricted" in v&&v.contentRestricted)continue;
      const created=dates.get(v.id);
      if(created&&Number.isFinite(Date.parse(created))){
        const day=new Date(Date.parse(created)+8*3600_000).toISOString().slice(0,10);
        items.push({work:work.id,version:v.id,day});
      }
    }
    if(release && /^\d{4}-\d{2}-\d{2}$/.test(release)&&Number.isFinite(Date.parse(release))&&
      new Date(release).toISOString().slice(0,10)===release)items.push({work:work.id,version:null,day:release});
  }
  return items.sort((a,b)=>b.day.localeCompare(a.day));
}
