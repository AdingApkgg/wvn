export const frameworks = {
  react: {
    title: "React", file: "Reader.jsx",
    snippet: `import { WvnPlayer } from "@web-visual-novel/connect/react"
import { options, versionId } from "./reader.mjs"

export function Reader() {
  return <WvnPlayer options={options} versionId={versionId}
    onWvnEvent={({ detail }) => console.log(detail.type)} />
}`,
  },
  vue: {
    title: "Vue", file: "Reader.vue",
    snippet: `<script setup>
import { WvnPlayer } from "@web-visual-novel/connect/vue"
import { options, versionId } from "./reader.mjs"
const onEvent = ({ detail }) => console.log(detail.type)
</script>

<template>
  <WvnPlayer :options="options" :version-id="versionId"
    @wvn-event="onEvent" />
</template>`,
  },
  svelte: {
    title: "Svelte", file: "Reader.svelte",
    snippet: `<script>
  import Player from "@web-visual-novel/connect/svelte"
  import { options, versionId } from "./reader.mjs"
  const onEvent = ({ detail }) => console.log(detail.type)
</script>

<Player {options} {versionId} onWvnEvent={onEvent} />`,
  },
  vanilla: {
    title: "原生 JS", file: "main.mjs",
    snippet: `import "@web-visual-novel/connect"
import { options, versionId } from "./reader.mjs"

const reader = document.createElement("wvn-player")
reader.options = options
reader.versionId = versionId
reader.addEventListener("wvn-event", ({ detail }) => {
  console.log(detail.type)
})
document.body.append(reader)`,
  },
}

export const commands = (name) =>
  `bunx @web-visual-novel/connect my-site --framework ${name} --install
cd my-site
bun run start`
