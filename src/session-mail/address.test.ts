import { expect, test } from "bun:test"
import { formatEnvelope, isName, isSessionID, RateLimiter } from "./address.ts"

test("names are short lowercase words", () => {
  expect(isName("wren-build")).toBe(true)
  expect(isName("a1")).toBe(true)
  expect(isName("a")).toBe(false)
  expect(isName("Wren")).toBe(false)
  expect(isName("-wren")).toBe(false)
  expect(isName("../etc")).toBe(false)
  expect(isName("x".repeat(33))).toBe(false)
})

test("session IDs are recognised", () => {
  expect(isSessionID("ses_e10421ff7ffeXkurYR069hTAHz")).toBe(true)
  expect(isSessionID("wren-build")).toBe(false)
})

test("the envelope names the sender and escapes its attributes", () => {
  const text = formatEnvelope({ id: "abc", fromSession: "ses_1", fromName: 'x"y', text: "hello" })
  expect(text).toContain('from="x&quot;y"')
  expect(text).toContain('session="ses_1"')
  expect(text).toContain("hello")
})

test("the rate limiter refuses after the limit and frees the window", () => {
  const limiter = new RateLimiter(2, 1000)
  expect(limiter.take("a", 0)).toBe(true)
  expect(limiter.take("a", 10)).toBe(true)
  expect(limiter.take("a", 20)).toBe(false)
  expect(limiter.take("b", 20)).toBe(true)
  expect(limiter.take("a", 1001)).toBe(true)
})
