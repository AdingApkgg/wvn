<script>
 import "./element.mjs";
 let {options,versionId,onWvnEvent,element=$bindable()}=$props();
 function listen(node){
  const send=event=>onWvnEvent?.(event);
  node.addEventListener("wvn-event",send);
  return {destroy:()=>node.removeEventListener("wvn-event",send)};
 }
</script>

<wvn-player bind:this={element} use:listen {options} version-id={versionId}></wvn-player>
