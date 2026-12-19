import { describe, expect, it } from "vitest"
import { issueLabelColors } from "../gui/label-color"

describe("issueLabelColors", () => {
  it("uses GitHub's label colour as the pill background", () => {
    expect(issueLabelColors("#d73a4a").background).toBe("#d73a4a")
    expect(issueLabelColors("#D73A4A").background).toBe("#d73a4a")
  })

  it("picks dark text on light colours and light text on dark colours, like GitHub", () => {
    expect(issueLabelColors("#fbca04").text).toBe("#0d1117") // GitHub "help wanted" yellow
    expect(issueLabelColors("#ffffff").text).toBe("#0d1117")
    expect(issueLabelColors("#0075ca").text).toBe("#ffffff") // GitHub "documentation" blue
    expect(issueLabelColors("#000000").text).toBe("#ffffff")
    expect(issueLabelColors("#6e7681").text).toBe("#ffffff")
  })

  it("falls back to GitHub's neutral gray for invalid colours", () => {
    for (const invalid of ["", "red", "#fff", "#12345g", "d73a4a", "#d73a4a; background: url(x)"]) {
      expect(issueLabelColors(invalid).background).toBe("#6e7681")
      expect(issueLabelColors(invalid).text).toBe("#ffffff")
    }
  })
})
