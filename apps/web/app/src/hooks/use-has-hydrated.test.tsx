// @vitest-environment happy-dom
import { act } from "react"
import { hydrateRoot } from "react-dom/client"
import { renderToString } from "react-dom/server"
import { render } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { useWasServerRendered } from "./use-has-hydrated"

function Probe(): React.ReactElement {
  return <span>{useWasServerRendered() ? "server" : "client"}</span>
}

describe("useWasServerRendered", () => {
  it("is true on the server and stays true after that HTML hydrates", async () => {
    const html = renderToString(<Probe />)
    expect(html).toContain("server")

    const container = document.createElement("div")
    container.innerHTML = html
    document.body.appendChild(container)
    let root: ReturnType<typeof hydrateRoot> | undefined
    await act(async () => {
      root = hydrateRoot(container, <Probe />)
    })
    // Re-render after hydration: the answer must not flip, or a class name
    // branched on it would restart the skeleton's animation.
    await act(async () => {
      root?.render(<Probe />)
    })
    expect(container.textContent).toBe("server")
    root?.unmount()
    container.remove()
  })

  it("is false for a component first rendered on the client", () => {
    const { container } = render(<Probe />)
    expect(container.textContent).toBe("client")
  })
})
