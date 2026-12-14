// @vitest-environment happy-dom

import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { PortalSearch, splitSearchMatches } from "./portal-search"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}))

describe("PortalSearch", () => {
  it("opens the compact header trigger as a themed modal", () => {
    const matchMedia = vi.spyOn(window, "matchMedia").mockImplementation(
      () =>
        ({
          matches: true,
          media: "(max-width: 1279px)",
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }) as MediaQueryList,
    )
    const { container } = render(
      <div data-portal-root className="dark">
        <PortalSearch
          slug="acme"
          askAiEnabled={false}
        />
      </div>,
    )

    fireEvent.click(screen.getByRole("button", { name: "Search the documentation" }))

    const portalRoot = container.querySelector<HTMLElement>("[data-portal-root]")
    const dialog = screen.getByRole("dialog", { name: "Search the documentation" })
    expect(dialog.closest("[data-portal-root]")).toBe(portalRoot)
    matchMedia.mockRestore()
  })

  it("keeps the command palette inside the themed portal root", () => {
    const { container } = render(
      <div data-portal-root className="dark" style={{ "--portal-accent": "#123456" } as React.CSSProperties}>
        <PortalSearch
          slug="acme"
          askAiEnabled={false}
          globalShortcut
        />
      </div>,
    )

    fireEvent.keyDown(document, { key: "k", metaKey: true })

    const portalRoot = container.querySelector<HTMLElement>("[data-portal-root]")
    const dialog = screen.getByRole("dialog", { name: "Search the documentation" })

    expect(portalRoot).not.toBeNull()
    expect(dialog.closest("[data-portal-root]")).toBe(portalRoot)
  })

  it("shows each result's folder path so same-titled docs can be told apart", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        hits: [
          { id: "d1", slug: "d1", title: "Quick Start", source: null, snippet: "", breadcrumb: ["Payins"] },
          { id: "d2", slug: "d2", title: "Quick Start", source: null, snippet: "", breadcrumb: ["Payins", "Subscriptions"] },
          { id: "d3", slug: "d3", title: "Quick Start", source: null, snippet: "See Quick Start for setup." },
        ],
      }),
    }))
    vi.stubGlobal("fetch", fetchMock)
    render(
      <div data-portal-root>
        <PortalSearch slug="acme" askAiEnabled={false} variant="block" />
      </div>,
    )

    fireEvent.click(screen.getByRole("button", { name: "Search the documentation" }))
    fireEvent.change(screen.getByRole("textbox", { name: "Search the documentation" }), {
      target: { value: "quick start" },
    })

    expect(await screen.findByText("Payins › Subscriptions")).toBeTruthy()
    expect(screen.getByText("Payins")).toBeTruthy()
    // Three titles, plus the matched text emphasized inside d3's snippet.
    const marked = screen.getAllByText("Quick Start").filter((el) => el.tagName === "MARK")
    expect(marked).toHaveLength(1)
    expect(marked[0].parentElement?.textContent).toBe("See Quick Start for setup.")
    expect(screen.getAllByText("Quick Start")).toHaveLength(4)

    // Exactly one row is highlighted, tinted with the portal accent; hovering
    // another row moves the highlight instead of adding a second one.
    const rows = screen
      .getAllByText("Quick Start")
      .filter((el) => el.tagName !== "MARK")
      .map((el) => el.closest("button")!)
    const highlighted = (): number[] =>
      rows.flatMap((row, i) => (row.className.includes("--portal-accent") ? [i] : []))
    expect(highlighted()).toEqual([0])
    fireEvent.mouseEnter(rows[2])
    expect(highlighted()).toEqual([2])
    expect(rows.some((row) => row.className.includes("bg-muted"))).toBe(false)
    vi.unstubAllGlobals()
  })
})

describe("splitSearchMatches", () => {
  const matches = (text: string, query: string): string[] =>
    splitSearchMatches(text, query)
      .filter((part) => part.match)
      .map((part) => part.text)

  it("marks the whole phrase, case-insensitively, keeping the original text", () => {
    const parts = splitSearchMatches("See Quick  Start for setup.", "quick start")
    expect(parts).toEqual([
      { text: "See ", match: false },
      { text: "Quick  Start", match: true },
      { text: " for setup.", match: false },
    ])
    expect(parts.map((part) => part.text).join("")).toBe("See Quick  Start for setup.")
  })

  it("falls back to the query's words when the phrase is not there", () => {
    expect(matches("Start here for a quick tour", "quick start")).toEqual(["Start", "quick"])
  })

  it("treats regex characters in the query literally and ignores one-letter words", () => {
    expect(matches("Call a.b(c) or axb", "a.b(c)")).toEqual(["a.b(c)"])
    expect(matches("a b c", "a")).toEqual([])
    expect(splitSearchMatches("plain text", "   ")).toEqual([{ text: "plain text", match: false }])
  })
})
