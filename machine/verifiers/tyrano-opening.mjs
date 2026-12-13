// 仅用于已校准的 v49795 原生验收。选角结束后由剧情自身推进。
// 切场景或标签推进会刷新停滞期限，独立总期限防止场景循环。
export async function waitForOpening({
  observe,
  select,
  sleep,
  now = () => performance.now(),
  trace = [],
}) {
  const start = now();
  let progressAt = start;
  const selected = new Set();
  let buttonAt;
  let buttonOn;
  for (;;) {
    const { scenario, index, button: choice, clickable } = await observe();
    // 该版本在标题的第 8 个标签允许点击画布，没有单独的 DOM 按钮。
    const button =
      choice ?? (clickable && index === 8 ? { canvas: true } : null);
    const time = now();
    const last = trace.at(-1);
    if (!last || last.scenario !== scenario || last.index !== index) {
      if (trace.length >= 64) trace.shift();
      trace.push({ scenario, index, ms: Math.round(time - start) });
      progressAt = time;
    }
    const position = `${scenario}@${index}`;
    if (time - start >= 90000) throw Error("OPENING_TIMEOUT " + position);
    if (time - progressAt >= 45000) throw Error("OPENING_STALLED " + position);
    // title.ks 在进场动画开始时就能响应点击，保留原验证器的入场等待。
    if (!button || scenario !== buttonOn) buttonAt = undefined;
    buttonOn = scenario;
    if (scenario === "t01.ks") {
      if (index > 42) throw Error("MISSED_CHECKPOINT_A " + position);
      if (index === 41 || index === 42) return;
    } else if (
      !selected.has(scenario) &&
      button &&
      (scenario === "title.ks" || (scenario === "scene1.ks" && index === 38))
    ) {
      buttonAt ??= time;
      if (time - buttonAt >= 1500) {
        await select(button);
        selected.add(scenario);
        progressAt = now();
        trace.at(-1).selectedAtMs = Math.round(progressAt - start);
      }
    }
    await sleep(200);
  }
}
