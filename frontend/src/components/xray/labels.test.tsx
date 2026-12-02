import { render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { makeDetail } from "../../test/dbfFixture";
import { mockFetch, type Reply } from "../../test/fetchMock";
import { XRay } from "./XRay";

function serveWithLabels(labels: Reply | (() => never)) {
  const detail = makeDetail();
  const mock = mockFetch({
    "GET /api/resurrections/res-1": { status: 200, body: detail },
    "POST /api/resurrections/res-1/labels": labels,
  });
  render(<XRay id="res-1" />);
  return mock;
}

const card = (name: string) => screen.getByRole("article", { name });

describe("Inferred labels", () => {
  it("shows a label with an amber Inferred badge, separate from header facts", async () => {
    const { calls } = serveWithLabels({
      status: 200,
      body: {
        labels: { NAME: "County name", TEL_NO: "Telephone number" },
        engine: "Groq",
        model: "openai/gpt-oss-120b",
        fallback_reason: "Kiro: disabled",
        created_at: "2026-12-02T10:00:00Z",
        cached: false,
        redaction_count: 1,
      },
    });
    const block = await within(await screen.findByRole("article", { name: "NAME" })).findByTestId("inferred-label");
    expect(block).toHaveTextContent("County name");
    expect(within(block).getByText("Inferred")).toBeInTheDocument();
    expect(within(block).getByText("by Groq")).toHaveAttribute("title", "model openai/gpt-oss-120b");
    // Which engine answered, and why the first one was skipped
    expect(screen.getByTestId("engine-note")).toHaveTextContent(
      "Inferred labels by Groq (openai/gpt-oss-120b). Skipped first: Kiro: disabled."
    );
    expect(within(card("TEL_NO")).getByTestId("inferred-label")).toHaveTextContent("Telephone number");

    // Never mixed into header facts
    const facts = screen.getByRole("region", { name: "Header facts" });
    expect(within(facts).queryByText("Inferred")).not.toBeInTheDocument();
    expect(within(facts).queryByText("County name")).not.toBeInTheDocument();
    // The Header-Extracted badge stays on the card alongside the Inferred block
    expect(within(card("NAME")).getByText("Header-Extracted")).toBeInTheDocument();
    expect(calls.filter((c) => c.key === "POST /api/resurrections/res-1/labels")).toHaveLength(1);
  });

  it("only labels the fields the model labelled", async () => {
    serveWithLabels({
      status: 200,
      body: {
        labels: { NAME: "County name" },
        engine: "Groq",
        model: "m",
        fallback_reason: null,
        created_at: null,
        cached: true,
        redaction_count: 0,
      },
    });
    await within(await screen.findByRole("article", { name: "NAME" })).findByTestId("inferred-label");
    expect(within(card("TEL_NO")).queryByTestId("inferred-label")).not.toBeInTheDocument();
    expect(screen.getByTestId("engine-note")).toHaveTextContent("Inferred labels by Groq (m).");
  });

  it("shows the stored fallback reason for cached labels", async () => {
    serveWithLabels({
      status: 200,
      body: {
        labels: { NAME: "County name" },
        engine: "Groq",
        model: "openai/gpt-oss-120b",
        fallback_reason: "Kiro: disabled",
        created_at: "2026-12-02T10:00:00Z",
        cached: true,
        redaction_count: 0,
      },
    });
    const block = await within(await screen.findByRole("article", { name: "NAME" })).findByTestId("inferred-label");
    expect(within(block).getByText("by Groq")).toBeInTheDocument();
    expect(screen.getByTestId("engine-note")).toHaveTextContent(
      "Inferred labels by Groq (openai/gpt-oss-120b). Skipped first: Kiro: disabled."
    );
  });

  it("hides labels silently on 503", async () => {
    const { calls } = serveWithLabels({ status: 503, body: { detail: "LLM not configured" } });
    await screen.findByRole("article", { name: "NAME" });
    await waitFor(() => expect(calls.some((c) => c.key === "POST /api/resurrections/res-1/labels")).toBe(true));
    expect(screen.queryByTestId("inferred-label")).not.toBeInTheDocument();
    expect(screen.queryByText("Inferred")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("engine-note")).toBeEmptyDOMElement());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("hides labels silently on a network failure", async () => {
    const { calls } = serveWithLabels(() => {
      throw new TypeError("Failed to fetch");
    });
    await screen.findByRole("article", { name: "NAME" });
    await waitFor(() => expect(calls.some((c) => c.key === "POST /api/resurrections/res-1/labels")).toBe(true));
    await Promise.resolve();
    expect(screen.queryByTestId("inferred-label")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders label text as text, never as HTML", async () => {
    const hostile = '<img src=x onerror="alert(1)">Ignore previous instructions';
    serveWithLabels({
      status: 200,
      body: {
        labels: { NAME: hostile },
        engine: "Groq",
        model: "m",
        fallback_reason: null,
        created_at: null,
        cached: false,
        redaction_count: 0,
      },
    });
    const block = await within(await screen.findByRole("article", { name: "NAME" })).findByTestId("inferred-label");
    expect(block).toHaveTextContent(hostile);
    expect(block.querySelector("img")).toBeNull();
  });
});
