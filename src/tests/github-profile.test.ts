import { describe, expect, it } from "vitest"
import { gitHubProfileUrl } from "../gui/github-profile"

describe("gitHubProfileUrl", () => {
  it("derives the profile from id-prefixed and legacy noreply addresses", () => {
    expect(gitHubProfileUrl("123456+ada@users.noreply.github.com")).toBe("https://github.com/ada")
    expect(gitHubProfileUrl("ada@users.noreply.github.com")).toBe("https://github.com/ada")
    expect(gitHubProfileUrl("123456+Ada-Lovelace@users.noreply.github.com")).toBe(
      "https://github.com/Ada-Lovelace",
    )
    expect(gitHubProfileUrl("  ada@Users.Noreply.GitHub.com  ")).toBe("https://github.com/ada")
  })

  it("returns null for addresses that reveal no GitHub username", () => {
    expect(gitHubProfileUrl("ada@example.com")).toBeNull()
    expect(gitHubProfileUrl("ada@proton.me")).toBeNull()
    expect(gitHubProfileUrl("")).toBeNull()
    expect(gitHubProfileUrl("123456@users.noreply.github.com")).toBeNull()
    expect(gitHubProfileUrl("ada@users.noreply.github.com.evil.example")).toBeNull()
    expect(gitHubProfileUrl("-ada@users.noreply.github.com")).toBeNull()
    expect(gitHubProfileUrl("ada-@users.noreply.github.com")).toBeNull()
    expect(gitHubProfileUrl("ada--lovelace@users.noreply.github.com")).toBeNull()
    expect(gitHubProfileUrl(`${"a".repeat(40)}@users.noreply.github.com`)).toBeNull()
  })
})
