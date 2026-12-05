import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateProviderPolicy,
  inferContentReview,
  providerModerationFromError,
  resolveCurrentContentReview,
} from "../src/lib/content-policy";

test("蕾丝或贴身款式本身不会被本地规则判为违规", () => {
    const lace = inferContentReview({ productName: "女装蕾丝长袖上衣" });
    assert.equal(lace.category, "lace_fashion");
    assert.equal(lace.localStatus, "approved");
    assert.equal(evaluateProviderPolicy(lace, "volcengine").allowed, true);
});

test("普通吊带与蕾丝吊带按服装处理，不误判成紧身连体特殊品类", () => {
  const ordinary = inferContentReview({ primaryCategory: "上衣", secondaryCategory: "吊带" });
  assert.equal(ordinary.category, "ordinary_fashion");
  assert.equal(ordinary.localStatus, "approved");
  const lace = inferContentReview({
    primaryCategory: "上衣",
    secondaryCategory: "吊带",
    garmentType: "蕾丝拼接紧身马甲吊带",
  });
  assert.equal(lace.category, "lace_fashion");
  assert.equal(lace.localStatus, "approved");
});

test("旧自动吊带误判会按新规则迁移，人工审核结论保持不变", () => {
  const old = {
    category: "bodywear" as const,
    localStatus: "needs_review" as const,
    source: "automatic" as const,
    reason: "旧规则",
    reviewedAt: "2026-10-11T00:00:00.000Z",
  };
  const migrated = resolveCurrentContentReview(old, {
    primaryCategory: "上衣",
    secondaryCategory: "吊带",
    garmentType: "蕾丝拼接紧身马甲吊带",
  });
  assert.equal(migrated.category, "lace_fashion");
  assert.equal(migrated.localStatus, "approved");
  const manual = { ...old, source: "manual" as const };
  assert.equal(resolveCurrentContentReview(manual, { productName: "普通上衣" }), manual);
});

test("内衣分类进入人工复核而不是违规结论", () => {
    const review = inferContentReview({ productName: "女士蕾丝内衣商品" });
    assert.equal(review.category, "lingerie");
    assert.equal(review.localStatus, "needs_review");
    assert.match(review.reason, /不是违规结论/);
});

test("特殊品类必须明确确认服务商政策", () => {
    const review = {
      ...inferContentReview({ productName: "女士泳装" }),
      localStatus: "approved" as const,
      source: "manual" as const,
    };
    assert.equal(evaluateProviderPolicy(review, "volcengine").allowed, false);
    assert.equal(
      evaluateProviderPolicy(
        {
          ...review,
          providerPolicyAcknowledgements: {
            volcengine: { confirmedAt: new Date().toISOString() },
          },
        },
        "volcengine",
      ).allowed, true,
    );
});

test("服务商审核错误保存来源、错误码和 Request ID", () => {
    const result = providerModerationFromError(
      "HTTP 400: input image may contain sensitive information. Request id: 0217abc",
      "ordinary_fashion",
    );
    assert.equal(result?.source, "provider");
    assert.equal(result?.errorCode, "provider_content_policy_rejected");
    assert.equal(result?.requestId, "0217abc");
    assert.equal(result?.retryProhibited, true);
});

test("XF01866 的本地待复核与服务商政策未确认显示各自具体原因和处理入口", () => {
  const review = inferContentReview({ productName: "XF01866", productType: "上衣", garmentType: "前拉链工字背塑身连体衣", primaryCategory: "内搭", secondaryCategory: "塑身衣" });
  const pending = evaluateProviderPolicy(review, "fashn");
  assert.equal(pending.allowed, false);
  assert.match(pending.reason || "", /紧身衣/);
  assert.match(pending.reason || "", /识别为紧身连体服饰/);
  assert.match(pending.reason || "", /人工审核通过并保存/);
  const approved = { ...review, source: "manual" as const, localStatus: "approved" as const };
  const policyPending = evaluateProviderPolicy(approved, "fashn");
  assert.equal(policyPending.allowed, false);
  assert.match(policyPending.reason || "", /本地审核已通过.*尚未完成人工政策确认/);
  assert.equal(evaluateProviderPolicy({ ...approved, providerPolicyAcknowledgements: { fashn: { confirmedAt: "2026-11-26T08:00:00Z" } } }, "fashn").allowed, true);
});
