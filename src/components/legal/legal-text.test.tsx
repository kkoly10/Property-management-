import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { resolveEsignConsent } from "@/lib/data/signatures";
import { LegalText } from "./legal-text";

afterEach(cleanup);

it("renders the published e-sign disclosure without markdown markers or mid-sentence breaks", () => {
  const consent = resolveEsignConsent();
  expect(consent).not.toBeNull();
  const { container } = render(<LegalText body={consent!.body} />);
  expect(container.textContent).not.toMatch(/(^|\s)#{1,2}\s|\*\*/);
  expect(screen.getByText("1. Your agreement to sign electronically")).toBeTruthy();
  const paragraph = screen.getByText(/By signing electronically, you agree/);
  expect(paragraph.textContent).not.toContain("\n");
  expect(paragraph.textContent).toContain("the same as a handwritten signature");
});

it("keeps bold spans and list items as elements, never as injected markup", () => {
  const { container } = render(<LegalText body={"Intro **important** text.\n\n- first\n- second <b>x</b>"} />);
  expect(container.querySelector("strong")?.textContent).toBe("important");
  expect([...container.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["first", "second <b>x</b>"]);
  expect(container.querySelector("b")).toBeNull();
});
