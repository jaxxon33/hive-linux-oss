import { render } from "svelte/server"
import { describe, expect, it } from "vitest"
import Message from "../components/Message.svelte"
import type { ThreadEvent } from "./types"

const DRIVE_A = "https://drive.google.com/file/d/1234567890abcdef1234567A/view"
const DRIVE_B = "https://drive.google.com/file/d/1234567890abcdef1234567B/view"
const DRIVE_C = "https://drive.google.com/file/d/1234567890abcdef1234567C/view"

function renderMessage(content: string): string {
  const event: ThreadEvent = {
    id: "a".repeat(64),
    pubkey: "b".repeat(64),
    label: "Agent",
    createdAt: "2026-12-01T00:00:00Z",
    content,
    mentionsOwner: false,
  }
  return render(Message, {
    props: {
      event,
      rootId: "r".repeat(64),
      mentionNames: [],
      mediaHost: null,
      now: Date.parse("2026-12-01T00:05:00Z"),
    },
  }).body
}

/** Extract all `@media (max-width: 600px)` block bodies in app.css. */
function narrowMediaBlocks(css: string): string {
  const chunks: string[] = []
  const re = /@media\s*\(\s*max-width:\s*600px\s*\)\s*\{/g
  let m: RegExpExecArray | null
  while ((m = re.exec(css)) !== null) {
    let depth = 1
    const bodyStart = m.index + m[0].length
    for (let i = bodyStart; i < css.length; i++) {
      if (css[i] === "{") depth++
      else if (css[i] === "}") {
        depth--
        if (depth === 0) {
          chunks.push(css.slice(bodyStart, i))
          re.lastIndex = i + 1
          break
        }
      }
    }
  }
  return chunks.join("\n")
}

async function readAppCss(): Promise<string> {
  const mod = "node:fs"
  const fs = (await import(/* @vite-ignore */ mod)) as {
    readFileSync: (path: URL, encoding: string) => string
  }
  return fs.readFileSync(new URL("../app.css", import.meta.url), "utf8")
}

describe("Drive video narrow-screen stacking parity", () => {
  it("keeps 1 and 2 videos without the .many class and marks 3+ videos .many", () => {
    const one = renderMessage(`Clip ${DRIVE_A}`)
    expect(one).toMatch(/class="[^"]*\bdrive-videos\b[^"]*"/)
    expect(one).not.toMatch(/class="[^"]*\bdrive-videos\b[^"]*\bmany\b/)

    const two = renderMessage(`Clips ${DRIVE_A} ${DRIVE_B}`)
    expect(two).toMatch(/class="[^"]*\bdrive-videos\b[^"]*"/)
    expect(two).not.toMatch(/class="[^"]*\bdrive-videos\b[^"]*\bmany\b/)

    const three = renderMessage(`Clips ${DRIVE_A} ${DRIVE_B} ${DRIVE_C}`)
    expect(three).toMatch(/class="[^"]*\bdrive-videos\b[^"]*\bmany\b/)
  })

  it("stacks 1–2 Drive videos vertically at full width (up to 360px) on narrow screens while keeping 3+ horizontal", async () => {
    const appCss = await readAppCss()
    const narrow = narrowMediaBlocks(appCss)
    expect(narrow).toContain(".drive-videos:not(.many)")
    expect(narrow).toMatch(/\.drive-videos:not\(\.many\)\s*\{[^}]*flex-direction:\s*column/)
    expect(narrow).toMatch(/\.drive-videos:not\(\.many\)\s*\{[^}]*overflow-x:\s*visible/)
    expect(narrow).toMatch(/\.drive-videos:not\(\.many\)\s+\.drive-video\s*\{[^}]*width:\s*100%/)
    expect(narrow).toMatch(/\.drive-videos:not\(\.many\)\s+\.drive-video\s*\{[^}]*max-width:\s*360px/)
    // 3+ videos (.many) remain a horizontal scrolling strip on narrow screens too.
    expect(appCss).toMatch(/\.drive-videos\.many\s+\.drive-video\s*\{[^}]*flex:\s*0\s+0\s+min\(280px,\s*85%\)/)
  })
})
