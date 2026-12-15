// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react"
import { renderToString } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const DOC = "3f2b8c1e-5a47-4d09-9c3e-1b2a4d6f8e90"

const state = vi.hoisted(() => ({
  pathname: "/settings",
  workspace: undefined as
    | { portal_editor_enabled: boolean; user_role: string }
    | undefined,
}))

vi.mock("next/navigation", () => ({
  usePathname: () => state.pathname,
}))
vi.mock("@/hooks/swr", () => ({
  useWorkspace: () => ({ data: state.workspace, isLoading: false }),
}))

import { AppRouteLoading } from "./app-route-loading"

const MANAGER = { portal_editor_enabled: true, user_role: "admin" }
const MEMBER = { portal_editor_enabled: true, user_role: "member" }

function renderAt(pathname: string) {
  state.pathname = pathname
  return render(
    <AppRouteLoading>
      <p>generic section skeleton</p>
    </AppRouteLoading>,
  )
}

// The toolbar strip is what tells the document skeleton apart from the plain
// content one; the builder skeleton announces itself to screen readers.
function showsDocumentSkeleton(container: HTMLElement): boolean {
  return container.querySelector(".border-b.border-border") !== null
}

describe("AppRouteLoading", () => {
  beforeEach(() => {
    state.workspace = MANAGER
  })

  it("keeps the generic skeleton for sections without their own surface", () => {
    renderAt("/settings/profile")
    expect(screen.getByText("generic section skeleton")).toBeTruthy()
    expect(screen.queryByText("Loading portal editor")).toBeNull()
  })

  it("shows the builder skeleton on Preview for portal managers", () => {
    for (const path of ["/knowledge", `/knowledge/${DOC}`]) {
      const { unmount } = renderAt(path)
      expect(screen.getByText("Loading portal editor")).toBeTruthy()
      expect(screen.queryByText("generic section skeleton")).toBeNull()
      unmount()
    }
  })

  it("shows the plain Knowledge skeletons on Preview for everyone else", () => {
    state.workspace = MEMBER
    const home = renderAt("/knowledge")
    expect(screen.queryByText("Loading portal editor")).toBeNull()
    expect(screen.queryByText("generic section skeleton")).toBeNull()
    expect(showsDocumentSkeleton(home.container)).toBe(false)
    home.unmount()

    const doc = renderAt(`/knowledge/${DOC}`)
    expect(screen.queryByText("Loading portal editor")).toBeNull()
    expect(showsDocumentSkeleton(doc.container)).toBe(true)
  })

  it("assumes the builder in the server HTML, as KnowledgeShell does", () => {
    // The server has no workspace cache. Both render the builder skeleton
    // until hydration, so the fallback and the layout's first HTML match.
    state.workspace = undefined
    state.pathname = "/knowledge"
    const html = renderToString(
      <AppRouteLoading>
        <p>generic section skeleton</p>
      </AppRouteLoading>,
    )
    expect(html).toContain("Loading portal editor")
    expect(html).not.toContain("generic section skeleton")
  })

  it("shows the document skeleton on Editor, including bare /editor", () => {
    for (const path of ["/editor", `/editor/${DOC}`]) {
      const { container, unmount } = renderAt(path)
      expect(showsDocumentSkeleton(container)).toBe(true)
      expect(screen.queryByText("generic section skeleton")).toBeNull()
      expect(screen.queryByText("Loading portal editor")).toBeNull()
      unmount()
    }
  })

  it("shows the content skeleton on Editor pages that are not a document", () => {
    const { container } = renderAt("/editor/review")
    expect(showsDocumentSkeleton(container)).toBe(false)
    expect(container.querySelector("article")).not.toBeNull()
    expect(screen.queryByText("generic section skeleton")).toBeNull()
  })

  it("does not treat look-alike paths as Preview or Editor", () => {
    renderAt("/editorial")
    expect(screen.getByText("generic section skeleton")).toBeTruthy()
  })
})
