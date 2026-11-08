/* eslint-disable @typescript-eslint/no-require-imports */
const { app, BrowserWindow } = require("electron");
const { createSheinReferenceFinder } = require("./shein-references.cjs");

function finish(payload, code = 0) {
  process.stdout.write(`SHEIN_RESULT:${JSON.stringify(payload)}\n`, () => {
    process.exitCode = code;
    app.quit();
  });
}

app.whenReady().then(async () => {
  const finder = createSheinReferenceFinder(BrowserWindow);
  try {
    const encoded = process.argv[2] || "";
    const input = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    const result = await finder.find(input);
    finder.close();
    finish({ ok: true, result });
  } catch (error) {
    finder.close();
    finish({ ok: false, error: error instanceof Error ? error.message : "SHEIN 找图失败" }, 1);
  }
}).catch(error => finish({ ok: false, error: error instanceof Error ? error.message : "SHEIN 查找窗口启动失败" }, 1));
