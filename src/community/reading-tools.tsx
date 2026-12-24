import { useAnimate, useReducedMotion } from "motion/react";
import { transitions } from "../lib/motion";
import { Button } from "../components/ui/button";
import { lazy, Suspense, useState } from "react";
import { BookOpenTextIcon, XIcon } from "@phosphor-icons/react";
import { CommunityAccess } from "./access";
import "./community.css";

const Guides=lazy(()=>import("./guides").then(m=>({default:m.Guides})));
const Rooms=lazy(()=>import("./room-panel").then(m=>({default:m.Rooms})));

export function ReadingTools({workId,versionId}:{workId:string,versionId:string}){
  const [panel, animate] = useAnimate<HTMLDialogElement>();
  const reduced = useReducedMotion();
  function show() {
    load(true);
    panel.current.showModal();
    if (!reduced) void animate(panel.current, {x: [20, 0], opacity: [.7, 1]}, transitions.reveal);
  }
  const [panelLoaded,load]=useState(false);
  const [tab,select]=useState<"guides"|"rooms">("guides");
  const [visited,join]=useState(false);
  return <>
    <Button variant="ghost" shape="square" type="button" className="reading-tools-open" aria-haspopup="dialog"
      aria-label="打开攻略与一起玩" title="攻略与一起玩" onClick={show}>
      <BookOpenTextIcon size={20} aria-hidden/>
    </Button>
    <dialog ref={panel} className="community-shell reading-tools" aria-label="攻略与一起玩"
      onClick={e=>{if(e.target===panel.current)panel.current.close()}}>
      <div className="reading-tools-inside">
        <div className="community-row">
          <Button variant="secondary" aria-pressed={tab==="guides"} onClick={()=>select("guides")}>路线攻略</Button>
          <Button variant="secondary" aria-pressed={tab==="rooms"} onClick={()=>{join(true);select("rooms")}}>一起玩</Button>
          <Button variant="secondary" aria-label="收起侧栏" onClick={()=>panel.current?.close()}><XIcon size={18}/></Button>
        </div>
        {panelLoaded&&<CommunityAccess work={workId} version={versionId}>{hub=>
          <Suspense fallback={<p role="status">正在打开…</p>}>
            <div hidden={tab!=="guides"}><Guides {...hub}/></div>
            {visited&&<div hidden={tab!=="rooms"}><Rooms {...hub}/></div>}
          </Suspense>
        }</CommunityAccess>}
      </div>
    </dialog>
  </>
}
