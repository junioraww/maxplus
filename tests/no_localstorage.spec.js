import { test, expect } from "@playwright/test";
import { execSync } from "node:child_process";

test("src/ must not use localStorage", () => {
  expect(() => execSync("! grep -rnw localStorage src", { stdio: "pipe" })).not.toThrow();
});
