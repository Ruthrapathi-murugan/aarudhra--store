import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";

describe("public admin password reset", () => {
  it("does not redirect reset-link visitors to admin sign in", () => {
    const response = middleware(new NextRequest("https://store.test/admin/reset-password?mode=resetPassword&oobCode=test-code"));

    expect(response.headers.get("x-middleware-next")).toBe("1");
  });
});
