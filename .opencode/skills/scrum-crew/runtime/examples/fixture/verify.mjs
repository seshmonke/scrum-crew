import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const source = readFileSync("src/answer.mjs", "utf8");
if (!source.includes("42")) {
  console.error("answer must be 42");
  process.exit(1);
}
execFileSync(process.execPath, ["--test", "tests/answer.test.mjs"], { stdio: "inherit" });
