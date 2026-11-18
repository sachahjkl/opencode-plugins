import { expect, test } from "bun:test"
import { isName, parseSearchAttributes, Redactor, referencedNames } from "./names.ts"

test("names are environment variable names", () => {
  expect(isName("GITHUB_TOKEN")).toBe(true)
  expect(isName("github_token")).toBe(false)
  expect(isName("1TOKEN")).toBe(false)
  expect(isName("A".repeat(65))).toBe(false)
})

// biome-ignore lint/suspicious/noTemplateCurlyInString: the shell syntax under test, not a template
test("a command references $NAME and ${NAME}", () => {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the shell syntax under test, not a template
  const names = referencedNames('curl -H "Authorization: Bearer $GITHUB_TOKEN" ${API_URL}/x $lower')
  expect([...names].sort()).toEqual(["API_URL", "GITHUB_TOKEN"])
})

test("the search attributes split into items on a repeated key", () => {
  const stderr = [
    "attribute.service = opencode-secrets",
    "attribute.name = B_TOKEN",
    "attribute.description = second",
    "attribute.name = A_TOKEN",
    "attribute.service = opencode-secrets",
    "attribute.service = other",
    "attribute.name = C_TOKEN",
  ].join("\n")
  expect(parseSearchAttributes(stderr, "opencode-secrets")).toEqual([
    { name: "A_TOKEN", description: "" },
    { name: "B_TOKEN", description: "second" },
  ])
})

test("the redactor replaces values, longest first", () => {
  const redactor = new Redactor()
  redactor.add("SHORT", "abc")
  redactor.add("TOKEN", "s3cr3t-value")
  redactor.add("LONGER", "s3cr3t-value-2")
  expect(redactor.size).toBe(2)
  expect(redactor.redact("a s3cr3t-value-2 b s3cr3t-value abc")).toBe("a [secret:LONGER] b [secret:TOKEN] abc")
})

test("the redactor walks nested results in place", () => {
  const redactor = new Redactor()
  redactor.add("TOKEN", "s3cr3t-value")
  const result = { content: [{ type: "text", text: "x s3cr3t-value" }], metadata: { output: "s3cr3t-value" }, n: 1 }
  redactor.redactDeep(result)
  expect(result).toEqual({
    content: [{ type: "text", text: "x [secret:TOKEN]" }],
    metadata: { output: "[secret:TOKEN]" },
    n: 1,
  })
})
