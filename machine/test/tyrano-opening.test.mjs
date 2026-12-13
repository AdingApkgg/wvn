import test from "node:test";
import assert from "node:assert/strict";
import { waitForOpening } from "../verifiers/tyrano-opening.mjs";

function fixture(sample) {
  const log = [];
  const actions = [];
  let ms = 0;
  const run = () =>
    waitForOpening({
      observe: async () => sample(ms, actions),
      select: async (button) => actions.push(button),
      sleep: async (dt) => {
        ms += dt;
      },
      now: () => ms,
      trace: log,
    });
  return { run, actions, log };
}

test("开场资源慢时等到选项可点，跳转中不重复输入，到达正文才开始验快照", async () => {
  const { run, actions, log } = fixture((ms) => {
    if (ms < 19000) return { scenario: "title.ks", index: 3 };
    if (ms < 21000)
      return { scenario: "title.ks", index: 8, button: { x: 7, y: 9 } };
    if (ms < 27000) return { scenario: "scene1.ks", index: 11 };
    return { scenario: "t01.ks", index: ms < 53000 ? 21 : 41 };
  });
  await run();
  assert.deepEqual(actions, [{ x: 7, y: 9 }]);
  assert.equal(log.at(-1).index, 41);
  assert.deepEqual(
    log.map((step) => step.index),
    [3, 8, 11, 21, 41],
  );
});

test("已进入正文不再点，错过检查点直接失败", async () => {
  const f = fixture(() => ({ scenario: "t01.ks", index: 48, button: {} }));
  await assert.rejects(f.run(), /MISSED.*48/);
  assert.deepEqual(f.actions, []);
});

test("真正卡住保留场景和位置，不记录玩家文本", async () => {
  const f = fixture(() => ({
    scenario: "scene1.ks",
    index: 19,
    message: "private",
  }));
  await assert.rejects(f.run(), /STALLED.*scene1.ks.*19/);
  assert.equal(f.log.length, 1);
  assert(!JSON.stringify(f.log).includes("private"));
});

test("反复切场景仍受总时限约束", async () => {
  const f = fixture((ms) => ({ scenario: "title.ks", index: ms }));
  await assert.rejects(f.run(), /TIMEOUT/);
  assert(f.log.length <= 64);
});

test("片头按钮出现时尚在淡入，等到可操作再点一次", async () => {
  const f = fixture((ms, actions) => {
    if (actions.length && actions[0].time >= 1500)
      return { scenario: "t01.ks", index: 42 };
    return { scenario: "title.ks", index: 8, button: { time: ms, x: 1, y: 2 } };
  });
  await f.run();
  assert.equal(f.actions.length, 1);
});

test("真实 title.ks 第 8 个标签没有 data-event-pm，允许单次原生画布选择", async () => {
  const f = fixture((_ms, actions) =>
    actions.length
      ? { scenario: "t01.ks", index: 42 }
      : { scenario: "title.ks", index: 8, clickable: true },
  );
  await f.run();
  assert.deepEqual(f.actions, [{ canvas: true }]);
});

test("标题和选角是两次输入，片头分段延迟时仍等第一条路线", async () => {
  const f = fixture((ms, actions) => {
    if (!actions.length)
      return { scenario: "title.ks", index: 8, clickable: true };
    if (ms < 31400) return { scenario: "scene1.ks", index: 11 };
    if (actions.length === 1)
      return { scenario: "scene1.ks", index: 38, button: { x: 41, y: 56 } };
    return { scenario: "t01.ks", index: 42 };
  });
  await f.run();
  assert.deepEqual(f.actions, [{ canvas: true }, { x: 41, y: 56 }]);
});
