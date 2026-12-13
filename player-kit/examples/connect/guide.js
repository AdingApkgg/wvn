const choices = document.querySelectorAll("[data-fw]");
const commands = document.getElementById("commands");
const template = commands.textContent;
const feedback = document.getElementById("feedback");
for (const choice of choices) {
  choice.addEventListener("click", () => {
    for (const el of choices) el.setAttribute("aria-pressed", String(el === choice));
    commands.textContent = template.replace("--framework react", "--framework " + choice.dataset.fw);
    feedback.textContent = "";
  });
}
document.getElementById("copy").addEventListener("click", async () => {
  const text = commands.textContent;
  try {
    await navigator.clipboard.writeText(text);
    if (commands.textContent === text) feedback.textContent = "命令已复制";
  } catch {
    if (commands.textContent !== text) return;
    const range = document.createRange();
    range.selectNodeContents(commands);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    feedback.textContent = "请手动复制选中的命令";
  }
});
