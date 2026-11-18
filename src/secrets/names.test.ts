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
  redactor.add("SHORT", "abcdefg")
  redactor.add("TOKEN", "s3cr3t-value")
  redactor.add("LONGER", "s3cr3t-value-2")
  expect(redactor.size).toBe(2)
  expect(redactor.redact("a s3cr3t-value-2 b s3cr3t-value abcdefg")).toBe("a [secret:LONGER] b [secret:TOKEN] abcdefg")
})

// The case that broke the first version: the value "Test" replaced inside "Tests" and "Tested" told the model the value.
test("the redactor replaces whole words only", () => {
  const redactor = new Redactor()
  redactor.add("TOKEN", "Testvalue")
  expect(redactor.redact("Testvalues Testvalue_x xTestvalue")).toBe("Testvalues Testvalue_x xTestvalue")
  expect(redactor.redact("Bearer Testvalue, (Testvalue) Testvalue")).toBe(
    "Bearer [secret:TOKEN], ([secret:TOKEN]) [secret:TOKEN]",
  )
})

test("the redactor treats the value as text, not as a pattern", () => {
  const redactor = new Redactor()
  redactor.add("TOKEN", "a.b*c+d?")
  expect(redactor.redact("x a.b*c+d? axbbbcd")).toBe("x [secret:TOKEN] axbbbcd")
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
