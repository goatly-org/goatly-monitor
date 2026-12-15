// The page works without this script: it only adds the tooltips of the chart marks.
const tip = document.getElementById("tip")

function show(mark, x, y) {
  const [name, value, detail] = mark.dataset.tip.split("|")
  tip.replaceChildren()
  for (const [tag, text] of [
    ["b", value],
    ["span", name],
    ["span", detail],
  ]) {
    if (text) tip.appendChild(document.createElement(tag)).textContent = text
  }
  tip.style.display = "block"
  const { width, height } = tip.getBoundingClientRect()
  tip.style.left = `${Math.max(8, Math.min(x + 14, innerWidth - width - 8))}px`
  tip.style.top = `${y + height + 24 > innerHeight ? y - height - 12 : y + 16}px`
}

document.addEventListener("pointermove", (event) => {
  const mark = event.target.closest?.("[data-tip]")
  if (mark) show(mark, event.clientX, event.clientY)
  else tip.style.display = "none"
})
document.addEventListener("focusin", (event) => {
  const mark = event.target.closest?.("[data-tip]")
  if (!mark) return
  const box = mark.getBoundingClientRect()
  show(mark, box.left, box.bottom)
})
document.addEventListener("focusout", () => (tip.style.display = "none"))
