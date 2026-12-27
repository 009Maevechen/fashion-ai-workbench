import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import {
  parseScutilProxyOutput,
  resolveHttpProxyForUrl,
  shouldBypassProxy,
} from "../src/lib/ai/network-proxy";

test("解析 macOS scutil --proxy 输出并优先取 HTTPS/HTTP 代理", () => {
  const sample = `<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
}`;
  assert.equal(parseScutilProxyOutput(sample), "http://127.0.0.1:7897");

  const disabled = `<dictionary> {
  HTTPEnable : 0
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 0
}`;
  assert.equal(parseScutilProxyOutput(disabled), undefined);
});

test("本地地址、私有网段与 NO_PROXY 域名绝不误走代理", () => {
  assert.equal(shouldBypassProxy("127.0.0.1"), true);
  assert.equal(shouldBypassProxy("localhost"), true);
  assert.equal(shouldBypassProxy("printer.local"), true);
  assert.equal(shouldBypassProxy("192.168.1.10"), true);
  assert.equal(
    shouldBypassProxy("ark.cn-beijing.volces.com", {
      NO_PROXY: "localhost,*.volces.com",
    }),
    true,
  );
  assert.equal(
    shouldBypassProxy("ark-acg-cn-beijing.tos-cn-beijing.volces.com", {}),
    false,
  );
});

test("resolveHttpProxyForUrl 优先使用环境变量并正确识别合法代理地址", () => {
  const proxy = resolveHttpProxyForUrl(
    "https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/a.jpg",
    { AI_STUDIO_SYSTEM_PROXY: "http://127.0.0.1:7897" },
  );
  assert.equal(proxy, "http://127.0.0.1:7897");

  const localResult = resolveHttpProxyForUrl("http://127.0.0.1:3100/api/health", {
    AI_STUDIO_SYSTEM_PROXY: "http://127.0.0.1:7897",
  });
  assert.equal(localResult, undefined);

  const socksIgnored = resolveHttpProxyForUrl(
    "https://ark.cn-beijing.volces.com/api/v3",
    { ALL_PROXY: "socks5://127.0.0.1:7897", HTTP_PROXY: "http://127.0.0.1:7897" },
  );
  assert.equal(socksIgnored, "http://127.0.0.1:7897");
});

test("createProxyAwareTlsConnection 在代理端口不可达时优雅回退且不崩溃", async () => {
  const { createProxyAwareTlsConnection } = await import(
    "../src/lib/ai/network-proxy"
  );
  // 分配一个空闲后立刻关闭的端口作为死代理端口，验证回退到直连路径时不抛出未捕获异常。
  const srv = net.createServer();
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address() as net.AddressInfo;
  await new Promise<void>((resolve) => srv.close(() => resolve()));

  const connector = createProxyAwareTlsConnection(`http://127.0.0.1:${addr.port}`, 1000);
  await new Promise<void>((resolve) => {
    connector({ hostname: "127.0.0.1", port: addr.port } as never, (err, sock) => {
      assert.equal(err, null);
      assert.ok(sock);
      sock.once("error", () => resolve());
      setTimeout(() => {
        sock.destroy();
        resolve();
      }, 50);
    });
  });
});
