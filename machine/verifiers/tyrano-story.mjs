// 真实剧情与原生存档检查共用同一组断言，只适用于已校准的 v49795。
import assert from "node:assert/strict";
import { sha } from "../db.mjs";
import { waitForOpening } from "./tyrano-opening.mjs";
export async function story(page, frame, old, { report, screenshot }) {
  const point = () =>
    frame.evaluate(() => {
      const k = globalThis.TYRANO.kag;
      return {
        scenario: k.stat.current_scenario,
        index: k.ftag.current_order_index,
        message: (document.querySelector(".message_inner")?.textContent ?? "")
          .trim()
          .replace(/\s+/g, " "),
      };
    });
  const advance = async () => {
    const box = await (await frame.frameElement()).boundingBox();
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.6, {
      delay: 150,
    });
    await page.waitForTimeout(800);
  };
  const ready = async (index) => {
    await frame.waitForFunction((i) => {
      const k = globalThis.TYRANO.kag,
        s = k.stat;
      return (
        k.key_mouse.canClick() &&
        k.ftag.current_order_index === i &&
        s.current_scenario === "t01.ks" &&
        ![
          s.is_adding_text,
          s.is_wait,
          s.is_wait_anim,
          s.is_skip,
          s.is_auto,
        ].some((flag) => Number(flag) === 1) &&
        k.tmp.num_anim === 0 &&
        k.ftag.array_tag[i]?.name === "p" &&
        document.fonts.status === "loaded" &&
        document.querySelector(".message_inner")?.textContent.trim()
      );
    }, index);
    const before = await point();
    await page.waitForTimeout(350);
    assert.deepEqual(await point(), before);
    return before;
  };
  const menu = async (name) => {
    await frame.evaluate(() => globalThis.TYRANO.kag.menu.showMenu());
    await frame.locator(`.menu_${name}`).click();
    await frame.locator('.save_display_area[data-num="0"]').click();
  };
  const stored = () =>
    frame.evaluate(() =>
      JSON.stringify(globalThis.TYRANO.kag.menu.getSaveData().data[0]),
    );
  const trace = [];
  report[old ? "reentryOpening" : "opening"] = trace;
  await waitForOpening({
    trace,
    observe: () =>
      frame.locator("[data-event-pm]").evaluateAll((els) => {
        const k = globalThis.TYRANO.kag;
        const at = {
          scenario: k.stat.current_scenario,
          index: k.ftag.current_order_index,
        };
        if (at.scenario === "title.ks")
          return { ...at, clickable: k.key_mouse.canClick() };
        // 选角页的按钮由 Tyrano 自己绑定，文本点击层此时关闭。
        if (at.scenario !== "scene1.ks" || at.index !== 38) return at;
        for (const e of els) {
          let pm;
          try {
            pm = JSON.parse(e.getAttribute("data-event-pm"));
          } catch {
            continue;
          }
          if (pm?.storage !== "t01.ks") continue;
          const r = e.getBoundingClientRect();
          if (
            r.width &&
            r.height &&
            getComputedStyle(e).visibility === "visible"
          )
            return {
              ...at,
              button: { x: r.x + r.width / 2, y: r.y + r.height / 2 },
            };
        }
        return at;
      }),
    select: async (button) => {
      const box = await (await frame.frameElement()).boundingBox();
      assert(box, "Missing game frame");
      const x = button.canvas ? box.width * 0.5 : button.x;
      const y = button.canvas ? box.height * 0.6 : button.y;
      await page.mouse.click(box.x + x, box.y + y, { delay: 150 });
    },
    sleep: (ms) => page.waitForTimeout(ms),
  });
  const first = await ready(42);
  if (!old) {
    await menu("save");
    await frame.waitForFunction(
      () => globalThis.TYRANO.kag.menu.getSaveData().data[0]?.save_date,
    );
    const raw = await stored(),
      snap = JSON.parse(raw);
    assert.equal(snap.current_order_index, 41);
    assert.equal(snap.stat.current_scenario, first.scenario);
    report.saved = { index: 41, dialogue: sha(first.message), slot: sha(raw) };
    await ready(42);
    await advance();
    const next = await ready(48);
    assert.notEqual(next.message, first.message);
    report.advanced = { index: next.index, dialogue: sha(next.message) };
    await screenshot(page, "tyrano-B");
  }
  assert.equal(sha(await stored()), report.saved.slot);
  await menu("load");
  await frame.waitForFunction(
    () => !document.querySelector(".save_display_area")?.offsetWidth,
  );
  const loaded = await ready(42);
  assert.equal(sha(loaded.message), report.saved.dialogue);
  assert.equal(sha(await stored()), report.saved.slot);
  await frame.waitForFunction(
    () => {
      const k = globalThis.TYRANO.kag;
      return (
        globalThis.Howler?.ctx?.state === "running" &&
        Object.values(k.tmp.map_bgm ?? {}).some((h) => h.playing?.())
      );
    },
    null,
    { timeout: 10000 },
  );
  report[old ? "reentry" : "loaded"] = {
    index: loaded.index,
    dialogue: sha(loaded.message),
  };
  await screenshot(page, old ? "reentry" : "loaded");
}
